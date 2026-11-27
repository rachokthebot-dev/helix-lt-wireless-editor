import { HelixSession } from "../src/proto.js";
import { parsePreset, renameSnapshotBlob } from "../src/preset.js";
import { TCPPipe } from "./tcppipe.mjs";
const hex = (b) => Array.from(b.slice(0, 16), (x) => x.toString(16).padStart(2, "0")).join(" ") + ` (${b.length})`;
let on = false;
const s = await HelixSession.open(await TCPPipe.connect(), { trace: (d, b) => on && console.log(d, hex(b)) });
try {
  const blob = await s.readCurrent();
  const r = renameSnapshotBlob(blob, 2, "HXT2");
  on = true;
  try { await s.writeCurrent(r, (b) => parsePreset(b).snapshots[2].name === "HXT2"); console.log("LANDED"); } catch (e) { console.log("ERR", e.message); }
  on = false;
} finally { await s.close(); }
