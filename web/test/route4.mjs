import { HelixSession, K } from "../src/proto.js";
import { decodeAll, at, m, MPMap } from "../src/mp.js";
import { TCPPipe } from "./tcppipe.mjs";
const show = (v) => v instanceof MPMap ? "{" + v.pairs.map(([k, x]) => `${k}:${show(x)}`).join(",") + "}" : Array.isArray(v) ? "[" + v.map(show).join(",") + "]" : JSON.stringify(v);
const s = await HelixSession.open(await TCPPipe.connect());
const body = async () => show(at(decodeAll(await s.readCurrent())[2], 0, 22, 9));
const raw = (args) => s.run(() => s._request({ device: 0x1080, host: 0x03ed, services: [6] }, 42, args));
try {
  await s.selectPreset(0, 0);
  console.log("before   ", await body());
  await raw(m(K.block, 9, 51, 2)); console.log("51:2     ", await body());
  for (const key of [54, 55, 56, 57, 58, 60, 61, 62, 63, 70, 99]) {
    await s.selectPreset(0, 0);
    let r = "ok"; try { await raw(m(K.block, 9, key, 2)); } catch (e) { r = e.message.match(/-?\d+\)/)?.[0]; }
    const b = await body(); if (r === "ok") console.log(`${key}:2`.padEnd(9), r, b);
  }
} finally { await s.selectPreset(2, 0); await s.close(); }
