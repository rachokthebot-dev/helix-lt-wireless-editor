// The Helix preset document: a blob holding three MessagePack values -
// "l6-helix", a section table of u32 LE byte offsets into the blob, and the
// tone map. Layout from TonePush's PROTOCOL.md "Layer 5" (MIT) and HelixKit.
//
//   tone[0], tone[1]       the two DSPs; [22] is 20 slots each:
//                          0 input, 1-8 path A, 9 output, 10 split, 11-18 path B, 19 join
//   tone[4][ordinal]       controller assignments by source; 19 is Snapshots
//   tone[10][6]            active snapshot
//   tone[10][10][i]        snapshot i: [4] name, [3] on/off per flattened slot (40),
//                          [2] values of controlled parameters, by assignment place (64)

import { decodeAll, at, text, MPMap, Raw } from "./mp.js";
import { SNAPSHOT_SOURCE } from "./proto.js";

export const KIND = { input: 0, output: 1, split: 2, join: 3, block: 6, empty: 8 };

export function parsePreset(blob) {
  const [magic, table, tone] = decodeAll(blob);
  if (text(magic) !== "l6-helix") throw new Error("not a Helix preset document");
  const slots = [];
  for (let dsp = 0; dsp < 2; dsp++) {
    const raw = at(tone, dsp, 22);
    if (!Array.isArray(raw)) continue;
    raw.forEach((s, i) => {
      const kind = at(s, 19);
      let body = at(s, 20);
      if (kind === KIND.split) body = at(body, 15) ?? body;
      if (kind === KIND.join) body = at(body, 17) ?? body;
      const model = at(body, 24, 25) ?? at(body, 8) ?? null;
      const paired = at(body, 24, 26);
      const values = at(body, 11, 4) ?? at(body, 7, 4) ?? [];
      slots.push({
        number: dsp * 20 + i, dsp, index: i, kind, model: typeof model === "number" ? model : null,
        pairedModel: typeof paired === "number" && paired >= 0 ? paired : null,
        enabled: at(body, 10) ?? true, values: Array.isArray(values) ? values.slice() : [],
        // Input From / Output To live outside the value array (keys 5 and 6).
        ioSelect: kind === KIND.input ? at(body, 5) : kind === KIND.output ? at(body, 6) : undefined,
        cabValues: (at(body, 12, 4) ?? []).slice(),               // a paired or standalone cab's values
        attach: kind === KIND.split || kind === KIND.join ? at(body, 13) : undefined, // where a junction meets the main line
      });
    });
  }
  // Parameters under the Snapshots controller: key "block:param" -> place in the value table.
  const controlled = new Map();
  const entries = at(tone, 4, SNAPSHOT_SOURCE);
  if (Array.isArray(entries)) {
    for (const e of entries) {
      const a = at(e, 1), place = at(e, 0);
      if (at(a, 1) !== 4) continue; // 4 = a parameter
      const target = at(a, 6);
      if (at(target, 41) === true) continue; // a model setting (a cab's mic), not a parameter
      controlled.set(`${at(a, 5)}:${at(target, 29)}`, place);
    }
  }
  // Every controller assignment (pedal, footswitch, MIDI, Snapshots): key "block:param" -> controller ordinal.
  const assigned = new Map(), table4 = at(tone, 4);
  const sources = table4 instanceof MPMap ? table4.pairs : Array.isArray(table4) ? table4.map((v, i) => [i, v]) : [];
  for (const [src, list] of sources) {
    if (!Array.isArray(list)) continue;
    for (const e of list) { const a = at(e, 1); if (at(a, 1) === 4 && at(at(a, 6), 41) !== true) assigned.set(`${at(a, 5)}:${at(at(a, 6), 29)}`, src); }
  }
  const snapEntries = at(tone, 10, 10);
  const snapshots = Array.isArray(snapEntries) ? snapEntries.map((s, i) => ({
    index: i,
    name: text(at(s, 4)),
    nameRaw: at(s, 4),
    // [3] holds [changed?, on] per flattened slot
    enabled: (at(s, 3) ?? []).map((e) => (Array.isArray(e) ? e[1] : !!e)),
    // [2] holds [set?, place, value] per assignment place
    values: new Map((at(s, 2) ?? []).filter(Array.isArray).map((e) => [e[1], e[2]])),
    tempo: at(s, 5),
    color: at(s, 12) ?? 0,
    named: at(s, 14),
  })) : [];
  return {
    tone, slots, controlled, assigned, snapshots,
    activeSnapshot: at(tone, 10, 6) ?? 0,
    sectionsLength: table instanceof Raw ? table.bytes.length : 0,
  };
}

/** Effect, amp and cab slots plus the input and output blocks, in signal order per DSP. */
export function editableSlots(p) {
  return p.slots.filter((s) => (s.kind === KIND.block && s.model !== null) || s.kind === KIND.input || s.kind === KIND.output);
}

/**
 * A copy of the document blob with one snapshot renamed, keeping it byte-exact
 * otherwise. The section table holds byte offsets into the blob, so every
 * offset past the name shifts by the change in length (TonePush found that a
 * stale table makes the Helix read the preset as empty).
 */
export function renameSnapshotBlob(blob, index, name) {
  const p = parsePreset(blob);
  const raw = p.snapshots[index]?.nameRaw;
  if (!(raw instanceof Raw) || raw.start < 0) throw new Error(`no snapshot ${index + 1}`);
  const body = new TextEncoder().encode(name);
  if (!body.length || body.length > 15) throw new Error("A snapshot name needs 1 to 15 characters.");
  const n = body.length + 1; // C string: the length counts the NUL
  // The old value's header: fixstr (1 byte) or str8 (2 bytes) for short names.
  const oldLen = raw.end - raw.start;
  const oldHdr = oldLen < 32 && (blob[raw.start - 1] & 0xe0) === 0xa0 ? 1 : 2;
  const valueStart = raw.start - oldHdr;
  const hdr = n < 32 && oldHdr === 1 ? [0xa0 | n] : [0xd9, n];
  const repl = new Uint8Array(hdr.length + n);
  repl.set(hdr); repl.set(body, hdr.length); // trailing NUL is already 0
  const delta = repl.length - (raw.end - valueStart);
  const out = new Uint8Array(blob.length + delta);
  out.set(blob.subarray(0, valueStart));
  out.set(repl, valueStart);
  out.set(blob.subarray(raw.end), valueStart + repl.length);
  // Fix the section table: it is the second value, a bin/str right after the magic.
  const [, table] = decodeAll(blob);
  const dv = new DataView(out.buffer);
  for (let off = table.start; off + 4 <= table.end; off += 4) {
    const v = dv.getUint32(off, true);
    if (v > valueStart) dv.setUint32(off, v + delta, true);
  }
  return out;
}

/** What a snapshot rename should read back as. */
export function snapshotNamesOf(blob) { return parsePreset(blob).snapshots.map((s) => s.name); }

/* ---- byte-level edits that keep the rest of the document exact ---- */

/** End offset of the MessagePack value starting at pos. */
function skip(b, pos) {
  const t = b[pos], dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const u8 = (o) => b[o], u16 = (o) => dv.getUint16(o), u32 = (o) => dv.getUint32(o);
  const many = (n, at, per) => { for (let i = 0; i < n * per; i++) at = skip(b, at); return at; };
  if (t <= 0x7f || t >= 0xe0 || t === 0xc0 || t === 0xc2 || t === 0xc3) return pos + 1;
  if (t >= 0x80 && t <= 0x8f) return many(t & 0x0f, pos + 1, 2);
  if (t >= 0x90 && t <= 0x9f) return many(t & 0x0f, pos + 1, 1);
  if (t >= 0xa0 && t <= 0xbf) return pos + 1 + (t & 0x1f);
  switch (t) {
    case 0xc4: case 0xd9: return pos + 2 + u8(pos + 1);
    case 0xc5: case 0xda: return pos + 3 + u16(pos + 1);
    case 0xc6: case 0xdb: return pos + 5 + u32(pos + 1);
    case 0xca: return pos + 5;
    case 0xcb: return pos + 9;
    case 0xcc: case 0xd0: return pos + 2;
    case 0xcd: case 0xd1: return pos + 3;
    case 0xce: case 0xd2: return pos + 5;
    case 0xcf: case 0xd3: return pos + 9;
    case 0xdc: return many(u16(pos + 1), pos + 3, 1);
    case 0xdd: return many(u32(pos + 1), pos + 5, 1);
    case 0xde: return many(u16(pos + 1), pos + 3, 2);
    case 0xdf: return many(u32(pos + 1), pos + 5, 2);
    case 0xd4: return pos + 3; case 0xd5: return pos + 4; case 0xd6: return pos + 6; case 0xd7: return pos + 10; case 0xd8: return pos + 18;
    case 0xc7: return pos + 3 + u8(pos + 1);
    case 0xc8: return pos + 4 + u16(pos + 1);
    case 0xc9: return pos + 6 + u32(pos + 1);
  }
  throw new Error(`msgpack: unknown type 0x${t.toString(16)} at ${pos}`);
}

/** [start, end) of the value at a path below the tone map, e.g. [10, 10, 3, 2]. */
function spanOf(blob, path) {
  let pos = skip(blob, skip(blob, 0)); // past the magic and the section table
  for (const key of path) {
    const t = blob[pos];
    let n, at;
    if (t >= 0x80 && t <= 0x8f) { n = t & 0x0f; at = pos + 1; }
    else if (t === 0xde) { n = (blob[pos + 1] << 8) | blob[pos + 2]; at = pos + 3; }
    else if (t >= 0x90 && t <= 0x9f) { n = t & 0x0f; at = pos + 1; if (key >= n) throw new Error("path not in document"); for (let i = 0; i < key; i++) at = skip(blob, at); pos = at; continue; }
    else if (t === 0xdc) { n = (blob[pos + 1] << 8) | blob[pos + 2]; at = pos + 3; if (key >= n) throw new Error("path not in document"); for (let i = 0; i < key; i++) at = skip(blob, at); pos = at; continue; }
    else throw new Error("path runs into a scalar");
    let found = -1;
    for (let i = 0; i < n; i++) {
      const kEnd = skip(blob, at), k = blob[at] <= 0x7f ? blob[at] : blob[at] === 0xcc ? blob[at + 1] : blob[at] === 0xcd ? (blob[at + 1] << 8) | blob[at + 2] : NaN;
      if (k === key) { found = kEnd; break; }
      at = skip(blob, kEnd);
    }
    if (found < 0) throw new Error(`key ${key} not in document`);
    pos = found;
  }
  return [pos, skip(blob, pos)];
}

/** The blob with the bytes [start, end) replaced, and the section table shifted to match. */
function splice(blob, start, end, bytes) {
  const delta = bytes.length - (end - start);
  const out = new Uint8Array(blob.length + delta);
  out.set(blob.subarray(0, start)); out.set(bytes, start); out.set(blob.subarray(end), start + bytes.length);
  const [, table] = decodeAll(blob), dv = new DataView(out.buffer);
  for (let off = table.start; off + 4 <= table.end; off += 4) {
    const v = dv.getUint32(off, true);
    if (v > start) dv.setUint32(off, v + delta, true);
  }
  return out;
}

/**
 * Sets an Input block's Input From (key 5) or an Output block's Output To (key 6) inside the document, leaving
 * everything else as it is. Changing them with opcode 42 instead drops the block's snapshot-controlled settings
 * (per-snapshot Output levels, input gate). value: a positive fixint (0..127).
 */
export function setIoBlob(blob, number, value) {
  const dsp = Math.floor(number / 20), i = number % 20, d = parsePreset(blob);
  const slot = d.slots.find((x) => x.number === number);
  if (!slot || (slot.kind !== KIND.input && slot.kind !== KIND.output)) throw new Error(`slot ${number} is not an input or output`);
  const [s, e] = spanOf(blob, [dsp, 22, i, 20, slot.kind === KIND.input ? 5 : 6]);
  if (!(value >= 0 && value <= 127)) throw new Error("routing value out of range");
  return splice(blob, s, e, Uint8Array.of(value));
}

/**
 * Copies one snapshot's state - block on/off, controlled values, footswitch
 * states - over another's, keeping the target's name, colour and tempo.
 * Neither may be the active snapshot: its live state is in the slots, not its entry.
 */
export function copySnapshotBlob(blob, from, to) {
  for (const key of [1, 2, 3]) {
    const [s, e] = spanOf(blob, [10, 10, from, key]);
    const bytes = blob.slice(s, e);
    const [ts, te] = spanOf(blob, [10, 10, to, key]);
    blob = splice(blob, ts, te, bytes);
  }
  return blob;
}
