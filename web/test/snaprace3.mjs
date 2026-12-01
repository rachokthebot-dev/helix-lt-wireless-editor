// Repeats device.mjs's per-snapshot sequence on FACTORY 1 01A's edit buffer, reading the preset after each
// step, and prints the trace of any round where snapshot 1's value is lost. Reloads the original preset at the end.
import { HelixSession } from "../src/proto.js";
import { parsePreset, KIND } from "../src/preset.js";
import { TCPPipe } from "./tcppipe.mjs";
const s = await HelixSession.open(await TCPPipe.connect());
const original = await s.presetInfo();
try {
  for (let round = 0; round < 6; round++) {
    await s.selectPreset(0, 0);
    let d = parsePreset(await s.readCurrent());
    const blk = d.slots.find((x) => x.kind === KIND.block && x.model !== null);       // what the bypass step uses
    const tgt = d.slots.find((x) => x.model === 119 || x.model === 124).number;
    await s.selectSnapshot(0); await s.setEnabled(blk.number, true);
    await s.selectSnapshot(1); await s.setEnabled(blk.number, false);
    const trace = [];
    const look = async (what) => { d = parsePreset(await s.readCurrent()); const place = d.controlled.get(`${tgt}:0`);
      trace.push(`${what.padEnd(22)} active ${d.activeSnapshot + 1} live ${d.slots.find((x) => x.number === tgt).values[0]} stored ${place === undefined ? "-" : d.snapshots.slice(0, 2).map((x) => x.values.get(place)).join("|")}`); };
    await s.setSnapshotControlled(tgt, 0, true); await look("assigned");
    await s.selectSnapshot(0); await look("snapshot 1");
    await s.setParam(tgt, 0, -48, true); await look("set -48");
    await s.selectSnapshot(1); await look("snapshot 2");
    await s.setParam(tgt, 0, -12, true); await look("set -12");
    const lost = d.snapshots[0].values.get(d.controlled.get(`${tgt}:0`)) !== -48;
    console.log(`round ${round + 1}: ${lost ? "LOST" : "ok"}`); if (lost) console.log(trace.join("\n"));
  }
} finally { await s.selectPreset(original.setlist, original.slot); await s.close(); }
