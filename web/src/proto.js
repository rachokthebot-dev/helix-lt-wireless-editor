// Helix editor session over a bulk pipe (USB transfers carried by the bridge).
// An async port of HelixKit/HelixSession.swift + Wire.swift, which port
// TonePush's session layer (github.com/crmne/tonepush, MIT). The device's
// session layer is not defensive: it wedges if a client re-handshakes an open
// channel, leaves notifications unacknowledged, races deferred commands, or
// leaves without the closing HELLO. Keep to the rules.

import { decode, decodeAll, encode, m, at, text, MPMap, F32, Raw } from "./mp.js";

export class HelixError extends Error {}
export class Timeout extends HelixError { constructor() { super("timed out"); } }
export class Refused extends HelixError { constructor(code) { super(`the Helix refused the request (error ${code})`); this.code = code; } }
export class Poisoned extends HelixError {}

export const Op = {
  listSetlists: 0, listPresets: 1, fetchPreset: 4, renamePreset: 6, writeNamedPreset: 8, emptySlot: 16, selectPreset: 20,
  writePreset: 21, readPreset: 22, presetInfo: 23, setParam: 30, assign: 37, setEnabled: 41, saveToSlot: 71, selectBlock: 78, selectSnapshot: 88,
};
export const K = {
  opcode: 100, args: 101, txn: 102, status: 103, result: 104, event: 105, eventArgs: 106,
  setlist: 107, presetIndex: 108, name: 109, document: 110, errorCode: 111,
  block: 98, commit: 29, path: 26, paramIndex: 28, value: 119, enabled: 59, snapshot: 92,
  assignFlags: 74, assignKind: 71, assignExtra: 129,
};
export const SNAPSHOT_SOURCE = 19; // controller ordinal for Snapshots on the Helix Floor and LT (tone[4][19])
export const SETLISTS = 8, PRESETS = 128;
export const slotLabel = (i) => String(Math.floor(i / 4) + 1).padStart(2, "0") + "ABCD"[i % 4];

const FLAG_DATA = 0x18, FLAG_HANDSHAKE = 0x28;
const H_ACK = 0x08, H_DATA = 0x04, H_HELLO = 0x02, H_KEEPALIVE = 0x10;
const CH = {
  control: { device: 0x1001, host: 0x03ef, services: [5, 2] },
  events: { device: 0x1002, host: 0x03f0, services: [4] },
  data: { device: 0x1080, host: 0x03ed, services: [6] },
};
const ALL = [CH.control, CH.events, CH.data];
// Timings from TonePush, in ms.
const T = { reply: 800, drainRead: 150, drainBudget: 3000, replyBudget: 6000, replyRead: 300, betweenChunks: 80, chunk: 48, completion: 900, ready: 5000 };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function frame(dst, src, payload, flags = FLAG_DATA) {
  const n = payload.length, total = (8 + n + 3) & ~3, b = new Uint8Array(total);
  b[0] = n & 0xff; b[1] = (n >> 8) & 0xff; b[2] = (n >> 16) & 0xff; b[3] = flags;
  b[4] = dst & 0xff; b[5] = dst >> 8; b[6] = src & 0xff; b[7] = src >> 8;
  b.set(payload, 8);
  return b;
}
function chanHeader(seq, type, ack) {
  return [seq >> 8, seq & 0xff, type >> 8, type & 0xff, ack & 0xff, (ack >>> 8) & 0xff, (ack >>> 16) & 0xff, (ack >>> 24) & 0xff];
}
/** Whole frames at the front of buf, and how many bytes they used (a frame can straddle transfers). */
function takeFrames(buf) {
  const frames = [];
  let pos = 0;
  while (buf.length - pos >= 8) {
    const len = buf[pos] | (buf[pos + 1] << 8) | (buf[pos + 2] << 16), end = pos + 8 + len;
    if (end > buf.length) break;
    frames.push({ flags: buf[pos + 3], dst: buf[pos + 4] | (buf[pos + 5] << 8), src: buf[pos + 6] | (buf[pos + 7] << 8), payload: buf.subarray(pos + 8, end) });
    pos = Math.min(buf.length, pos + ((end - pos + 3) & ~3));
  }
  return { frames, used: pos };
}
function streamMessage(service, body) {
  const n = body.length, out = new Uint8Array(8 + n);
  out.set([1, 0, service & 0xff, service >> 8, n & 0xff, (n >> 8) & 0xff, (n >> 16) & 0xff, (n >>> 24) & 0xff]);
  out.set(body, 8);
  return out;
}

class StreamReader {
  constructor() { this.buf = new Uint8Array(0); }
  push(b) { const n = new Uint8Array(this.buf.length + b.length); n.set(this.buf); n.set(b, this.buf.length); this.buf = n; }
  take() {
    const out = [];
    let pos = 0;
    while (this.buf.length - pos >= 8) {
      const b = this.buf, len = b[pos + 4] | (b[pos + 5] << 8) | (b[pos + 6] << 16) | (b[pos + 7] << 24);
      if (len > 16 << 20) { this.buf = new Uint8Array(0); throw new HelixError(`stream message declares ${len} bytes`); }
      if (b.length - pos - 8 < len) break;
      const body = b.slice(pos + 8, pos + 8 + len);
      pos += 8 + len;
      try { out.push(decode(body)); } catch { /* a 1-byte service-open reply is not MessagePack */ }
    }
    this.buf = this.buf.slice(pos);
    return out;
  }
}

/**
 * pipe: { write(Uint8Array): Promise, read(timeoutMs): Promise<Uint8Array> (rejects with Timeout), close() }
 */
export class HelixSession {
  constructor(pipe, { trace } = {}) {
    this.pipe = pipe; this.trace = trace; this.ch = new Map(); this.poisoned = null; this.closed = false;
    this.events = []; // notifications seen, drained by pollNotifications
    this._queue = Promise.resolve();
  }

  /** Runs one operation at a time; everything public goes through here. */
  run(fn) {
    const p = this._queue.then(() => { if (this.closed) throw new HelixError("session closed"); return fn(); });
    this._queue = p.catch(() => {});
    return p;
  }

  static async open(pipe, opts) {
    const s = new HelixSession(pipe, opts);
    await s._drain();
    await s._handshake();
    await s._request(CH.data, Op.presetInfo, null);
    return s;
  }

  // ---- operations ----
  setlists() {
    return this.run(async () => {
      const r = await this._request(CH.control, Op.listSetlists, null);
      return r.map((e, i) => ({ index: e instanceof MPMap ? e.pairs[0][0] : i, name: text(e instanceof MPMap ? e.pairs[0][1] : e) }));
    });
  }
  /** Preset names by slot: the slot is the entry's position, not its map key. */
  presets(setlist) {
    return this.run(async () => {
      const r = await this._request(CH.data, Op.listPresets, m(K.setlist, setlist, K.args, 2));
      return r.map((e) => text(at(e.pairs[0][1], K.name)));
    });
  }
  presetInfo() { return this.run(() => this._presetInfo()); }
  async _presetInfo() {
    const v = await this._request(CH.data, Op.presetInfo, null);
    // key 83: DSP load per DSP in hundredths of a percent, as HX Edit's getDspLoad reads it. The LT fills in DSP 1
    // only (DSP 2 reads 0, which HX Edit also treats as unknown).
    const load = v.get(83);
    return { setlist: v.get(K.setlist), slot: v.get(K.presetIndex), name: text(v.get(K.name)),
      dsp: Array.isArray(load) ? load.map((x) => (typeof x === "number" && x > 0 ? x / 100 : null)) : [] };
  }
  /** The loaded preset's document blob, unsaved edits included. */
  readCurrent() { return this.run(async () => (await this._request(CH.data, Op.readPreset, null)).bytes); }
  /** A stored preset's document blob without loading it; null for an empty slot. */
  readStored(setlist, slot) {
    return this.run(async () => {
      const v = await this._request(CH.data, Op.fetchPreset, m(K.setlist, setlist, K.presetIndex, slot, K.args, 2));
      return v ? v.bytes : null;
    });
  }
  selectPreset(setlist, slot) {
    return this.run(async () => {
      await this._deferred(CH.data, Op.selectPreset, m(K.setlist, setlist, K.presetIndex, slot));
      const deadline = Date.now() + 10000;
      for (;;) {
        await this._poll(); await this._keepalive();
        try { const i = await this._presetInfo(); if (i.setlist === setlist && i.slot === slot) return i; } catch (e) { if (!(e instanceof Refused)) throw this._poison(`lost while switching presets: ${e.message}`); }
        if (Date.now() > deadline) throw this._poison("the Helix did not finish switching presets");
        await sleep(150);
      }
    });
  }
  /** Edit buffer only. value: number (int/float per isFloat) or boolean. */
  setParam(block, index, value, isFloat) {
    return this.run(() => this._request(CH.data, Op.setParam, m(K.block, block, K.commit, true, K.path, 0, K.paramIndex, index, K.value, wire(value, isFloat))));
  }
  /** Moves the editing cursor to a block; model changes and clearing only work on the selected block. */
  selectBlock(block) { return this.run(() => this._deferred(CH.data, Op.selectBlock, m(K.block, block, K.path, 0))); }
  /** Replaces a block's model with its defaults (edit buffer). pairedCab makes an amp+cab block. */
  setModel(block, model, pairedCab = null) {
    return this.run(async () => {
      await this._deferred(CH.data, Op.selectBlock, m(K.block, block, K.path, 0));
      await this._deferred(CH.data, 40, m(K.block, block, 100, m(23, pairedCab !== null, 25, model, 26, pairedCab ?? -1)));
    });
  }
  /** Empties a block position (edit buffer). */
  clearBlock(block) {
    return this.run(async () => {
      await this._deferred(CH.data, Op.selectBlock, m(K.block, block, K.path, 0));
      await this._deferred(CH.data, 28, m(K.block, block));
    });
  }
  /** Puts a parameter under a controller by its source ordinal (19 Snapshots, 1-2 expression pedals...), or 0 to remove. */
  assignController(block, param, source) {
    return this.run(() => this._request(CH.data, Op.assign, m(K.block, block, K.path, 0, K.paramIndex, param, K.commit, true,
      K.assignFlags, source, K.assignKind, source ? 4 : 0, K.assignExtra, false)));
  }
  /** A controller's travel, in the parameter's own units: opcodes 65 (min) and 66 (max). */
  setControllerRange(block, param, min, max) {
    return this.run(async () => {
      await this._request(CH.data, 65, m(K.block, block, K.commit, true, K.path, 0, K.paramIndex, param, K.value, new F32(min)));
      await this._request(CH.data, 66, m(K.block, block, K.commit, true, K.path, 0, K.paramIndex, param, K.value, new F32(max)));
    });
  }
  /**
   * Input From / Output To: opcode 42 {98: slot, 51: source} for an input and
   * {98: slot, 52: destination} for an output (captured from HX Edit on a Helix
   * LT); both index HelixControls' input_type / output_type menus. Sending key 51
   * to an output turns it into None.
   */
  setRouting(block, to, output = block % 20 === 9) { return this.run(() => this._request(CH.data, 42, m(K.block, block, output ? 52 : 51, to))); }
  setEnabled(block, enabled) { return this.run(() => this._request(CH.data, Op.setEnabled, m(K.block, block, K.enabled, !!enabled))); }
  /**
   * Switches snapshot and returns once the Helix reports it active. The switch
   * can still be settling after its completion notice, and an edit sent in that
   * window lands in the snapshot being left (seen once in ~30 runs), so this
   * confirms against the document before returning.
   */
  selectSnapshot(i) {
    return this.run(async () => {
      // The Helix applies a parameter edit a moment after acknowledging it; a switch that arrives first carries
      // the edit into the next snapshot. A preset read waits until earlier edits have landed.
      await this._request(CH.data, Op.readPreset, null);
      await this._deferred(CH.data, Op.selectSnapshot, m(K.snapshot, i));
      // Done when the Helix reports the snapshot active and two reads in a row agree: it can name the new
      // snapshot before it has finished loading that snapshot's values, and an edit sent in between is lost.
      // At high speed two reads take ~30 ms, too quick to see that: the document has to hold still for 150 ms.
      let prev = null, since = 0;
      for (const end = Date.now() + 2000; Date.now() < end;) {
        const bytes = (await this._request(CH.data, Op.readPreset, null)).bytes;
        if (at(decodeAll(bytes)[2], 10, 6) !== i) { prev = null; await sleep(100); continue; }
        const same = prev && prev.length === bytes.length && prev.every((b, k) => b === bytes[k]);
        if (!same) { prev = bytes; since = Date.now(); }
        else if (Date.now() - since >= 150) return;
        await sleep(50);
      }
    });
  }
  /** Put a parameter under the Snapshots controller (per-snapshot values), or take it off. */
  setSnapshotControlled(block, param, on) {
    return this.run(async () => {
      const r = await this._request(CH.data, Op.assign, m(K.block, block, K.path, 0, K.paramIndex, param, K.commit, true,
        K.assignFlags, on ? SNAPSHOT_SOURCE : 0, K.assignKind, on ? 4 : 0, K.assignExtra, false));
      // The Helix finishes the assignment after answering: a snapshot switch sent before it shows up in the
      // preset loses the next per-snapshot edit (seen every time over the P4's high-speed USB). Wait for it.
      for (const end = Date.now() + 1500; Date.now() < end;) {
        const tone = decodeAll((await this._request(CH.data, Op.readPreset, null)).bytes)[2];
        const entries = at(tone, 4, SNAPSHOT_SOURCE);
        const entry = Array.isArray(entries) ? entries.find((e) => at(e, 1, 1) === 4 && at(e, 1, 5) === block && at(e, 1, 6, 29) === param) : undefined;
        if (!on && !entry) break;
        if (on && entry) {
          // ...and every snapshot holds a value for it: the tables fill in after the controller entry appears,
          // and an edit made before they do is overwritten by the old value.
          const place = at(entry, 0), snaps = at(tone, 10, 10);
          if (Array.isArray(snaps) && snaps.every((sn) => (at(sn, 2) ?? []).some((v) => Array.isArray(v) && v[1] === place))) break;
        }
        await sleep(100);
      }
      return r;
    });
  }
  /** Flash: saves the edit buffer into a slot. */
  save(setlist, slot, name) {
    return this.run(async () => { await this._deferred(CH.data, Op.saveToSlot, m(K.setlist, setlist, K.presetIndex, slot, K.name, name)); await sleep(750); });
  }
  /** Flash: renames a stored preset. */
  renamePreset(setlist, slot, name) {
    return this.run(async () => { await this._deferred(CH.data, Op.renamePreset, m(K.setlist, setlist, K.presetIndex, slot, K.name, name)); await sleep(750); });
  }
  /** Flash: empties a slot. */
  emptySlot(setlist, slot) {
    return this.run(async () => { await this._deferred(CH.data, Op.emptySlot, m(K.setlist, setlist, K.presetIndex, slot)); await sleep(750); });
  }
  /** Flash: writes a stored document (from readStored or a file) into a slot under a name. */
  writeStored(setlist, slot, name, docBytes) {
    return this.run(async () => {
      await this._deferred(CH.data, Op.writeNamedPreset, m(K.setlist, setlist, K.presetIndex, slot, K.name, name, 123, 0, 124, 0, 125, 0, K.document, asStr(docBytes)));
      await sleep(750);
    });
  }
  /** Edit buffer: replaces the loaded preset's document. Waits until it reads back as written. */
  writeCurrent(docBytes, landed) {
    return this.run(async () => {
      await this._deferred(CH.data, Op.writePreset, m(K.document, asStr(docBytes)));
      const deadline = Date.now() + 4000;
      for (;;) {
        const back = (await this._request(CH.data, Op.readPreset, null)).bytes;
        if (landed(back)) return back;
        if (Date.now() > deadline) throw new HelixError("the Helix accepted the document but never showed it back");
        await sleep(250);
      }
    });
  }
  /** Notifications since the last call, as {event, args}. Also keeps the session alive. */
  poll() { return this.run(async () => { await this._poll(); await this._keepalive(); const e = this.events; this.events = []; return e; }); }

  /** Ends the session the way HX Edit quits. Safe to call twice. */
  async close() {
    await this._queue;
    if (this.closed) return;
    this.closed = true;
    if (!this.poisoned) {
      const giveUp = Date.now() + 900;
      let quiet = 0;
      while (quiet < 3 && Date.now() < giveUp) {
        try { await this._readOnce(100); quiet = 0; await this._ackPending(null).catch(() => {}); } catch (e) { if (e instanceof Timeout) quiet++; else break; }
      }
      await this._ackPending(null).catch(() => {});
      for (const c of ALL) if (this.ch.has(c.device)) await this._closeService(c).catch(() => {});
    }
    this.pipe.close?.();
  }

  // ---- internals ----
  _poison(msg) { this.poisoned = msg; return new Poisoned(msg); }

  async _drain() {
    const giveUp = Date.now() + T.drainBudget;
    let quiet = 0;
    while (quiet < 3 && Date.now() < giveUp) {
      try { await this.pipe.read(T.drainRead); quiet = 0; } catch { quiet++; }
    }
  }

  async _handshake() {
    for (const c of ALL) {
      for (let n = 0; n < c.services.length; n++) {
        if (n > 0) await this._closeService(c);
        await this._openService(c, c.services[n], n === 0);
      }
    }
  }

  async _openService(c, service, fresh) {
    const carried = fresh ? 0 : (this.ch.get(c.device)?.rx ?? 0);
    this.ch.set(c.device, { seq: 0, rx: 0, acked: 0, txn: 1000, reader: new StreamReader() });
    const hello = [...chanHeader(0, H_HELLO, 0x21000100), 0x00, 0x10, 0x00, 0x00];
    await this._write(frame(c.device, c.host, Uint8Array.from(hello), FLAG_HANDSHAKE));
    await this._readAvailable(T.reply);
    this.ch.get(c.device).reader.take();
    const st = this.ch.get(c.device);
    st.rx = carried;
    st.seq = 2; // HX Edit's counter jumps 0 -> 2; 1 stalls the device
    await this._sendStream(c, service, encode(service));
    await this._readAvailable(T.reply);
    this.ch.get(c.device).reader.take();
    await this._ackChannel(c);
  }

  async _closeService(c) {
    const [seq, ack] = this._tick(c);
    await this._write(frame(c.device, c.host, Uint8Array.from(chanHeader(seq, H_HELLO, ack))));
    this._markAcked(c);
    await this._readAvailable(T.reply);
  }

  async _request(c, opcode, args) { return (await this._requestRaw(c, opcode, args)).result; }

  async _requestRaw(c, opcode, args, beforeSend) {
    const st = this.ch.get(c.device);
    if (!st) throw new HelixError("channel not open");
    const txn = st.txn++;
    await this._drainPending(c);
    beforeSend?.();
    await this._sendStream(c, c.services[c.services.length - 1], encode(m(K.txn, txn, K.opcode, opcode, K.args, args)));
    const deadline = Date.now() + T.replyBudget;
    while (Date.now() < deadline) {
      const before = st.rx;
      await this._readAvailable(T.replyRead);
      const got = st.rx !== before;
      for (const msg of st.reader.take()) {
        this.trace?.("MSG", msg);
        if (!(msg instanceof MPMap)) continue;
        if (msg.has(K.event)) { this.events.push({ event: msg.get(K.event), args: msg.get(K.eventArgs) }); continue; }
        if (msg.get(K.txn) !== txn) continue;
        const status = msg.get(K.status);
        if (status === undefined) continue;
        const result = msg.get(K.result) ?? null;
        if (status === 255) throw new Refused(at(result, K.errorCode) ?? -1);
        return { txn, status, result };
      }
      // Large replies come in 256-byte chunks, each released by an ack.
      if (got) await this._ackChannel(c);
      await this._ackPending(c);
    }
    throw new Timeout();
  }

  /** Requests answered "accepted" (status 1) that complete later; never race them. */
  async _deferred(c, opcode, args) {
    const ev = this.ch.get(CH.events.device);
    const { txn, status } = await this._requestRaw(c, opcode, args, () => ev?.reader.take());
    if (status === 0) return;
    if (status !== 1) throw new HelixError(`unexpected deferred status ${status}`);
    const st = this.ch.get(c.device), deadline = Date.now() + T.completion;
    while (Date.now() < deadline) {
      const before = st.rx;
      await this._readAvailable(T.replyRead);
      const got = st.rx !== before;
      let done = false;
      for (const msg of ev?.reader.take() ?? []) {
        const a = msg instanceof MPMap ? msg.get(K.eventArgs) : null;
        if (a instanceof MPMap && a.get(K.txn) === txn && a.get(K.status) === 0) done = true;
        else if (msg instanceof MPMap && msg.has(K.event)) this.events.push({ event: msg.get(K.event), args: msg.get(K.eventArgs) });
      }
      if (got) await this._ackChannel(c);
      await this._ackPending(c);
      if (done) return;
    }
    // Not every deferred op announces completion; an answer to a cheap question proves the device is free.
    const ready = Date.now() + T.ready;
    while (Date.now() < ready) {
      try { await this._request(c, Op.presetInfo, null); return; } catch (e) { if (!(e instanceof Refused)) throw this._poison(`lost while waiting on transaction ${txn}: ${e.message}`); }
      await sleep(200);
    }
    throw this._poison(`the Helix accepted transaction ${txn} and has not answered since`);
  }

  async _poll() {
    await this._readAvailable(20);
    const ev = this.ch.get(CH.events.device);
    if (ev && ev.rx !== ev.acked) await this._ackChannel(CH.events);
    for (const c of ALL) {
      const st = this.ch.get(c.device);
      for (const msg of st?.reader.take() ?? []) {
        if (msg instanceof MPMap && msg.has(K.event)) this.events.push({ event: msg.get(K.event), args: msg.get(K.eventArgs) });
      }
    }
  }

  async _keepalive() {
    for (const c of ALL) {
      if (!this.ch.has(c.device)) continue;
      const [seq, ack] = this._tick(c);
      await this._write(frame(c.device, c.host, Uint8Array.from(chanHeader(seq, H_KEEPALIVE, ack))));
      if (c !== CH.events) this._markAcked(c); // the events channel is not paced by a keep-alive's ack
    }
  }

  async _drainPending(busy) {
    const deadline = Date.now() + 60;
    while (Date.now() < deadline) { if (!(await this._readAvailable(5))) break; }
    await this._ackPending(busy);
  }

  /** Ack channels with unacknowledged bytes, except the busy one (its next frame carries the ack). */
  async _ackPending(except) {
    for (const c of ALL) {
      if (c === except) continue;
      const st = this.ch.get(c.device);
      if (st && st.rx !== st.acked) await this._ackChannel(c);
    }
  }

  async _ackChannel(c) {
    const [seq, ack] = this._tick(c);
    await this._write(frame(c.device, c.host, Uint8Array.from(chanHeader(seq, H_ACK, ack))));
    this._markAcked(c);
  }

  _markAcked(c) { const st = this.ch.get(c.device); if (st) st.acked = st.rx; }

  _tick(c) {
    const st = this.ch.get(c.device);
    if (!st) throw new HelixError("channel not open");
    const seq = st.seq;
    st.seq = (st.seq + 1) & 0xffff;
    return [seq, (0x1000 + st.rx) >>> 0];
  }

  async _sendStream(c, service, body) {
    if (this.poisoned) throw new Poisoned(this.poisoned);
    const stream = streamMessage(service, body);
    const st = this.ch.get(c.device);
    const multi = stream.length > T.chunk;
    const base = st.peerAck;
    let started = false, sent = 0;
    if (multi && this.pipe.burst) {
      // The bridge paces a burst itself against the Helix's acks, one USB round
      // trip per frame instead of one Wi-Fi round trip: send the frames in
      // groups of up to 64 (4 KB, the bridge's burst buffer).
      try {
        let group = [];
        const flushGroup = async () => {
          if (!group.length) return;
          const n = group.reduce((a, f) => a + f.length, 0), out = new Uint8Array(n);
          let o = 0; for (const f of group) { out.set(f, o); o += f.length; }
          group = [];
          await this._write(out); started = true;
          await this._readAvailable(5);
        };
        for (let off = 0; off < stream.length; off += T.chunk) {
          const chunk = stream.subarray(off, off + T.chunk);
          const [seq, ack] = this._tick(c);
          const payload = new Uint8Array(8 + chunk.length);
          payload.set(chanHeader(seq, H_DATA, ack)); payload.set(chunk, 8);
          group.push(frame(c.device, c.host, payload));
          this._markAcked(c);
          if (group.length === 64) await flushGroup();
        }
        await flushGroup();
        return;
      } catch (e) {
        if (started) this._poison(`a transfer failed part-way through (${e.message}); power-cycle the Helix`);
        throw e;
      }
    }
    try {
      for (let off = 0; off < stream.length; off += T.chunk) {
        const chunk = stream.subarray(off, off + T.chunk);
        const [seq, ack] = this._tick(c);
        const payload = new Uint8Array(8 + chunk.length);
        payload.set(chanHeader(seq, H_DATA, ack)); payload.set(chunk, 8);
        await this._write(frame(c.device, c.host, payload));
        started = true; sent += chunk.length;
        this._markAcked(c);
        if (off + T.chunk < stream.length) {
          // The device paces a long message with acknowledgements: wait until it
          // has taken what we sent before sending more, or its receive window fills.
          const deadline = Date.now() + 2000;
          await this._readAvailable(T.betweenChunks);
          while (multi && base !== undefined && ((st.peerAck - base) >>> 0) < sent && Date.now() < deadline) await this._readAvailable(50);
        }
      }
    } catch (e) {
      // A half-sent message leaves the device waiting forever.
      if (started) this._poison(`a transfer failed part-way through (${e.message}); power-cycle the Helix`);
      throw e;
    }
  }

  async _write(bytes) {
    if (this.poisoned) throw new Poisoned(this.poisoned);
    this.trace?.("TX", bytes);
    await this.pipe.write(bytes);
  }

  async _readOnce(timeoutMs) {
    const data = await this.pipe.read(timeoutMs);
    if (!data.length) return null;
    this.trace?.("RX", data);
    let buf = data;
    if (this.rxRest?.length) { buf = new Uint8Array(this.rxRest.length + data.length); buf.set(this.rxRest); buf.set(data, this.rxRest.length); }
    const { frames, used } = takeFrames(buf);
    this.rxRest = buf.slice(used);
    if (this.rxRest.length > 65536) throw this._poison("the Helix sent a frame that never completed");
    for (const f of frames) {
      const st = this.ch.get(f.src);
      if (!st || f.payload.length < 8) continue;
      const type = (f.payload[2] << 8) | f.payload[3];
      st.peerAck = (f.payload[4] | (f.payload[5] << 8) | (f.payload[6] << 16) | (f.payload[7] << 24)) >>> 0;
      const rest = f.payload.subarray(8);
      if (type & H_DATA && rest.length) { st.rx = (st.rx + rest.length) >>> 0; st.reader.push(rest); }
    }
    return data;
  }

  async _readAvailable(timeoutMs) {
    try { return await this._readOnce(timeoutMs); } catch (e) { if (e instanceof Timeout) return null; throw e; }
  }
}

/** Preset documents travel as str-typed blobs, the way the device sends them (TonePush writes them as str16). */
const asStr = (bytes) => new Raw(bytes, -1, -1, false);

/** Values go out in the type the device keeps them in: bool, int, or float32. */
function wire(value, isFloat) {
  if (typeof value === "boolean") return value;
  return isFloat ? new F32(value) : Math.round(value);
}

/** A pipe over the bridge's WebSocket: one binary message per USB transfer. */
export class WSPipe {
  constructor(ws) {
    this.burst = true; // the bridge accepts several frames per message
    this.ws = ws; this.inbox = []; this.waiter = null; this.error = null;
    ws.binaryType = "arraybuffer";
    ws.addEventListener("message", (e) => {
      if (typeof e.data === "string") { this.error = new HelixError(e.data === "busy" ? "Another editor is connected to the Helix." : "The bridge does not see a Helix on USB."); }
      else this.inbox.push(new Uint8Array(e.data));
      this._wake();
    });
    ws.addEventListener("close", () => { this.error ??= new HelixError("The connection to the bridge closed."); this._wake(); });
  }
  static connect(url) {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(url);
      const pipe = new WSPipe(ws);
      ws.addEventListener("open", () => setTimeout(() => (pipe.error ? reject(pipe.error) : resolve(pipe)), 150), { once: true });
      ws.addEventListener("error", () => reject(new HelixError(`Cannot reach the bridge at ${url}.`)), { once: true });
    });
  }
  _wake() { const w = this.waiter; this.waiter = null; w?.(); }
  async write(bytes) {
    if (this.error) throw this.error;
    this.ws.send(bytes);
  }
  read(timeoutMs) {
    if (this.inbox.length) return Promise.resolve(this.inbox.shift());
    if (this.error) return Promise.reject(this.error);
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => { this.waiter = null; reject(new Timeout()); }, timeoutMs);
      this.waiter = () => {
        clearTimeout(t);
        if (this.inbox.length) resolve(this.inbox.shift()); else reject(this.error ?? new Timeout());
      };
    });
  }
  close() { try { this.ws.close(); } catch {} }
}
