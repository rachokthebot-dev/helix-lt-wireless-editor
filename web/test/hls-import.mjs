// Imports an .hls into USER 4 the way the editor does, checks names and both rebuilt presets, then empties them.
import fs from "node:fs";
import { HelixSession, slotLabel } from "../src/proto.js";
import { parsePreset, renameSnapshotBlob } from "../src/preset.js";
import { useCatalog } from "../src/catalog.js";
import { fromHls, planHlx, applyHlx, presetData } from "../src/hlx.js";
import { TCPPipe } from "./tcppipe.mjs";
useCatalog(JSON.parse(fs.readFileSync(new URL("../src/catalog.json", import.meta.url))));
const inner = await fromHls(JSON.parse(fs.readFileSync(process.argv[2], "utf8")));
const isBlank = (p) => !["dsp0", "dsp1"].some((d) => Object.keys(p.tone?.[d] ?? {}).some((k) => k.startsWith("block")));
const s = await HelixSession.open(await TCPPipe.connect());
const orig = await s.presetInfo(), SL = 5, t0 = Date.now(), touched = [];
try {
  const names0 = await s.presets(SL);
  for (let i = 0; i < 128; i++) {
    const p = inner.presets[i], name = String(p.meta?.name ?? "New Preset").slice(0, 16);
    if (isBlank(p) && name === "New Preset") continue; // already unused here
    process.stdout.write(`${slotLabel(i)} ${name}: rebuilding… `);
    const warn = await applyHlx(s, SL, i, planHlx(p), { renameSnapshots: async (n) => { let b = await s.readCurrent(); n.forEach((x, k) => { b = renameSnapshotBlob(b, k, x); }); await s.writeCurrent(b, (x) => parsePreset(x).snapshots.every((sn, k) => sn.name === n[k])); } });
    touched.push(i); console.log(`done, ${warn.length} warnings`, warn.join(" | "));
  }
  console.log(`setlist import took ${((Date.now() - t0) / 1000).toFixed(0)} s; untouched slots were already unused: ${names0.filter((n) => n === "New Preset").length}`);
  const names = await s.presets(SL);
  for (const i of touched) {
    const back = parsePreset(await s.readStored(SL, i)), src = inner.presets[i];
    const want = ["dsp0", "dsp1"].reduce((a, d) => a + Object.keys(src.tone[d]).filter((k) => k.startsWith("block")).length, 0);
    const got = back.slots.filter((x) => x.model !== null && ![0, 1, 2, 3].includes(x.kind)).length;
    console.log(`${slotLabel(i)}: name ${names[i]} (want ${src.meta.name}); blocks ${got}/${want}; snapshots ${back.snapshots.map((x) => x.name).join("|")}`);
  }
} catch (e) { console.log("\nERR", e.message); }
finally {
  for (const i of touched) await s.emptySlot(SL, i).catch(() => {});
  console.log("emptied", touched.map(slotLabel).join(", "));
  await s.selectPreset(orig.setlist, orig.slot).catch(() => {}); await s.close();
}
