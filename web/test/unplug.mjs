// Helix cable-pull test, unattended. Phase 1: nobody connected, the cable is pulled and replugged.
// Phase 2: an editor session is held (the bridge light goes steady), the cable is pulled again;
// the session must fail cleanly and a fresh one must work after the replug.
import { HelixSession } from "../src/proto.js";
import { TCPPipe } from "./tcppipe.mjs";
const log = (...a) => console.log(new Date().toTimeString().slice(0, 8), ...a);
const st = async () => { try { return await (await fetch("http://192.168.1.52/status.json")).json(); } catch { return null; } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const waitHelix = async (want, label, ms = 600000) => { const end = Date.now() + ms; for (;;) { const s = await st(); if (s && s.helix === want) { log(label, JSON.stringify(s)); return; } if (Date.now() > end) throw new Error(`timeout waiting for ${label}`); await sleep(500); } };
const smoke = async (label) => { const s = await HelixSession.open(await TCPPipe.connect()); try { const i = await s.presetInfo(); const d = await s.readCurrent(); log(`${label}: OK, ${i.name}, document ${d.length} bytes`); } finally { await s.close(); } };
try {
  log("phase 1: waiting for the cable to be pulled (nobody connected)");
  await waitHelix(false, "Helix gone");
  await waitHelix(true, "Helix back");
  await sleep(3000); await smoke("after replug #1");
  log("phase 2: holding a session; light should be steady green. Pull the cable again.");
  const s = await HelixSession.open(await TCPPipe.connect());
  let failed = null;
  const t0 = Date.now();
  while (!failed) { try { await s.poll(); await sleep(500); } catch (e) { failed = e; } if (Date.now() - t0 > 600000) break; }
  log("held session ended:", failed ? failed.message : "timeout");
  await s.close().catch(() => {});
  const after = await st(); log("bridge after the pull:", JSON.stringify(after));
  await waitHelix(true, "Helix back");
  await sleep(3000); await smoke("after replug #2");
  log("DONE");
} catch (e) { log("ERROR", e.message); }
process.exit(0);
