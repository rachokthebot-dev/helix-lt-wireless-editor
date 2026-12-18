// Loudness logic shared by the editor's Level strip and SoundPath: no DOM here.
// Readings come from the bridge's /meter WebSocket every 100 ms:
//   {t: ms, b: block LUFS, m: momentary (400 ms), s: short-term (3 s), p: sample peak dBFS}

export const GATE = -50;          // readings below this are silence (between phrases) and don't count
export const HISTORY = 1200;      // two minutes of 100 ms readings

/** Power average of LUFS values. */
export function powAvg(vals) {
  if (!vals.length) return null;
  return 10 * Math.log10(vals.reduce((a, v) => a + 10 ** (v / 10), 0) / vals.length);
}

/** Opens the bridge's meter socket and keeps it open. Returns a function that closes it. */
export function meterSocket(url, onReading, onState = () => {}) {
  let ws = null, closed = false, timer = null;
  const open = () => {
    ws = new WebSocket(url);
    ws.onopen = () => onState(true);
    ws.onmessage = (e) => { try { onReading(JSON.parse(e.data)); } catch {} };
    ws.onclose = () => { onState(false); if (!closed) timer = setTimeout(open, 2000); };
    ws.onerror = () => {};
  };
  open();
  return () => { closed = true; clearTimeout(timer); ws?.close(); };
}

/**
 * The last two minutes: one entry per reading with the moving average over `win` readings,
 * and marks where the preset or snapshot changed.
 */
export class LoudnessHistory {
  constructor(win = 100) { this.win = win; this.clear(); }
  clear() { this.raw = []; this.avg = []; this.marks = []; this.last = null; this.total = 0; }
  /** The window holds a full `win` readings since the last reset. */
  get full() { return this.raw.length >= this.win; }
  /** History index of the reading pushed as number `n` (counting from the last clear). */
  indexOf(n) { return n - (this.total - this.avg.length); }
  /** where: {key, preset, k, snaps} describing what is playing. */
  push(r, where) {
    this.last = r;
    const lm = this.marks[this.marks.length - 1];
    if (where && (!lm || lm.key !== where.key)) {
      this.raw = [];   // a new snapshot or preset starts the average afresh
      this.marks.push({ ...where, i: this.avg.length });
    }
    this.raw.push(r.b);
    if (this.raw.length > 100) this.raw.shift();
    this.avg.push(powAvg(this.raw.slice(-this.win)));   // plain moving average of every block, silence included
    this.total++;
    if (this.avg.length > HISTORY) {
      this.avg.shift();
      this.marks.forEach((m) => m.i--);
      // keep the mark that covers the start of the history
      while (this.marks.length > 1 && this.marks[1].i <= 0) this.marks.shift();
    }
  }
  get now() { return this.avg.length ? this.avg[this.avg.length - 1] : null; }
  /** The mark in force at history index i. */
  markAt(i) { let m = null; for (const x of this.marks) if (x.i <= i) m = x; return m; }
}

/**
 * Record set: the highest moving average (the chart's line) of each preset/snapshot played.
 * The average starts afresh on every switch; a value counts only once its window is full. Readings
 * from the last GUARD before each switch are dropped: the editor learns of a pedal switch up to a
 * second late, and footswitch glitches land there too.
 * The whole recording is kept (series and marks) so its chart can be shown and points moved.
 */
export const GUARD = 10;          // 1 s of 100 ms readings
export class SetRecorder {
  constructor() { this.t0 = Date.now(); this.log = new Map(); this.series = []; this.marks = []; this.pending = []; this.key = null; }
  /** v: the moving average; full: its window is full; where: what is playing; p: the reading's sample peak, dBFS. */
  feed(v, full, where, p = null) {
    if (!where) return;
    const i = this.series.length;
    this.series.push(v);
    if (where.key !== this.key) { this.key = where.key; this.pending = []; this.marks.push({ ...where, i }); }
    this.pending.push({ v, full, where, i, p });
    while (this.pending.length > GUARD) this.take(this.pending.shift());
  }
  take({ v, full, where, i, p }) {
    if (!full || !(v > GATE)) return;
    const e = this.log.get(where.key) || { ...where, peak: -99, n: 0, at: -1, pk: null };
    if (v > e.peak) { e.peak = v; e.at = i; }
    if (typeof p === "number" && (e.pk === null || p > e.pk)) e.pk = p;   // the snapshot's sample peak, for the -1 dBFS hold
    e.n++;
    this.log.set(where.key, e);
  }
  /** Snapshots with at least a second of playing, in the order they were first played. */
  rows() { return [...this.log.values()].filter((e) => e.n >= 10); }
  /** The mark in force at series index i. */
  markAt(i) { let m = null; for (const x of this.marks) if (x.i <= i) m = x; return m; }
  get ms() { return Date.now() - this.t0; }
}

export const ROLES = [
  { id: "clean", name: "Clean", off: -1, why: "0 to 1 LU under rhythm: cleans read louder than they meter" },
  { id: "rhythm", name: "Rhythm", off: 0, why: "the reference" },
  { id: "solo", name: "Solo", off: 3, why: "2 to 3 LU over rhythm to cut through" },
];
export const guessRole = (name) => (/solo|lead|boost/i.test(name) ? "solo" : /clean|wet|verse|ambient|acoustic|intro/i.test(name) ? "clean" : "rhythm");

/**
 * Output-level changes for a recording: rows [{setlist, slot, k, peak, role, on}] and the targets
 * {ref, clean, solo} (clean/solo are offsets from ref). Returns one entry per preset:
 * {setlist, slot, preset, snaps: [{k, d}]} where d is the change in dB.
 */
export function plan(rows, t) {
  const target = (role) => t.ref + (role === "clean" ? t.clean : role === "solo" ? t.solo : 0);
  const out = new Map();
  for (const r of rows) {
    if (!r.on || r.role === "skip") continue;
    const key = `${r.setlist}:${r.slot}`;
    if (!out.has(key)) out.set(key, { setlist: r.setlist, slot: r.slot, preset: r.preset, snaps: [] });
    out.get(key).snaps.push({ k: r.k, d: target(r.role) - r.peak });
  }
  return [...out.values()];
}

/** BS.1770 integrated loudness (LUFS, gated) of mono samples at 48 kHz; null when nothing is above the gate. */
export function integratedLufs(x, rate = 48000) {
  // K-weighting at 48 kHz: high shelf, then high pass (ITU-R BS.1770-4 coefficients)
  const biquad = (inp, b, a) => {
    const out = new Float32Array(inp.length); let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
    for (let i = 0; i < inp.length; i++) { const y = b[0] * inp[i] + b[1] * x1 + b[2] * x2 - a[1] * y1 - a[2] * y2; x2 = x1; x1 = inp[i]; y2 = y1; y1 = y; out[i] = y; }
    return out;
  };
  const k = biquad(biquad(x, [1.53512485958697, -2.69169618940638, 1.19839281085285], [1, -1.69065929318241, 0.73248077421585]),
                   [1, -2, 1], [1, -1.99004745483398, 0.99007225036621]);
  const blk = Math.round(0.4 * rate), hop = Math.round(0.1 * rate), z = [];
  for (let s = 0; s + blk <= k.length; s += hop) { let e = 0; for (let i = s; i < s + blk; i++) e += k[i] * k[i]; z.push(e / blk); }
  const L = (m) => -0.691 + 10 * Math.log10(m);
  const abs = z.filter((m) => m > 0 && L(m) > -70);
  if (!abs.length) return null;
  const rel = L(abs.reduce((a, m) => a + m, 0) / abs.length) - 10;
  const g = abs.filter((m) => L(m) > rel);
  return L(g.reduce((a, m) => a + m, 0) / g.length);
}

/** The `seconds` of steady playing at the middle loudness of a take (mono): windows where every 100 ms is above
 *  -50 dBFS, the one whose loudness is the median. null if no such window. */
export function steadyClip(x, rate = 48000, seconds = 3) {
  const hop = Math.round(0.1 * rate), n = Math.round(seconds * rate), blocks = [];
  for (let s = 0; s + hop <= x.length; s += hop) { let e = 0; for (let i = s; i < s + hop; i++) e += x[i] * x[i]; blocks.push(10 * Math.log10(e / hop + 1e-20)); }
  const per = Math.round(n / hop), cands = [];
  for (let b = 0; b + per <= blocks.length; b++) {
    const w = blocks.slice(b, b + per);
    if (w.every((v) => v > -50)) cands.push([b, w.reduce((a, v) => a + 10 ** (v / 10), 0)]);
  }
  if (!cands.length) return null;
  cands.sort((p, q) => p[1] - q[1]);
  const b = cands[Math.floor(cands.length / 2)][0];
  return x.slice(b * hop, b * hop + n);
}
