import fs from "node:fs";
import { decodeAll, at, MPMap, Raw } from "../src/mp.js";
const blob = new Uint8Array(fs.readFileSync(new URL("./fixture-gig.bin", import.meta.url)));
const [, , tone] = decodeAll(blob);
const show = (v, d = 0) => v instanceof MPMap ? "{" + v.pairs.map(([k, x]) => `${k}: ${d > 2 ? "…" : show(x, d + 1)}`).join(", ") + "}"
  : Array.isArray(v) ? "[" + (d > 3 ? v.length + " items" : v.map((x) => show(x, d + 1)).join(", ")) + "]"
  : v instanceof Raw ? JSON.stringify(v.text).slice(0, 30) : JSON.stringify(v);
for (const k of [0, 3, 9]) { const s = at(tone, 0, 22, k); console.log("dsp0 slot", k, show(s).slice(0, 600)); }
console.log("dsp1 slot 9", show(at(tone, 1, 22, 9)).slice(0, 400));
for (const i of [0, 3]) { console.log("snap", i, "[1]", show(at(tone, 10, 10, i, 1)).slice(0, 700)); }
console.log("snap0 [3]", show(at(tone, 10, 10, 0, 3)).slice(0, 300));
console.log("controllers 19 first", show(at(tone, 4, 19, 0)));
console.log("controllers 1", show(at(tone, 4, 1)));
