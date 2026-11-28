// Holds an editor session (bridge light steady green) until the Helix cable is pulled; then checks recovery.
import { HelixSession } from "../src/proto.js";
import { TCPPipe } from "./tcppipe.mjs";
const log = (...a) => console.log(new Date().toTimeString().slice(0, 8), ...a);
const st = async () => { try { return await (await fetch("http://192.168.1.52/status.json")).json(); } catch { return null; } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const s = await HelixSession.open(await TCPPipe.connect());
log("holding a session:", JSON.stringify(await st()));
let failed = null; const t0 = Date.now();
while (!failed && Date.now() - t0 < 1800000) { try { await s.poll(); } catch (e) { failed = e; } await sleep(500); }
log("held session ended:", failed?.message ?? "timeout"); await s.close().catch(() => {});
await sleep(1000); log("bridge right after:", JSON.stringify(await st()));
for (;;) { const x = await st(); if (x?.helix) { log("Helix back:", JSON.stringify(x)); break; } await sleep(500); }
await sleep(3000);
const s2 = await HelixSession.open(await TCPPipe.connect());
try { const i = await s2.presetInfo(); const d = await s2.readCurrent(); log(`fresh session OK: ${i.name}, ${d.length} bytes`); } catch (e) { log("fresh session FAILED", e.message); } finally { await s2.close(); }
process.exit(0);
