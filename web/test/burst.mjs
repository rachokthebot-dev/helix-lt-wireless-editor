// One document write with the bridge pacing a burst; FACTORY 1 01A, not saved.
import { HelixSession } from "../src/proto.js";
import { parsePreset, renameSnapshotBlob } from "../src/preset.js";
import { TCPPipe } from "./tcppipe.mjs";
const s = await HelixSession.open(await TCPPipe.connect());
const orig = await s.presetInfo();
try {
  await s.selectPreset(0, 0);
  const blob = await s.readCurrent();
  for (const name of ["BURST1", "BURST2"]) {
    const t0 = Date.now();
    await s.writeCurrent(renameSnapshotBlob(await s.readCurrent(), 2, name), (b) => parsePreset(b).snapshots[2].name === name);
    console.log(`renamed to ${name} in ${Date.now() - t0} ms (read + write + verify)`);
  }
  const t1 = Date.now(); await s.readCurrent(); console.log(`one document read: ${Date.now() - t1} ms`);
} catch (e) { console.log("ERR", e.message); }
finally { await s.selectPreset(orig.setlist, orig.slot).catch((e) => console.log("restore failed", e.message)); await s.close(); }
