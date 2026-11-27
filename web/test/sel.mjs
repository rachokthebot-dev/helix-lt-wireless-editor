import { HelixSession } from "../src/proto.js";
import { TCPPipe } from "./tcppipe.mjs";
const [sl, slot] = process.argv.slice(2).map(Number);
const s = await HelixSession.open(await TCPPipe.connect());
try { await s.selectPreset(sl, slot); console.log(await s.presetInfo()); } finally { await s.close(); }
