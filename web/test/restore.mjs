import { HelixSession } from "../src/proto.js";
import { TCPPipe } from "./tcppipe.mjs";
const s = await HelixSession.open(await TCPPipe.connect());
try { await s.selectPreset(2, 0); console.log("loaded", await s.presetInfo()); } finally { await s.close(); }
