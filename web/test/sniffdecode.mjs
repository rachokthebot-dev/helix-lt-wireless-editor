// Decodes /tmp/hxsniff.log (HX Edit's OUT transfers) into requests: time, opcode, args.
import fs from "node:fs";
import { decode, MPMap, Raw } from "../src/mp.js";
const show = (v) => v instanceof MPMap ? "{" + v.pairs.map(([k, x]) => `${k}:${show(x)}`).join(",") + "}" : Array.isArray(v) ? (v.length > 8 ? `[${v.length}]` : "[" + v.map(show).join(",") + "]") : v instanceof Raw ? (v.bytes.length > 24 ? `<${v.bytes.length}B>` : JSON.stringify(v.text)) : JSON.stringify(v);
const streams = new Map();
const skip = new Set((process.argv[2] ?? "23,99,24,0,1,4,22").split(",").map(Number));
for (const line of fs.readFileSync("/tmp/hxsniff.log", "utf8").split("\n")) {
  const [t, , , hex] = line.split(" ");
  if (!hex) continue;
  const b = Buffer.from(hex, "hex");
  let pos = 0;
  while (b.length - pos >= 16) {
    const len = b[pos] | (b[pos + 1] << 8) | (b[pos + 2] << 16), dst = b.readUInt16LE(pos + 4);
    const type = b.readUInt16BE(pos + 10);
    if (type & 4) {
      const data = b.subarray(pos + 16, pos + 8 + len);
      let st = streams.get(dst) ?? Buffer.alloc(0); st = Buffer.concat([st, data]);
      while (st.length >= 8) {
        const n = st.readUInt32LE(4);
        if (st.length < 8 + n) break;
        try {
          const msg = decode(new Uint8Array(st.subarray(8, 8 + n)));
          if (msg instanceof MPMap && msg.has(100) && !skip.has(msg.get(100))) console.log(new Date(+t * 1000).toTimeString().slice(0, 8), `ch ${dst.toString(16)}`, `op ${msg.get(100)}`, show(msg.get(101)));
        } catch {}
        st = st.subarray(8 + n);
      }
      streams.set(dst, st);
    }
    pos += (8 + len + 3) & ~3;
  }
}
