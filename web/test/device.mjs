// Hardware test: every editor operation against the real Helix through the bridge.
//
//   node test/device.mjs [--flash]
//
// Edit-buffer tests run on FACTORY 1 01A and end by reloading the preset that
// was loaded before, which discards every change. With --flash it also tests
// the operations that write the Helix's memory, but only on slots in USER 5
// that read as empty, and it empties them again afterwards.
import fs from "node:fs";
import { HelixSession, slotLabel } from "../src/proto.js";
import { parsePreset, editableSlots, renameSnapshotBlob, KIND } from "../src/preset.js";
import { useCatalog, describe, options } from "../src/catalog.js";
import { TCPPipe } from "./tcppipe.mjs";

useCatalog(JSON.parse(fs.readFileSync(new URL("../src/catalog.json", import.meta.url))));
const FLASH = process.argv.includes("--flash");
const results = [];
const ok = (name, pass, detail = "") => { results.push({ name, pass, detail }); console.log(`${pass ? "PASS" : "FAIL"}  ${name}${detail ? "  " + detail : ""}`); };
const near = (a, b) => (typeof a === "number" && typeof b === "number" ? Math.abs(a - b) <= Math.max(1e-3, Math.abs(b) * 1e-3) : a === b);

const s = await HelixSession.open(await TCPPipe.connect());
const original = await s.presetInfo();
console.log(`loaded before the test: setlist ${original.setlist} ${slotLabel(original.slot)} ${original.name}`);
const doc = async () => parsePreset(await s.readCurrent());

function testValue(p, v) {
  if (typeof v === "boolean") return !v;
  const opts = options(p);
  if (opts) { const n = Math.min(opts.length - 1, p.max ?? opts.length - 1); return v === p.min ? Math.min(p.min + 1, n) : p.min; }
  if (p.vt === 0) return v === p.min ? p.min + 1 : p.min;
  const span = p.max - p.min, a = p.min + span * 0.3, b = p.min + span * 0.7;
  return Math.abs(v - a) > span * 0.05 ? a : b;
}

try {
  // ---- edit buffer ----
  await s.selectPreset(0, 0);
  const info = await s.presetInfo();
  ok("load preset", info.setlist === 0 && info.slot === 0, `${slotLabel(info.slot)} ${info.name}`);
  let d = await doc();
  const slots = editableSlots(d);
  ok("read preset document", slots.length > 2, `${slots.length} blocks incl. input/output, ${d.snapshots.length} snapshots`);

  // Every visible parameter of every block, input and output included.
  for (const sl of slots) {
    const desc = describe(sl);
    const params = desc.params.filter((p) => !p.hidden && p.id !== "select" && p.index < sl.values.length);
    const before = sl.values.slice(), want = new Map();
    for (const p of params) {
      const v = testValue(p, before[p.index]);
      want.set(p.index, v);
      await s.setParam(sl.number, p.index, v, typeof v === "number" && p.vt !== 0 && typeof before[p.index] !== "boolean" && !Number.isInteger(before[p.index]) || p.vt === 1);
    }
    let back = (await doc()).slots.find((x) => x.number === sl.number);
    const bad = params.filter((p) => !near(back.values[p.index], want.get(p.index)));
    ok(`set every parameter of ${desc.name} (block ${sl.number})`, !bad.length, bad.length ? `wrong: ${bad.map((p) => `${p.name} got ${back.values[p.index]} want ${want.get(p.index)}`).join("; ")}` : `${params.length} parameters`);
    for (const p of params) await s.setParam(sl.number, p.index, before[p.index], p.vt === 1 && typeof before[p.index] === "number");
    back = (await doc()).slots.find((x) => x.number === sl.number);
    const unrestored = params.filter((p) => !near(back.values[p.index], before[p.index]));
    ok(`restore ${desc.name}`, !unrestored.length, unrestored.map((p) => p.name).join(", "));
  }

  // Input From / Output To.
  for (const kind of [KIND.input, KIND.output]) {
    d = await doc();
    const sl = d.slots.find((x) => x.kind === kind && x.dsp === 0);
    const desc = describe(sl), p = desc.params.find((q) => q.id === "select");
    if (!p) { ok(`${desc.name} routing parameter`, false, "not in catalog"); continue; }
    const before = sl.ioSelect, v = before === 1 ? 2 : 1;
    let err = "";
    try { await s.setRouting(sl.number, v, kind === KIND.output); } catch (e) { err = e.message; }
    const after = (await doc()).slots.find((x) => x.number === sl.number).ioSelect;
    ok(`${desc.name}: ${p.name}`, after === v, err || `${before} -> ${after}`);
    await s.setRouting(sl.number, before, kind === KIND.output).catch(() => {});
  }

  // Bypass of every effect block.
  d = await doc();
  for (const sl of d.slots.filter((x) => x.kind === KIND.block && x.model !== null)) {
    await s.setEnabled(sl.number, !sl.enabled);
    const back = (await doc()).slots.find((x) => x.number === sl.number);
    ok(`bypass ${describe(sl).name}`, back.enabled === !sl.enabled);
    await s.setEnabled(sl.number, sl.enabled);
  }

  // Snapshots: select each.
  d = await doc();
  const startSnap = d.activeSnapshot;
  for (let i = 0; i < d.snapshots.length; i++) {
    await s.selectSnapshot(i);
    ok(`select snapshot ${i + 1}`, (await doc()).activeSnapshot === i);
  }
  await s.selectSnapshot(startSnap);

  // Per-snapshot bypass: on in snapshot 1, off in snapshot 2, the snapshot entries agree.
  d = await doc();
  const blk = d.slots.find((x) => x.kind === KIND.block && x.model !== null);
  await s.selectSnapshot(0); await s.setEnabled(blk.number, true);
  await s.selectSnapshot(1); await s.setEnabled(blk.number, false);
  d = await doc();
  // The active snapshot's state is live in the slots; the others are in their snapshot entries.
  const live = d.slots.find((x) => x.number === blk.number).enabled;
  ok("bypass differs per snapshot", d.activeSnapshot === 1 && d.snapshots[0].enabled[blk.number] === true && live === false,
    `snapshot 1 ${d.snapshots[0].enabled[blk.number]}, snapshot 2 (active) ${live}`);

  // Put a parameter under snapshot control, give two snapshots different values, take it off again.
  const target = slots.find((x) => x.kind === KIND.block && describe(x).params.some((p) => p.vt === 1 && !p.hidden));
  const tp = describe(target).params.find((p) => p.vt === 1 && !p.hidden);
  const key = `${target.number}:${tp.index}`;
  await s.setSnapshotControlled(target.number, tp.index, true);
  d = await doc();
  ok(`assign ${describe(target).name} ${tp.name} to snapshots`, d.controlled.has(key), `place ${d.controlled.get(key)}`);
  if (d.controlled.has(key)) {
    const lo = tp.min + (tp.max - tp.min) * 0.2, hi = tp.min + (tp.max - tp.min) * 0.8;
    await s.selectSnapshot(0); await s.setParam(target.number, tp.index, lo, true);
    await s.selectSnapshot(1); await s.setParam(target.number, tp.index, hi, true);
    d = await doc();
    const place = d.controlled.get(key);
    const liveV = d.slots.find((x) => x.number === target.number).values[tp.index];
    ok("per-snapshot values differ", near(d.snapshots[0].values.get(place), lo) && near(liveV, hi),
      `snapshot 1 ${d.snapshots[0].values.get(place)}, snapshot 2 (active) ${liveV}`);
    await s.setSnapshotControlled(target.number, tp.index, false);
    ok("take it off snapshot control", !(await doc()).controlled.has(key));
  }

  // Rename a snapshot by writing the edit buffer document back.
  const blob = await s.readCurrent();
  const oldName = parsePreset(blob).snapshots[2].name;
  const renamed = renameSnapshotBlob(blob, 2, "HXTEST");
  try {
    await s.writeCurrent(renamed, (b) => parsePreset(b).snapshots[2].name === "HXTEST");
    ok("rename snapshot 3", true, `${oldName} -> HXTEST`);
  } catch (e) { ok("rename snapshot 3", false, e.message); }

  // ---- flash: USER 5 empty slots only ----
  if (FLASH) {
    const USER5 = 6, names = await s.presets(USER5), empties = [];
    for (let i = 127; i >= 0 && empties.length < 2; i--) if ((await s.readStored(USER5, i)) === null) empties.push(i);
    ok("find two empty slots in USER 5", empties.length === 2, empties.map(slotLabel).join(", "));
    if (empties.length === 2) {
      const [a, b] = empties, src = await s.readStored(0, 0);
      await s.writeStored(USER5, a, "HXTEST COPY", src);
      ok("paste a preset into an empty slot", (await s.presets(USER5))[a] === "HXTEST COPY" && (await s.readStored(USER5, a)) !== null);
      await s.renamePreset(USER5, a, "HXTEST REN");
      await new Promise((r) => setTimeout(r, 1500)); // a rename is a flash write: never read straight after
      ok("rename a preset", (await s.presets(USER5))[a] === "HXTEST REN");
      const moved = await s.readStored(USER5, a);
      await s.writeStored(USER5, b, "HXTEST REN", moved); await s.emptySlot(USER5, a);
      const n2 = await s.presets(USER5);
      ok("cut and paste (move) a preset", n2[b] === "HXTEST REN" && (await s.readStored(USER5, a)) === null);
      await s.emptySlot(USER5, b);
      ok("delete a preset", (await s.readStored(USER5, b)) === null);
      await s.selectPreset(0, 0);
      await s.save(USER5, a, "HXTEST SAVE");
      ok("save the edit buffer into a slot", (await s.presets(USER5))[a] === "HXTEST SAVE");
      await s.emptySlot(USER5, a);
      ok("empty the test slot again", (await s.readStored(USER5, a)) === null, `${slotLabel(a)} was ${names[a]}`);
    }
  }
} catch (e) {
  ok("test run", false, e.stack);
} finally {
  try { await s.selectPreset(original.setlist, original.slot); console.log(`reloaded ${slotLabel(original.slot)} ${original.name}`); } catch (e) { console.log("could not reload the original preset:", e.message); }
  await s.close();
  const failed = results.filter((r) => !r.pass);
  console.log(`\n${results.length - failed.length}/${results.length} passed`);
  process.exitCode = failed.length ? 1 : 0;
}
