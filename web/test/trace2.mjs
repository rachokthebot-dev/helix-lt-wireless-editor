import { HelixSession } from "../src/proto.js";
import { TCPPipe } from "./tcppipe.mjs";
const hex = (b) => Array.from(b.slice(0, 20), (x) => x.toString(16).padStart(2, "0")).join(" ") + ` (${b.length})`;
let on = false;
const s = await HelixSession.open(await TCPPipe.connect(), { trace: (d, b) => on && console.log(d, hex(b)) });
on = true;
try { await s.setlists(); console.log("--- setlists ok"); await s.presets(2); console.log("ok"); } catch (e) { console.log("ERR", e.message); } finally { on = false; await s.close(); }
