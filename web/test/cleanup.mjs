// Empties USER 5 slots that the tests named UITEST*/HXTEST*, nothing else.
import { HelixSession, slotLabel } from "../src/proto.js";
import { TCPPipe } from "./tcppipe.mjs";
const s = await HelixSession.open(await TCPPipe.connect());
try {
  const names = await s.presets(6);
  for (const [i, n] of names.entries()) if (/^(UITEST|HXTEST)/.test(n)) { await s.emptySlot(6, i); console.log("emptied USER 5", slotLabel(i), n); }
} finally { await s.close(); }
