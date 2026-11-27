import { HelixSession, slotLabel } from "../src/proto.js";
import { TCPPipe } from "./tcppipe.mjs";
const s = await HelixSession.open(await TCPPipe.connect());
try { for (const sl of [5, 6]) { const n = await s.presets(sl); const used = n.map((x, i) => [i, x]).filter(([, x]) => x !== "New Preset"); console.log(sl, used.length ? used.map(([i, x]) => `${slotLabel(i)} ${x}`).join(", ") : "all New Preset"); } }
finally { await s.close(); }
