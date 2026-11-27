// Imports an .hlx into an empty USER 5 slot, exports it back, compares, and empties the slot again.
//   node test/hlx-import.mjs <file.hlx> [--keep]
import fs from "node:fs";
import { HelixSession, slotLabel } from "../src/proto.js";
import { parsePreset, renameSnapshotBlob } from "../src/preset.js";
import { useCatalog } from "../src/catalog.js";
import { planHlx, applyHlx, presetData } from "../src/hlx.js";
import { TCPPipe } from "./tcppipe.mjs";
useCatalog(JSON.parse(fs.readFileSync(new URL("../src/catalog.json", import.meta.url))));
const file = JSON.parse(fs.readFileSync(process.argv[2], "utf8"));
const plan = planHlx(file.data);
console.log(`plan: ${plan.name}, ${plan.blocks.length} blocks, ${plan.io.length} wiring, ${plan.ctl.length} controllers, ${plan.snaps.length} snapshots; skipped ${plan.skipped.length}`);
const s = await HelixSession.open(await TCPPipe.connect());
const orig = await s.presetInfo();
const USER5 = 6;
let target = -1;
try {
  // HX Edit fills a setlist with real blank presets, so an unused slot is one named New Preset.
  const names = await s.presets(USER5);
  for (let i = 127; i >= 0; i--) if (names[i] === "New Preset") { target = i; break; }
  if (target < 0) throw new Error("no unused slot in USER 5");
  console.log("target", slotLabel(target));
  const t0 = Date.now();
  const warn = await applyHlx(s, USER5, target, plan, {
    progress: (m) => process.stdout.write(`\r${m.padEnd(60)}`),
    renameSnapshots: async (names) => {
      let b = await s.readCurrent();
      names.forEach((n, k) => { b = renameSnapshotBlob(b, k, n); });
      await s.writeCurrent(b, (x) => parsePreset(x).snapshots.every((sn, k) => sn.name === names[k]));
    },
  });
  console.log(`\nimported in ${((Date.now() - t0) / 1000).toFixed(1)} s; warnings: ${warn.length}`); for (const w of warn) console.log("  -", w);
  // Compare: export the stored result and check models, values, snapshot names and block states.
  const back = presetData(await s.readStored(USER5, target), plan.name).data.tone, src = file.data.tone;
  let diffs = [];
  for (const dsp of ["dsp0", "dsp1"]) for (const [k, n] of Object.entries(src[dsp] ?? {})) {
    if (!/^block/.test(k)) continue;
    const pos = n["@position"], path = n["@path"] ?? 0;
    const got = Object.values(back[dsp]).find((x) => x["@position"] === pos && (x["@path"] ?? 0) === path && x["@model"] && !String(x["@model"]).includes("AppDSP"));
    if (!got) { diffs.push(`${dsp}/${k} ${n["@model"]}: missing`); continue; }
    if (got["@model"] !== n["@model"]) diffs.push(`${dsp}/${k}: model ${got["@model"]} != ${n["@model"]}`);
    for (const [p, v] of Object.entries(n)) if (!p.startsWith("@") && typeof v !== "object" && p in got && (typeof v === "number" ? Math.abs(got[p] - v) > 1e-3 * Math.max(1, Math.abs(v)) : got[p] !== v)) diffs.push(`${dsp}/${k} ${p}: ${got[p]} != ${v}`);
  }
  for (let k = 0; k < 8; k++) if (src[`snapshot${k}`] && back[`snapshot${k}`]["@name"] !== String(src[`snapshot${k}`]["@name"]).slice(0, 15)) diffs.push(`snapshot ${k + 1} name ${back[`snapshot${k}`]["@name"]}`);
  for (let k = 0; k < 8; k++) {
    const a = src[`snapshot${k}`], b2 = back[`snapshot${k}`];
    if (!a) continue;
    for (const dsp of ["dsp0", "dsp1"]) for (const [key, on] of Object.entries(a.blocks?.[dsp] ?? {})) {
      if (key === "split") continue;
      const n = src[dsp][key], got = Object.entries(back[dsp]).find(([, x]) => x["@position"] === n?.["@position"] && (x["@path"] ?? 0) === (n?.["@path"] ?? 0) && !String(x["@model"]).includes("AppDSP"));
      if (got && b2.blocks[dsp][got[0]] !== on) diffs.push(`snapshot ${k + 1} ${dsp}/${key} on=${b2.blocks[dsp][got[0]]} want ${on}`);
    }
    for (const dsp of ["dsp0", "dsp1"]) for (const [key, params] of Object.entries(a.controllers?.[dsp] ?? {})) for (const [p, v] of Object.entries(params)) {
      const n = src[dsp][key], got = n && Object.entries(back[dsp]).find(([, x]) => x["@model"] === n["@model"] && x["@position"] === n["@position"] && (x["@path"] ?? 0) === (n["@path"] ?? 0));
      const gk = got ? got[0] : key, gv = b2.controllers?.[dsp]?.[gk]?.[p]?.["@value"];
      if (gv === undefined || Math.abs(gv - v["@value"]) > 1e-3 * Math.max(1, Math.abs(v["@value"]))) diffs.push(`snapshot ${k + 1} ${dsp}/${key} ${p} = ${gv} want ${v["@value"]}`);
    }
  }
  console.log(`compare: ${diffs.length} differences`); diffs.slice(0, 25).forEach((d) => console.log("  *", d));
} catch (e) { console.log("\nERR", e.message); }
finally {
  if (target >= 0 && !process.argv.includes("--keep")) await s.emptySlot(USER5, target).catch(() => {});
  await s.selectPreset(orig.setlist, orig.slot).catch((e) => console.log("restore failed", e.message));
  await s.close();
}
