// Snapshot copy as one document write, on FACTORY 1 01A (not saved).
import { HelixSession } from "../src/proto.js";
import { parsePreset, copySnapshotBlob } from "../src/preset.js";
import { TCPPipe } from "./tcppipe.mjs";
const same = (x, y) => JSON.stringify(x) === JSON.stringify(y);
const s = await HelixSession.open(await TCPPipe.connect());
const orig = await s.presetInfo();
try {
  await s.selectPreset(0, 0);
  await s.selectSnapshot(0);
  const blob = await s.readCurrent(), a = parsePreset(blob);
  const t0 = Date.now();
  const want = copySnapshotBlob(blob, 3, 5);
  await s.writeCurrent(want, (x) => same(parsePreset(x).snapshots[5].enabled, a.snapshots[3].enabled));
  console.log(`copied snapshot 4 over 6 in ${Date.now() - t0} ms`);
  await s.selectSnapshot(5);
  const d = parsePreset(await s.readCurrent());
  const bad = d.slots.filter((x) => x.model !== null && x.enabled !== a.snapshots[3].enabled[x.number]).map((x) => `${x.number}(${x.kind}) live ${x.enabled} want ${a.snapshots[3].enabled[x.number]}`);
  console.log("active", d.activeSnapshot, "mismatches:", bad.join("; ") || "none");
  console.log("entry 5 after:", d.snapshots[5].enabled.map(Number).join(""), "src 3:", a.snapshots[3].enabled.map(Number).join(""), "orig 5:", a.snapshots[5].enabled.map(Number).join(""));
  console.log("live:", d.slots.map((x) => (x.enabled ? 1 : 0)).join(""));
} catch (e) { console.log("ERR", e.message); }
finally { await s.selectPreset(orig.setlist, orig.slot).catch((e) => console.log("restore failed", e.message)); await s.close(); }
