// Probes the operations an .hlx import needs, on FACTORY 1 01A's empty position 8 (edit buffer, reloaded after).
import fs from "node:fs";
import { HelixSession } from "../src/proto.js";
import { parsePreset } from "../src/preset.js";
import { TCPPipe } from "./tcppipe.mjs";
const cat = JSON.parse(fs.readFileSync(new URL("../src/catalog.json", import.meta.url)));
const num = (sym) => cat.syms.indexOf(sym);
const s = await HelixSession.open(await TCPPipe.connect());
const orig = await s.presetInfo();
const slot = async (n) => parsePreset(await s.readCurrent()).slots.find((x) => x.number === n);
const show = (x) => `kind ${x.kind} model ${x.model} ${cat.syms[x.model] ?? ""} paired ${x.pairedModel} vals ${JSON.stringify(x.values).slice(0, 60)} cab ${JSON.stringify(x.cabValues).slice(0, 50)}`;
const tryit = async (label, fn) => { try { await fn(); console.log("ok  ", label); } catch (e) { console.log("FAIL", label, e.message); } };
try {
  await s.selectPreset(0, 0);
  const B = 21;
  console.log("start:", show(await slot(B)));
  await tryit("set model Scream 808", () => s.setModel(B, num("HD2_DistScream808Mono")));
  console.log("  ->", show(await slot(B)));
  await tryit("set Gain param", () => s.setParam(B, 0, 0.9, true));
  console.log("  ->", show(await slot(B)));
  await tryit("cab alone (paired = itself)", () => s.setModel(B, num("HD2_Cab4x12Greenback25"), num("HD2_Cab4x12Greenback25")));
  console.log("  ->", show(await slot(B)));
  const cabIds = cat.models[num("HD2_Cab4x12Greenback25")][2].length;
  await tryit(`cab @mic via param index ${cabIds}`, () => s.setParam(B, cabIds, 3, false));
  console.log("  ->", show(await slot(B)));
  await tryit("amp + cab", () => s.setModel(B, num("HD2_AmpBritPlexiBrt"), num("HD2_Cab4x12Greenback25")));
  console.log("  ->", show(await slot(B)));
  await tryit("delay, @trails via extra index", async () => { const d = num("HD2_DelaySimpleDelayMono"); await s.setModel(B, d); await s.setParam(B, cat.models[d][2].length, true, false); });
  console.log("  ->", show(await slot(B)));
  await tryit("assign Mix to EXP 1 with range", async () => { await s.assignController(B, 2, 1); await s.setControllerRange(B, 2, 0.1, 0.9); });
  const d = parsePreset(await s.readCurrent());
  const ex = (await s.readCurrent()) && null;
  console.log("  -> EXP1 entries:", JSON.stringify(d.tone.get(4)?.[1]?.map?.((e) => [e.get(1).get(5), e.get(1).get(6)?.get(29), e.get(1).get(2), e.get(1).get(3)])));
  await tryit("clear the block", () => s.clearBlock(B));
  console.log("  ->", show(await slot(B)));
} finally { await s.selectPreset(orig.setlist, orig.slot).catch((e) => console.log("restore failed", e.message)); await s.close(); }
