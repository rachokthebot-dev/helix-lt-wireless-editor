import { HelixSession, K } from "../src/proto.js";
import { parsePreset, KIND } from "../src/preset.js";
import { m } from "../src/mp.js";
import { TCPPipe } from "./tcppipe.mjs";
const s = await HelixSession.open(await TCPPipe.connect());
const out = async () => parsePreset(await s.readCurrent()).slots.find((x) => x.number === 9).ioSelect;
const raw = (args) => s.run(() => s._request({ device: 0x1080, host: 0x03ed, services: [6] }, 42, args));
const seen = {};
try {
  await s.selectPreset(0, 0);
  for (const v of [...Array(41).keys(), 64, 100, 128, 256, 257, 258, 512, 1024, 65536, -1]) {
    let r = "ok"; try { await raw(m(K.block, 9, 51, v)); } catch (e) { r = e.message.match(/-?\d+\)/)?.[0] ?? e.message; }
    const got = await out();
    (seen[got] ??= []).push(v + (r !== "ok" ? `(${r})` : ""));
    if (got !== 0) await raw(m(K.block, 9, 51, 0)).catch(() => {});
  }
  console.log(JSON.stringify(seen));
} finally { await s.selectPreset(2, 0); await s.close(); }
