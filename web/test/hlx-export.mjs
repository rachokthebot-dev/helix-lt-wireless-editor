// Offline: export the saved Gig document as .hlx and compare its shape with a real HX Edit LT file.
import fs from "node:fs";
import { useCatalog } from "../src/catalog.js";
import { toHlx } from "../src/hlx.js";
useCatalog(JSON.parse(fs.readFileSync(new URL("../src/catalog.json", import.meta.url))));
const blob = new Uint8Array(fs.readFileSync(new URL("./fixture-gig.bin", import.meta.url)));
const { file, skipped } = toHlx(blob, "Gig");
fs.writeFileSync("/tmp/gig-export.hlx", JSON.stringify(file, null, 1));
console.log("skipped:", skipped);
const t = file.data.tone;
for (const [k, v] of Object.entries(t.dsp0)) console.log("dsp0", k, JSON.stringify(v).slice(0, 170));
console.log("snapshot0", JSON.stringify(t.snapshot0).slice(0, 400));
console.log("controller", JSON.stringify(t.controller).slice(0, 400));
// shape check against a real file
const real = JSON.parse(fs.readFileSync(process.env.HOME + "/claude/projects/guitar-practice-apps/packages/gain-estimator/data/skeleton.hlx.json"));
const keys = (o) => Object.keys(o).sort().join(",");
console.log("top keys ours/real:", keys(file), "|", keys(real));
console.log("data keys ours/real:", keys(file.data), "|", keys(real.data));
console.log("tone keys missing vs real:", Object.keys(real.data.tone).filter((k) => !(k in t)).join(",") || "none");
console.log("snapshot keys ours/real:", keys(t.snapshot0), "|", keys(real.data.tone.snapshot0));
