import { HelixSession } from "../src/proto.js";
import { parsePreset, renameSnapshotBlob } from "../src/preset.js";
import { MPMap, Raw } from "../src/mp.js";
import { TCPPipe } from "./tcppipe.mjs";
const show = (v) => v instanceof MPMap ? "{" + v.pairs.map(([k, x]) => `${k}:${show(x)}`).join(",") + "}" : Array.isArray(v) ? `[${v.length}]` : v instanceof Raw ? `<${v.bytes.length}B>` : JSON.stringify(v);
let on = false;
const s = await HelixSession.open(await TCPPipe.connect(), { trace: (d, b) => on && d === "MSG" && console.log("MSG", show(b)) });
try {
  const blob = await s.readCurrent();
  const r = renameSnapshotBlob(blob, 2, "HXT2");
  on = true;
  const t0 = Date.now();
  try { await s.writeCurrent(r, (b) => parsePreset(b).snapshots[2].name === "HXT2"); console.log("LANDED", Date.now() - t0, "ms"); } catch (e) { console.log("ERR", e.message, Date.now() - t0); }
  on = false;
} finally { await s.close(); }
