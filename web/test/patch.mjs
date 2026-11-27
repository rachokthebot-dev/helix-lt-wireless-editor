// Offline check of the byte patcher on the saved Gig document.
import fs from "node:fs";
import { parsePreset, copySnapshotBlob, renameSnapshotBlob } from "../src/preset.js";
import { decodeAll } from "../src/mp.js";
const blob = new Uint8Array(fs.readFileSync(new URL("./fixture-gig.bin", import.meta.url)));
const a = parsePreset(blob);
const b = copySnapshotBlob(blob, 3, 5), pb = parsePreset(b);
const same = (x, y) => JSON.stringify(x) === JSON.stringify(y);
console.log("enabled copied", same(pb.snapshots[5].enabled, a.snapshots[3].enabled), "values copied", same([...pb.snapshots[5].values], [...a.snapshots[3].values]));
console.log("others untouched", [0, 1, 2, 3, 4, 6, 7].every((k) => same(pb.snapshots[k].enabled, a.snapshots[k].enabled) && same([...pb.snapshots[k].values], [...a.snapshots[k].values])));
console.log("names kept", pb.snapshots.map((s) => s.name).join("|"));
console.log("slots unchanged", same(pb.slots.map((s) => s.values), a.slots.map((s) => s.values)));
// section table: last two words must equal the end of the snapshot section; check against a fresh parse
const t = (x) => { const [, tb] = decodeAll(x); const dv = new DataView(x.buffer, x.byteOffset); const w = []; for (let o = tb.start; o < tb.end; o += 4) w.push(dv.getUint32(o, true)); return w; };
console.log("table before", t(blob).join(","), "len", blob.length); console.log("table after ", t(b).join(","), "len", b.length);
const r = renameSnapshotBlob(b, 5, "COPYTEST"); console.log("rename after copy", parsePreset(r).snapshots[5].name);
