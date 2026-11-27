import { HelixSession } from "../src/proto.js";
import { parsePreset, renameSnapshotBlob } from "../src/preset.js";
import { decodeAll } from "../src/mp.js";
import { TCPPipe } from "./tcppipe.mjs";
const s = await HelixSession.open(await TCPPipe.connect());
try {
  const blob = await s.readCurrent();
  const p = parsePreset(blob);
  console.log("names", p.snapshots.map((x) => x.name).join("|"), "len", blob.length);
  const [, table] = decodeAll(blob);
  const dv = new DataView(blob.buffer, blob.byteOffset);
  const words = []; for (let o = table.start; o < table.end; o += 4) words.push(dv.getUint32(o, true));
  console.log("table", words.join(","), "tableStart", table.start);
  const r = renameSnapshotBlob(blob, 2, "HXT2");
  const [, t2] = decodeAll(r); const dv2 = new DataView(r.buffer);
  const w2 = []; for (let o = t2.start; o < t2.end; o += 4) w2.push(dv2.getUint32(o, true));
  console.log("new table", w2.join(","), "len", r.length, "reparse", parsePreset(r).snapshots.map((x) => x.name).join("|"));
  let n = 0;
  try {
    await s.writeCurrent(r, (b) => { const names = parsePreset(b).snapshots.map((x) => x.name); if (n++ < 20) console.log("readback", b.length, names.join("|")); return names[2] === "HXT2"; });
    console.log("LANDED");
  } catch (e) { console.log("ERR", e.message); }
} finally { await s.close(); }
