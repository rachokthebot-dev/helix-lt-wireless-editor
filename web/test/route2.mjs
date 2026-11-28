// Explores how the LT takes Output To, on FACTORY 1 01A (edit buffer; reloaded at the end).
import { HelixSession, K } from "../src/proto.js";
import { parsePreset, KIND } from "../src/preset.js";
import { m } from "../src/mp.js";
import { TCPPipe } from "./tcppipe.mjs";
const s = await HelixSession.open(await TCPPipe.connect());
const rd = async () => parsePreset(await s.readCurrent()).slots.filter((x) => x.kind === KIND.output).map((x) => `${x.number}:${x.ioSelect}`).join(" ");
const raw = (args) => s.run(() => s._request({ device: 0x1080, host: 0x03ed, services: [6] }, 42, args));
try {
  await s.selectPreset(0, 0);
  console.log("start", await rd());
  for (const [label, args] of [
    ["51:1", m(K.block, 9, 51, 1)], ["51:5", m(K.block, 9, 51, 5)],
    ["51:1 +26:0", m(K.block, 9, K.path, 0, 51, 1)],
    ["52:1", m(K.block, 9, 52, 1)], ["53:1", m(K.block, 9, 53, 1)], ["50:1", m(K.block, 9, 50, 1)],
  ]) {
    await s.selectPreset(0, 0);
    let r; try { r = JSON.stringify(await raw(args)); } catch (e) { r = e.message; }
    console.log(label.padEnd(12), "->", r?.slice(0, 80), "|", await rd());
  }
} finally { await s.selectPreset(2, 0); await s.close(); }
