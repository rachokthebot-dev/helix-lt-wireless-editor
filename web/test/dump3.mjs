import fs from "node:fs";
import { decodeAll, at, MPMap, Raw } from "../src/mp.js";
const blob = new Uint8Array(fs.readFileSync(new URL("./fixture-gig.bin", import.meta.url)));
const [, , tone] = decodeAll(blob);
const show = (v, d = 0) => v instanceof MPMap ? "{" + v.pairs.map(([k, x]) => `${k}: ${d > 3 ? "…" : show(x, d + 1)}`).join(", ") + "}" : Array.isArray(v) ? "[" + v.map((x) => show(x, d + 1)).join(", ") + "]" : v instanceof Raw ? JSON.stringify(v.text).slice(0, 30) : JSON.stringify(v);
for (const k of [7, 8, 10, 19, 22]) { const s = at(tone, k < 20 ? 0 : 1, 22, k % 20); console.log("slot", k, show(s).slice(0, 500)); }
console.log("tone keys", tone.pairs.map(([k]) => k).join(","));
console.log("tone[3]", show(at(tone,3)).slice(0,400));
console.log("tone[6]", show(at(tone,6)), "tone[5] tempo", at(tone,5,16));
console.log("ctl 19 first", show(at(tone,4,19,0)));
