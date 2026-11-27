import { HelixSession } from "../src/proto.js";
import { parsePreset, KIND } from "../src/preset.js";
import { TCPPipe } from "./tcppipe.mjs";
const s = await HelixSession.open(await TCPPipe.connect());
try {
  const rd = async () => parsePreset(await s.readCurrent()).slots.filter((x) => x.kind === KIND.output || x.kind === KIND.input).map((x) => `${x.number}:${x.ioSelect}`).join(" ");
  console.log("start", await rd());
  for (const [blk, vals] of [[9, [2, 3, 4, 5, 6, 0, 1]], [29, [5, 6, 2, 1]]]) {
    for (const v of vals) { let e = ""; try { await s.setRouting(blk, v); } catch (x) { e = x.message; } console.log(`block ${blk} <- ${v}:`, await rd(), e); }
  }
} finally { await s.selectPreset(0, 0); await s.close(); }
