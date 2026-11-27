// MessagePack for the Helix editor protocol.
//
// Line 6 strings are C strings: the declared length counts a trailing NUL, and
// preset documents travel as str-typed blobs that are not UTF-8. So str values
// decode to `Raw` (bytes plus where they sat in the buffer), and maps decode to
// `MPMap` (integer keys, order kept). Ported from HelixKit/MsgPack.swift, which
// follows TonePush (github.com/crmne/tonepush, MIT).

export class Raw {
  constructor(bytes, start = -1, end = -1, bin = false) { this.bytes = bytes; this.start = start; this.end = end; this.bin = bin; }
  /** Text with Line 6's trailing NULs removed. */
  get text() {
    let n = this.bytes.length;
    while (n && this.bytes[n - 1] === 0) n--;
    return new TextDecoder().decode(this.bytes.subarray(0, n));
  }
  toString() { return this.text; }
}

export class MPMap {
  constructor(pairs = []) { this.pairs = pairs; }
  get(k) { for (const [a, b] of this.pairs) if (a === k) return b; return undefined; }
  has(k) { return this.pairs.some(([a]) => a === k); }
  set(k, v) { for (const p of this.pairs) if (p[0] === k) { p[1] = v; return this; } this.pairs.push([k, v]); return this; }
  get size() { return this.pairs.length; }
}

/** Float marker so encode() writes float32 even for whole numbers. */
export class F32 { constructor(v) { this.v = v; } }

/** A map literal with integer keys, in order: m(107, 2, 108, 5). */
export function m(...kv) { const p = []; for (let i = 0; i < kv.length; i += 2) p.push([kv[i], kv[i + 1]]); return new MPMap(p); }

export function decode(buf, offset = 0) {
  const r = new Reader(buf, offset);
  return r.read();
}

/** Every top-level value in the buffer (a preset document holds three). */
export function decodeAll(buf) {
  const r = new Reader(buf, 0), out = [];
  while (r.pos < buf.length) out.push(r.read());
  return out;
}

export class Reader {
  constructor(buf, pos = 0) { this.buf = buf; this.pos = pos; this.dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength); }
  take(n) {
    if (n < 0 || this.pos + n > this.buf.length) throw new Error(`msgpack truncated at ${this.pos} (need ${n})`);
    const s = this.pos; this.pos += n; return s;
  }
  u8() { return this.buf[this.take(1)]; }
  u16() { return this.dv.getUint16(this.take(2)); }
  u32() { return this.dv.getUint32(this.take(4)); }
  read() {
    const t = this.u8();
    if (t <= 0x7f) return t;
    if (t >= 0xe0) return t - 0x100;
    if (t >= 0x80 && t <= 0x8f) return this.map(t & 0x0f);
    if (t >= 0x90 && t <= 0x9f) return this.array(t & 0x0f);
    if (t >= 0xa0 && t <= 0xbf) return this.str(t & 0x1f);
    switch (t) {
      case 0xc0: return null;
      case 0xc2: return false;
      case 0xc3: return true;
      case 0xc4: return this.bin(this.u8());
      case 0xc5: return this.bin(this.u16());
      case 0xc6: return this.bin(this.u32());
      case 0xca: return this.dv.getFloat32(this.take(4));
      case 0xcb: return this.dv.getFloat64(this.take(8));
      case 0xcc: return this.u8();
      case 0xcd: return this.u16();
      case 0xce: return this.u32();
      case 0xcf: return Number(this.dv.getBigUint64(this.take(8)));
      case 0xd0: return this.dv.getInt8(this.take(1));
      case 0xd1: return this.dv.getInt16(this.take(2));
      case 0xd2: return this.dv.getInt32(this.take(4));
      case 0xd3: return Number(this.dv.getBigInt64(this.take(8)));
      case 0xd9: return this.str(this.u8());
      case 0xda: return this.str(this.u16());
      case 0xdb: return this.str(this.u32());
      case 0xdc: return this.array(this.u16());
      case 0xdd: return this.array(this.u32());
      case 0xde: return this.map(this.u16());
      case 0xdf: return this.map(this.u32());
      case 0xd4: return this.ext(1);
      case 0xd5: return this.ext(2);
      case 0xd6: return this.ext(4);
      case 0xd7: return this.ext(8);
      case 0xd8: return this.ext(16);
      case 0xc7: return this.ext(this.u8());
      case 0xc8: return this.ext(this.u16());
      case 0xc9: return this.ext(this.u32());
    }
    throw new Error(`msgpack: unsupported type byte 0x${t.toString(16)} at ${this.pos - 1}`);
  }
  str(n) { const s = this.take(n); return new Raw(this.buf.subarray(s, s + n), s, s + n, false); }
  bin(n) { const s = this.take(n); return new Raw(this.buf.subarray(s, s + n), s, s + n, true); }
  ext(n) { this.u8(); const s = this.take(n); return { ext: this.buf.subarray(s, s + n) }; }
  array(n) { const a = new Array(n); for (let i = 0; i < n; i++) a[i] = this.read(); return a; }
  map(n) { const p = new Array(n); for (let i = 0; i < n; i++) { const k = this.read(); p[i] = [k, this.read()]; } return new MPMap(p); }
}

/** Encode a request. Numbers: integers go out in the smallest form, non-integers (or F32) as float32. */
export function encode(v) {
  const out = [];
  write(v, out);
  return Uint8Array.from(out);
}

function be(out, n, bytes) { for (let i = bytes - 1; i >= 0; i--) out.push((n / 2 ** (8 * i)) & 0xff); }

function header(out, n, small, smallMax, w8, w16, w32) {
  if (n < smallMax) out.push(small | n);
  else if (w8 !== null && n < 256) out.push(w8, n);
  else if (n < 65536) { out.push(w16); be(out, n, 2); }
  else { out.push(w32); be(out, n, 4); }
}

function write(v, out) {
  if (v === null || v === undefined) return out.push(0xc0);
  if (v === true) return out.push(0xc3);
  if (v === false) return out.push(0xc2);
  if (v instanceof F32 || (typeof v === "number" && !Number.isInteger(v))) {
    const f = new DataView(new ArrayBuffer(4)); f.setFloat32(0, v instanceof F32 ? v.v : v);
    return out.push(0xca, f.getUint8(0), f.getUint8(1), f.getUint8(2), f.getUint8(3));
  }
  if (typeof v === "number") {
    if (v >= 0) {
      if (v < 128) return out.push(v);
      if (v < 256) return out.push(0xcc, v);
      if (v < 65536) { out.push(0xcd); return be(out, v, 2); }
      out.push(0xce); return be(out, v, 4);
    }
    if (v >= -32) return out.push(v & 0xff);
    if (v >= -128) return out.push(0xd0, v & 0xff);
    if (v >= -32768) { out.push(0xd1); return be(out, v & 0xffff, 2); }
    out.push(0xd2); return be(out, v >>> 0, 4);
  }
  if (typeof v === "string") { // a Line 6 string: NUL-terminated
    const b = new TextEncoder().encode(v);
    header(out, b.length + 1, 0xa0, 32, 0xd9, 0xda, 0xdb);
    for (const x of b) out.push(x);
    return out.push(0);
  }
  if (v instanceof Raw) {
    if (v.bin) header(out, v.bytes.length, 0, 0, 0xc4, 0xc5, 0xc6);
    else header(out, v.bytes.length, 0xa0, 32, 0xd9, 0xda, 0xdb);
    for (const x of v.bytes) out.push(x);
    return;
  }
  if (v instanceof Uint8Array) { header(out, v.length, 0, 0, 0xc4, 0xc5, 0xc6); for (const x of v) out.push(x); return; }
  if (Array.isArray(v)) { header(out, v.length, 0x90, 16, null, 0xdc, 0xdd); for (const x of v) write(x, out); return; }
  if (v instanceof MPMap) { header(out, v.size, 0x80, 16, null, 0xde, 0xdf); for (const [k, x] of v.pairs) { write(k, out); write(x, out); } return; }
  throw new Error(`msgpack: cannot encode ${typeof v}`);
}

/** Path lookup through maps (integer keys) and arrays: at(tone, 10, 10, 0, 4). */
export function at(v, ...path) {
  for (const k of path) {
    if (v instanceof MPMap) v = v.get(k);
    else if (Array.isArray(v)) v = v[k];
    else return undefined;
    if (v === undefined || v === null) return v;
  }
  return v;
}

export const text = (v) => (v instanceof Raw ? v.text : v == null ? "" : String(v));
