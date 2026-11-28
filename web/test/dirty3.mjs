import fs from "node:fs";
import { HelixSession, slotLabel } from "../src/proto.js";
import { parsePreset } from "../src/preset.js";
import { TCPPipe } from "./tcppipe.mjs";
const src = fs.readFileSync(new URL("../src/app.js", import.meta.url), "utf8");
const body = src.slice(src.indexOf("function toneOf(d) {"), src.indexOf("\n}\n", src.indexOf("function toneOf(d) {")) + 2);
const toneOf = new Function("KIND", `${body}; return toneOf;`)({ block: 6, input: 0 });
const s = await HelixSession.open(await TCPPipe.connect());
try {
  for (const [sl, i] of [[0, 0], [0, 1], [0, 5], [1, 0], [2, 1], [2, 4], [3, 0]]) {
    await s.selectPreset(sl, i);
    const d = toneOf(parsePreset(await s.readCurrent())) !== toneOf(parsePreset(await s.readStored(sl, i)));
    console.log(`setlist ${sl} ${slotLabel(i)} ${(await s.presetInfo()).name}: ${d ? "DIRTY (false alarm)" : "clean"}`);
  }
} finally { await s.selectPreset(2, 0); await s.close(); }
