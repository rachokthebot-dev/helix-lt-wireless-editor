// Read-only: prints every notification the Helix sends for N seconds (default 20).
import { HelixSession } from "../src/proto.js";
import { MPMap, Raw } from "../src/mp.js";
import { TCPPipe } from "./tcppipe.mjs";
const show = (v) => v instanceof MPMap ? Object.fromEntries(v.pairs.map(([k, x]) => [k, show(x)])) : Array.isArray(v) ? v.map(show) : v instanceof Raw ? v.text : v;
const s = await HelixSession.open(await TCPPipe.connect());
const end = Date.now() + 1000 * (+process.argv[2] || 20);
try {
  while (Date.now() < end) {
    for (const e of await s.poll()) console.log(new Date().toISOString().slice(11, 19), e.event, JSON.stringify(show(e.args)));
    await new Promise((r) => setTimeout(r, 500));
  }
} finally { await s.close(); }
