// Read-only: dumps the raw slot structures of stored presets, by name.
// node test/slotdump.mjs "<setlist name>" <slot> [<slot>...]
import { HelixSession } from "../src/proto.js";
import { decodeAll, at, MPMap, Raw } from "../src/mp.js";
import { TCPPipe } from "./tcppipe.mjs";
import fs from "node:fs";
const show = (v) => v instanceof MPMap ? Object.fromEntries(v.pairs.map(([k, x]) => [k, show(x)])) : Array.isArray(v) ? v.map(show) : v instanceof Raw ? (v.bytes.length > 40 ? `<${v.bytes.length}b>` : v.text) : v;
const [name, ...slots] = process.argv.slice(2);
const s = await HelixSession.open(await TCPPipe.connect());
try {
  const sl = (await s.setlists()).find((x) => x.name === name);
  for (const slot of slots.map(Number)) {
    const blob = await s.readStored(sl.index, slot);
    fs.writeFileSync(`${process.env.OUT || "."}/preset-${slot}.bin`, blob);
    const [, , tone] = decodeAll(blob);
    console.log(`=== slot ${slot}`);
    for (const dsp of [0, 1]) (at(tone, dsp, 22) || []).forEach((x, i) => {
      if (at(x, 19) === 8) return;
      const b = show(at(x, 20)); for (const k of [11, 12, 7]) if (b?.[k]?.[4]) b[k][4] = `[${b[k][4].length} vals]`;
      console.log(dsp, i, "kind", at(x, 19), JSON.stringify(b));
    });
    console.log("dsp keys", [0, 1].map((d) => JSON.stringify(Object.fromEntries((at(tone, d).pairs || []).filter(([k]) => k !== 22).map(([k, v]) => [k, show(v)])))).join("\n"));
    console.log("snap", at(tone, 10, 6), JSON.stringify(show(at(tone, 10, 10, at(tone, 10, 6), 3))));
  }
} finally { await s.close(); }
