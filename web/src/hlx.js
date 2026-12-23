// HX Edit's file formats: .hlx (one preset, JSON) and .hls (a setlist:
// base64 of zlib of JSON). Conventions from TonePush's PROTOCOL.md and
// hx-catalog/src/write.rs (MIT), checked against real HX Edit exports:
//   - blocks are block0, block1, ... densely in chain order; an amp names its
//     cab ("@cab": "cab0") and the cab is its own node with no position
//   - @model is the shared name (HD2_DistScream808) with @stereo for the
//     stereo variant; @path is the branch and @position the place on its row
//   - values are native units keyed by the parameter's symbolic id
import { parsePreset, KIND } from "./preset.js";
import { at, text } from "./mp.js";
import { rawCatalog } from "./catalog.js";

export const LT_DEVICE = 2162692; // Helix LT, as HX Edit writes it in "device"

const C = () => rawCatalog();
const base = (sym) => sym.replace(/(Mono|Stereo)$/, "");
const tidy = (v) => (typeof v === "number" && !Number.isInteger(v) ? +Math.fround(v).toPrecision(7) : v);
const symOf = (model) => C().syms[model];
const paramIds = (model) => (C().models[model]?.[2] ?? []).map((p) => p[0]);

/** The one value some models keep past their named parameters (PROTOCOL.md "the second count"). */
function extraKey(sym) {
  if (/^HD2_Cab/.test(sym)) return "@mic";
  if (/(Delay|Reverb|DL4|Verb)/.test(sym)) return "@trails";
  return null;
}
function valuesJson(model, values) {
  const ids = paramIds(model), sym = symOf(model) ?? "", out = {};
  values.forEach((v, i) => {
    if (ids[i]) out[ids[i]] = tidy(v);
    else if (i === ids.length && extraKey(sym)) out[extraKey(sym)] = tidy(v);
  });
  return out;
}
function blockAttrs(model, role) {
  const sym = symOf(model), b = base(sym);
  const known = C().hlx?.[b] ?? {};
  let type = known["@type"];
  if (role === "amp+cab") type = 3;
  else if (role === "cab") type = 2;
  else if (type === undefined) type = /^HD2_(Amp|Preamp)/.test(sym) ? 1 : /^HD2_Cab/.test(sym) ? 2 : /(Delay|Reverb|DL4)/.test(sym) ? 7 : 0;
  const a = { "@model": b, "@type": type, "@no_snapshot_bypass": known["@no_snapshot_bypass"] ?? false };
  if (sym.endsWith("Stereo")) a["@stereo"] = true;
  if ("@trails" in known) a["@trails"] = known["@trails"];
  if ("@bypassvolume" in known) a["@bypassvolume"] = known["@bypassvolume"];
  if (/^HD2_Cab/.test(sym) && !("@bypassvolume" in a)) a["@bypassvolume"] = 1;
  return a;
}

const DEFAULT_IN = (dsp) => ({ "@model": "HD2_AppDSPFlow1Input", "@input": dsp === 0 ? 1 : 0, decay: 0.5, noiseGate: false, threshold: -48 });
const DEFAULT_IN_B = () => ({ "@model": "HD2_AppDSPFlow2Input", "@input": 0, decay: 0.5, noiseGate: false, threshold: -48 });
const DEFAULT_OUT = (o = 1) => ({ "@model": "HD2_AppDSPFlowOutput", "@output": o, gain: 0, pan: 0.5 });
const DEFAULT_SPLIT = () => ({ "@model": "HD2_AppDSPFlowSplitY", "@enabled": true, "@no_snapshot_bypass": false, "@position": 0, BalanceA: 0.5, BalanceB: 0.5, bypass: false });
const DEFAULT_JOIN = () => ({ "@model": "HD2_AppDSPFlowJoin", "@enabled": true, "@no_snapshot_bypass": false, "@position": 8, "A Level": 0, "A Pan": 0.5, "B Level": 0, "B Pan": 0.5, "B Polarity": false, Level: 0 });

/** A device preset document as the `data` object of an .hlx. Also returns what could not be carried. */
export function presetData(blob, name) {
  const p = parsePreset(blob), cat = C(), skipped = [];
  const tone = {}, where = new Map(); // slot number -> [dspKey, nodeKey]
  const fw = at(p.tone, 7, 35) ?? 58720256;
  let pathB = [false, false];
  for (const dsp of [0, 1]) {
    const sl = p.slots.filter((x) => x.dsp === dsp);
    const byIdx = (i) => sl.find((x) => x.index === i);
    const d = {}, dk = `dsp${dsp}`;
    let nb = 0, nc = 0;
    pathB[dsp] = sl.some((x) => x.index >= 11 && x.index <= 18 && x.model !== null && x.kind !== KIND.split && x.kind !== KIND.join);
    for (const s of sl) {
      if (s.model === null || [KIND.input, KIND.output, KIND.split, KIND.join].includes(s.kind)) continue;
      const sym = symOf(s.model);
      if (!sym) { skipped.push(`model ${s.model} at slot ${s.number}: not in the catalog`); continue; }
      const cabOnly = s.pairedModel !== null && s.pairedModel === s.model;
      const paired = s.pairedModel !== null && !cabOnly;
      const node = {
        ...blockAttrs(s.model, paired ? "amp+cab" : cabOnly || /^HD2_Cab/.test(sym) ? "cab" : "block"),
        "@enabled": s.enabled, "@path": s.index >= 11 ? 1 : 0, "@position": s.index >= 11 ? s.index - 11 : s.index - 1,
        ...valuesJson(s.model, cabOnly && s.cabValues.length ? s.cabValues : s.values),
      };
      const key = `block${nb++}`;
      if (paired) {
        const ck = `cab${nc++}`;
        node["@cab"] = ck;
        const cabSym = symOf(s.pairedModel);
        d[ck] = { "@model": base(cabSym), "@enabled": s.enabled, "@no_snapshot_bypass": false, "@stereo": cabSym.endsWith("Stereo"), ...valuesJson(s.pairedModel, s.cabValues) };
      }
      d[key] = node;
      where.set(s.number, [dk, key]);
    }
    const inp = byIdx(0), out = byIdx(9), split = byIdx(10), join = byIdx(19);
    // HX Edit names every path's first input Flow1Input and the B-branch input Flow2Input.
    if (inp) { d.inputA = { "@model": "HD2_AppDSPFlow1Input", "@input": inp.ioSelect ?? 1, ...valuesJson(dsp === 0 ? 147 : 148, inp.values) }; where.set(inp.number, [dk, "inputA"]); }
    else d.inputA = DEFAULT_IN(dsp);
    if (out) { d.outputA = { "@model": "HD2_AppDSPFlowOutput", "@output": out.ioSelect ?? 1, ...valuesJson(181, out.values) }; where.set(out.number, [dk, "outputA"]); }
    else d.outputA = DEFAULT_OUT();
    d.inputB = DEFAULT_IN_B(); d.outputB = DEFAULT_OUT(0);
    if (split?.model != null) {
      d.split = { "@model": base(symOf(split.model)), "@enabled": split.enabled, "@no_snapshot_bypass": false, "@position": split.attach > 0 ? split.attach - 1 : 0, ...valuesJson(split.model, split.values) };
      where.set(split.number, [dk, "split"]);
    } else d.split = DEFAULT_SPLIT();
    if (join?.model != null) {
      d.join = { "@model": base(symOf(join.model)), "@enabled": join.enabled, "@no_snapshot_bypass": false, "@position": join.attach > 0 ? join.attach - 1 : 8, ...valuesJson(join.model, join.values) };
      where.set(join.number, [dk, "join"]);
    } else d.join = DEFAULT_JOIN();
    tone[dk] = d;
  }

  const slotOf = (n) => p.slots.find((x) => x.number === n);
  const paramName = (n, i) => {
    const s = slotOf(n);
    const model = s?.model ?? (s?.kind === KIND.input ? (s.dsp === 0 ? 147 : 148) : s?.kind === KIND.output ? 181 : null);
    return model === null ? null : paramIds(model)[i] ?? null;
  };
  // Controllers: every parameter assignment, by source ordinal (19 = Snapshots).
  const controller = { dsp0: {}, dsp1: {} };
  const sources = at(p.tone, 4);
  if (Array.isArray(sources)) sources.forEach((entries, src) => {
    for (const e of entries ?? []) {
      const a = at(e, 1);
      if (at(a, 1) !== 4 && src !== 18) { if (at(a, 1) === 0) skipped.push(`a bypass controller on slot ${at(a, 5)} (source ${src})`); continue; }
      const n = at(a, 5), i = at(a, 6, 29), w = where.get(n), pn = paramName(n, i);
      if (!w || !pn || at(a, 6, 41) === true) continue;
      (controller[w[0]][w[1]] ??= {})[pn] = { "@min": tidy(at(a, 2) ?? 0), "@max": tidy(at(a, 3) ?? 1), "@controller": src, "@snapshot_disable": false };
    }
  });
  tone.controller = controller;

  // Snapshots: block states and the values of snapshot-controlled parameters.
  p.snapshots.forEach((sn, k) => {
    const live = k === p.activeSnapshot;
    const blocks = { dsp0: {}, dsp1: {} }, controllers = { dsp0: {}, dsp1: {} };
    for (const [n, [dk, key]] of where) {
      const s = slotOf(n);
      if (s.kind === KIND.input || s.kind === KIND.output || s.kind === KIND.join) continue;
      if (s.kind === KIND.split && !pathB[s.dsp]) continue;
      blocks[dk][key] = live ? s.enabled : !!sn.enabled[n];
    }
    for (const [ck, place] of p.controlled) {
      const [n, i] = ck.split(":").map(Number), w = where.get(n), pn = paramName(n, i);
      if (!w || !pn) continue;
      const v = live ? slotOf(n).values[i] : sn.values.get(place);
      if (v === undefined || v === null) continue;
      (controllers[w[0]][w[1]] ??= {})[pn] = { "@fs_enabled": false, "@value": tidy(v) };
    }
    tone[`snapshot${k}`] = {
      "@name": sn.name || `SNAPSHOT ${k + 1}`, "@valid": true, "@tempo": tidy(sn.tempo ?? 120), "@ledcolor": sn.color ?? 0,
      "@pedalstate": 2, "@custom_name": sn.named ?? true, blocks, controllers,
    };
  });

  const boiler = cat.boiler ?? {};
  for (const k of ["variax", "dt0", "dt1", "dtdual", "powercab0", "powercab1", "powercabdual"]) if (boiler[k]) tone[k] = structuredClone(boiler[k]);
  tone.global = {
    ...(boiler.global ?? { "@model": "@global_params" }),
    "@tempo": tidy(at(p.tone, 5, 16) ?? 120), "@current_snapshot": p.activeSnapshot,
    "@topology0": pathB[0] ? "SABJ" : "A", "@topology1": pathB[1] ? "SABJ" : "A",
    "@cursor_dsp": 0, "@cursor_group": "block0", "@cursor_position": 0,
  };
  return {
    data: { meta: { name, application: "Helix Bridge", build_sha: "", modifieddate: Math.floor(Date.now() / 1000), appversion: fw }, device: LT_DEVICE, device_version: fw, tone },
    skipped,
  };
}

/** A whole .hlx file. */
export function toHlx(blob, name) {
  const { data, skipped } = presetData(blob, name);
  return { file: { data, meta: { original: 0, pbn: 0, premium: 0 }, schema: "L6Preset", version: 6 }, skipped };
}

/** An empty preset as HX Edit writes an unused slot. */
export function emptyPresetData(fw = 58720256) {
  const cat = C(), tone = {};
  for (const dsp of [0, 1]) tone[`dsp${dsp}`] = { inputA: DEFAULT_IN(dsp), inputB: DEFAULT_IN_B(), outputA: DEFAULT_OUT(), outputB: DEFAULT_OUT(0), split: DEFAULT_SPLIT(), join: DEFAULT_JOIN() };
  tone.controller = { dsp0: {}, dsp1: {} };
  for (let k = 0; k < 8; k++) tone[`snapshot${k}`] = { "@name": `SNAPSHOT ${k + 1}`, "@valid": true, "@tempo": 120, "@ledcolor": 0, "@pedalstate": 2, "@custom_name": false, blocks: { dsp0: {}, dsp1: {} }, controllers: { dsp0: {}, dsp1: {} } };
  for (const k of ["variax", "dt0", "dt1", "dtdual", "powercab0", "powercab1", "powercabdual"]) if (cat.boiler?.[k]) tone[k] = structuredClone(cat.boiler[k]);
  tone.global = { ...(cat.boiler?.global ?? { "@model": "@global_params" }), "@tempo": 120, "@current_snapshot": 0, "@topology0": "A", "@topology1": "A" };
  return { meta: { name: "New Preset", application: "Helix Bridge", build_sha: "", appversion: fw }, device: LT_DEVICE, device_version: fw, tone };
}

/* ---- .hls: base64(zlib(JSON)) with a crc32 of the JSON ---- */
const CRC = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
export function crc32(bytes) { let c = 0xffffffff; for (const b of bytes) c = CRC[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; }
async function pipeThrough(bytes, stream) { return new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(stream)).arrayBuffer()); }
const b64 = (u8) => { let s = ""; for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode(...u8.subarray(i, i + 0x8000)); return btoa(s); };

/** presets: 128 `data` objects (presetData(...).data or emptyPresetData()). */
export async function toHls(name, presets, fw = 58720256) {
  const json = new TextEncoder().encode(JSON.stringify({ meta: { name }, presets }));
  const z = await pipeThrough(json, new CompressionStream("deflate")); // "deflate" is zlib-wrapped
  return {
    version: 2,
    meta: { name, device: LT_DEVICE, device_version: fw, application: "Helix Bridge", build_sha: "", modifieddate: Math.floor(Date.now() / 1000), appversion: fw },
    encoding: "Base64", encoded_data: b64(z),
    compression: { type: "zlib", crc32: crc32(json), decompressed_size: json.length },
    schema: "L6Setlist",
  };
}
export async function fromHls(file) {
  if (file.schema !== "L6Setlist" || file.encoding !== "Base64") throw new Error("not an HX Edit setlist (.hls)");
  const z = Uint8Array.from(atob(file.encoded_data), (c) => c.charCodeAt(0));
  const json = await pipeThrough(z, new DecompressionStream("deflate"));
  return JSON.parse(new TextDecoder().decode(json));
}

/* ---- import: rebuild an .hlx on the Helix, change by change ----
 * A document built from an .hlx is written and then read back empty by the
 * Helix (TonePush, on hardware), so an import empties the target slot, loads
 * it and replays the preset as ordinary edits - models, values, routing,
 * controllers, then each snapshot - and saves it. */

function resolveModel(node) {
  const syms = C().syms, b = node["@model"];
  if (!b) return -1;
  const stereo = node["@stereo"] === true;
  for (const cand of [b, b + (stereo ? "Stereo" : "Mono"), b + (stereo ? "Mono" : "Stereo")]) {
    const i = syms.indexOf(cand);
    if (i >= 0 && C().models[i]) return i;
  }
  return -1;
}
function paramIndex(model, key) { return paramIds(model).indexOf(key); }

/** What an .hlx `data` object would do on the device, slot by slot. */
export function planHlx(data) {
  const tone = data.tone ?? {}, skipped = [], blocks = [], io = [], ctl = [], snaps = [];
  const node2slot = new Map(); // "dsp0/block3" -> device slot number
  for (const dsp of [0, 1]) {
    const d = tone[`dsp${dsp}`];
    if (!d) continue;
    for (const [key, node] of Object.entries(d)) {
      if (!/^block\d+$/.test(key) || !node?.["@model"]) continue;
      const pos = node["@position"] ?? +key.slice(5), path = node["@path"] ?? 0;
      const index = path === 1 ? 11 + pos : 1 + pos;
      if (index < 1 || index > 18 || index === 9 || index === 10) { skipped.push(`dsp${dsp}/${key}: position ${pos} on path ${path} does not fit`); continue; }
      const model = resolveModel(node);
      if (model < 0) { skipped.push(`dsp${dsp}/${key}: unknown model ${node["@model"]}`); continue; }
      let cab = null;
      if (node["@cab"] && d[node["@cab"]]) { cab = resolveModel(d[node["@cab"]]); if (cab < 0) skipped.push(`dsp${dsp}/${key}: unknown cab ${d[node["@cab"]]["@model"]}`); }
      const standaloneCab = /^HD2_Cab/.test(symOf(model));
      blocks.push({ slot: dsp * 20 + index, model, cab: cab >= 0 ? cab : standaloneCab ? model : null, node, cabNode: node["@cab"] ? d[node["@cab"]] : null, enabled: node["@enabled"] !== false });
      node2slot.set(`dsp${dsp}/${key}`, dsp * 20 + index);
    }
    // Wiring: input, output, split and join keep their device positions.
    if (d.inputA) { io.push({ slot: dsp * 20, model: dsp === 0 ? 147 : 148, node: d.inputA, routing: d.inputA["@input"] }); node2slot.set(`dsp${dsp}/inputA`, dsp * 20); }
    if (d.outputA) { io.push({ slot: dsp * 20 + 9, model: 181, node: d.outputA }); node2slot.set(`dsp${dsp}/outputA`, dsp * 20 + 9); }
    const pathB = blocks.some((b) => Math.floor(b.slot / 20) === dsp && b.slot % 20 >= 11);
    if (pathB && d.split) { const mdl = resolveModel(d.split); if (mdl >= 0) { io.push({ slot: dsp * 20 + 10, model: mdl, node: d.split, junction: true }); node2slot.set(`dsp${dsp}/split`, dsp * 20 + 10); } }
    if (pathB && d.join) { const mdl = resolveModel(d.join); if (mdl >= 0) { io.push({ slot: dsp * 20 + 19, model: mdl, node: d.join, junction: true }); node2slot.set(`dsp${dsp}/join`, dsp * 20 + 19); } }
    if (pathB && (d.split?.["@position"] ?? 0) !== 0) skipped.push(`dsp${dsp}: where path B splits off (position ${d.split["@position"]}) is left at the start`);
  }
  const modelAt = (slot) => blocks.find((b) => b.slot === slot)?.model ?? io.find((x) => x.slot === slot)?.model;
  for (const [dk, perBlock] of Object.entries(tone.controller ?? {})) {
    for (const [key, params] of Object.entries(perBlock ?? {})) {
      const slot = node2slot.get(`${dk}/${key}`);
      if (slot === undefined) continue;
      for (const [pname, c] of Object.entries(params ?? {})) {
        const i = paramIndex(modelAt(slot), pname);
        if (i < 0) { skipped.push(`${dk}/${key}: controller on unknown parameter ${pname}`); continue; }
        ctl.push({ slot, index: i, source: c["@controller"], min: c["@min"], max: c["@max"] });
      }
    }
  }
  for (let k = 0; k < 8; k++) {
    const sn = tone[`snapshot${k}`];
    if (!sn) continue;
    const enabled = [], values = [];
    for (const [dk, states] of Object.entries(sn.blocks ?? {})) for (const [key, on] of Object.entries(states ?? {})) {
      const slot = node2slot.get(`${dk}/${key}`); if (slot !== undefined) enabled.push({ slot, on: !!on });
    }
    for (const [dk, perBlock] of Object.entries(sn.controllers ?? {})) for (const [key, params] of Object.entries(perBlock ?? {})) {
      const slot = node2slot.get(`${dk}/${key}`); if (slot === undefined) continue;
      for (const [pname, v] of Object.entries(params ?? {})) { const i = paramIndex(modelAt(slot), pname); if (i >= 0) values.push({ slot, index: i, value: v["@value"] }); }
    }
    snaps.push({ index: k, name: String(sn["@name"] ?? `SNAPSHOT ${k + 1}`).slice(0, 15), enabled, values });
  }
  return { name: String(data.meta?.name ?? "Imported").slice(0, 16), blocks, io, ctl, snaps, current: tone.global?.["@current_snapshot"] ?? 0, skipped };
}

function typed(model, index, v) {
  const p = C().models[model]?.[2]?.[index];
  if (typeof v === "boolean") return { value: v, isFloat: false };
  const vt = p ? p[2] : typeof v === "number" && !Number.isInteger(v) ? 1 : 0;
  return { value: vt === 2 ? !!v : v, isFloat: vt === 1 };
}

/**
 * Rebuilds a planned .hlx in (setlist, slot) and saves it. `renameSnapshots`
 * writes the snapshot names (a document write). Returns what was not applied.
 */
export async function applyHlx(s, setlist, slot, plan, { progress = () => {}, renameSnapshots } = {}) {
  const warn = [...plan.skipped];
  const step = async (label, fn) => { try { await fn(); } catch (e) { warn.push(`${label}: ${e.message}`); } };
  progress("Clearing the slot");
  if (await s.readStored(setlist, slot)) await s.emptySlot(setlist, slot);
  await s.selectPreset(setlist, slot);
  const total = plan.blocks.length + plan.io.length + plan.snaps.length + 2;
  let done = 0;
  const tick = (what) => progress(`${what} (${Math.round((100 * ++done) / total)}%)`);
  const setValues = async (slotNo, model, node, label) => {
    for (const [k, v] of Object.entries(node)) {
      // @mic and @trails are the one value past the named parameters; the Helix refuses
      // a set-parameter on that index (error -3), so they keep the model's default.
      if (k.startsWith("@")) continue;
      const i = paramIndex(model, k);
      if (i < 0) continue;
      const t = typed(model, i, v);
      await step(`${label} ${k}`, () => s.setParam(slotNo, i, t.value, t.isFloat));
    }
  };
  for (const b of plan.blocks) {
    const label = `${C().models[b.model]?.[0] ?? b.model} (slot ${b.slot})`;
    await step(`${label} model`, () => s.setModel(b.slot, b.model, b.cab));
    await setValues(b.slot, b.model, b.node, label);
    if (b.cabNode && b.cab !== b.model && Object.keys(b.cabNode).some((k) => !k.startsWith("@"))) warn.push(`${label}: the paired cab's own settings stay at their defaults`);
    tick(`Placing ${label}`);
  }
  for (const x of plan.io) {
    const label = x.slot % 20 === 0 ? "Input" : x.slot % 20 === 9 ? "Output" : x.slot % 20 === 10 ? "Split" : "Merge";
    if (x.junction) await step(`${label} type`, () => s.setModel(x.slot, x.model));
    if (x.routing !== undefined) await step(`${label} Input From`, () => s.setRouting(x.slot, x.routing));
    if (x.node["@output"] !== undefined) await step(`${label} Output To`, () => s.setRouting(x.slot, x.node["@output"], true));
    await setValues(x.slot, x.model, x.node, label);
    tick(label);
  }
  for (const c of plan.ctl) {
    await step(`controller on slot ${c.slot}`, async () => {
      await s.assignController(c.slot, c.index, c.source);
      if (c.source !== 19 && typeof c.min === "number" && typeof c.max === "number") await s.setControllerRange(c.slot, c.index, c.min, c.max);
    });
  }
  tick("Controllers");
  for (const sn of plan.snaps) {
    await step(`snapshot ${sn.index + 1}`, async () => {
      await s.selectSnapshot(sn.index);
      for (const e of sn.enabled) if (plan.blocks.some((b) => b.slot === e.slot)) await step(`snapshot ${sn.index + 1} on/off`, () => s.setEnabled(e.slot, e.on));
      for (const v of sn.values) { const mdl = plan.blocks.find((b) => b.slot === v.slot)?.model ?? plan.io.find((x) => x.slot === v.slot)?.model; const t = typed(mdl, v.index, v.value); await step(`snapshot ${sn.index + 1} value`, () => s.setParam(v.slot, v.index, t.value, t.isFloat)); }
    });
    tick(`Snapshot ${sn.index + 1}`);
  }
  if (renameSnapshots) await step("snapshot names", () => renameSnapshots(plan.snaps.map((x) => x.name)));
  await step("current snapshot", () => s.selectSnapshot(plan.current));
  progress("Saving");
  await s.save(setlist, slot, plan.name);
  tick("Saved");
  return warn;
}
