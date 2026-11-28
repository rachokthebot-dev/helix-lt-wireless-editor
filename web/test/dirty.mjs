// Checks the editor's "unsaved edits" test against the Helix: clean after loading Gig, dirty after one change.
import fs from "node:fs";
import { HelixSession } from "../src/proto.js";
import { parsePreset } from "../src/preset.js";
import { TCPPipe } from "./tcppipe.mjs";
const src = fs.readFileSync(new URL("../src/app.js", import.meta.url), "utf8");
const body = src.slice(src.indexOf("function toneOf(d) {"), src.indexOf("\n}\n", src.indexOf("function toneOf(d) {")) + 2);
const toneOf = new Function("KIND", `${body}; return toneOf;`)({ block: 6, input: 0 });
const s = await HelixSession.open(await TCPPipe.connect());
try {
  await s.selectPreset(2, 0);
  const cur = () => s.readCurrent().then(parsePreset), stored = parsePreset(await s.readStored(2, 0));
  console.log("Gig just loaded -> dirty?", toneOf(await cur()) !== toneOf(stored));
  await s.selectSnapshot(3);
  console.log("switched to snapshot 4 only -> dirty?", toneOf(await cur()) !== toneOf(stored));
  await s.selectSnapshot(0);
  const d = await cur(), blk = d.slots.find((x) => x.model !== null && x.kind === 6 && typeof x.values[0] === "number" && !d.controlled.has(`${x.number}:0`));
  await s.setParam(blk.number, 0, blk.values[0] > 0.5 ? 0.2 : 0.8, true);
  console.log("one knob changed -> dirty?", toneOf(await cur()) !== toneOf(stored));
} finally { await s.selectPreset(2, 0); await s.close(); }
