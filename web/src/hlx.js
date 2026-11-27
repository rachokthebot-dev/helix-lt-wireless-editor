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
  const a = { "@model": b, "@type": type, "@stereo": sym.endsWith("Stereo"), "@no_snapshot_bypass": known["@no_snapshot_bypass"] ?? false };
  if ("@trails" in known) a["@trails"] = known["@trails"];
  if ("@bypassvolume" in known) a["@bypassvolume"] = known["@bypassvolume"];
  if (/^HD2_Cab/.test(sym) && !("@bypassvolume" in a)) a["@bypassvolume"] = 1;
  return a;
}

const DEFAULT_IN = (dsp) => ({ "@model": dsp === 0 ? "HD2_AppDSPFlow1Input" : "HD2_AppDSPFlow2Input", "@input": dsp === 0 ? 1 : 0, decay: 0.5, noiseGate: false, threshold: -48 });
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
    if (inp) { d.inputA = { "@model": dsp === 0 ? "HD2_AppDSPFlow1Input" : "HD2_AppDSPFlow2Input", "@input": inp.ioSelect ?? 1, ...valuesJson(dsp === 0 ? 147 : 148, inp.values) }; where.set(inp.number, [dk, "inputA"]); }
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
