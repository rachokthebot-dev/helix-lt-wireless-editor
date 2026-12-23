// Helix web editor: served by the ESP32 bridge, talks to the Helix over /ws.
import { HelixSession, WSPipe, slotLabel, Poisoned, HelixError, PRESETS } from "./proto.js";
import { parsePreset, renameSnapshotBlob, copySnapshotBlob, KIND } from "./preset.js";
import { toHlx, presetData, emptyPresetData, toHls, fromHls, planHlx, applyHlx } from "./hlx.js";
import { loadCatalog, describe, format, options, toNorm, fromNorm } from "./catalog.js";
import { initLevel } from "./level.js";

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const EMPTY = "New Preset";
const SHORT = { Distortion: "Dist", Dynamics: "Dyn", Modulation: "Mod", "Pitch/Synth": "Pitch", "Volume/Pan": "Vol", "Send/Return": "FX Loop" };

const S = {
  s: null, setlists: [], setlist: 0, names: [], info: null, blob: null, doc: null,
  sel: null, dirty: false, clip: null, hist: [], fut: [], busy: 0, lastSnap: 0,
};

/* ---------------- connection ---------------- */
const params = new URLSearchParams(location.search);
const bridgeHost = params.get("bridge") || location.host;

function overlay(title, text, { spin = true, retry = false } = {}) {
  $("overlay").hidden = false;
  $("ovTitle").textContent = title; $("ovText").textContent = text;
  $("ovSpin").hidden = !spin; $("ovActions").hidden = !retry;
}
// A fresh page, not just a new session: after a bridge update the old code would keep running.
$("ovRetry").onclick = () => location.reload();
/** Reloads the page when the bridge now serves a different build of it (web/build.sh stamps build.txt). */
let built = null;
async function checkBuild() {
  try {
    const r = await fetch("build.txt", { cache: "no-store" });
    if (!r.ok) return;
    const b = (await r.text()).trim();
    if (built && b !== built) location.reload();
    built = b;
  } catch {}
}
checkBuild();

async function connect() {
  overlay("Connecting to the Helix…", `Talking to the bridge at ${bridgeHost}.`);
  setConn(false, "Connecting…");
  try {
    await loadCatalog();
    const pipe = await WSPipe.connect(`ws://${bridgeHost}/ws`);
    S.s = await HelixSession.open(pipe);
    S.setlists = await S.s.setlists();
    await reloadAll();
    $("overlay").hidden = true;
    setConn(true);
    level?.reset();
    pollLoop();
  } catch (e) {
    S.s = null;
    overlay("Can't reach the Helix", e.message || String(e), { spin: false, retry: true });
    setConn(false, "Not connected");
  }
}
function setConn(on, text) {
  $("connDot").classList.toggle("off", !on);
  $("connText").textContent = text ?? `Helix LT · ${bridgeHost}`;
}

async function reloadAll() {
  S.info = await S.s.presetInfo();
  S.setlist = S.info.setlist;
  S.names = await S.s.presets(S.setlist);
  await reloadDoc();
  // Unplugging or reconnecting does not clear the Helix's edit buffer, so on
  // connect compare it with the stored preset to know whether Save has work.
  try { const stored = await S.s.readStored(S.info.setlist, S.info.slot); setDirty(!!stored && toneOf(parsePreset(stored)) !== toneOf(S.doc)); } catch {}
  renderRail(); renderHeader();
}
/** What a preset sounds like in every snapshot, independent of which snapshot happens to be active. */
function toneOf(d) {
  const r = (v) => (typeof v === "number" ? +v.toPrecision(5) : v);
  const blocks = d.slots.filter((x) => x.model !== null).map((x) => [x.number, x.model, x.pairedModel]);
  // An input routed from nowhere (DSP 2 fed by DSP 1) has no settings in the edit buffer but keeps them in the stored copy.
  const values = d.slots.map((x) => (x.kind === KIND.input && !x.ioSelect ? [] : x.values.map((v, i) => (d.controlled.has(`${x.number}:${i}`) ? null : r(v)))));
  const snaps = d.snapshots.map((sn, k) => {
    const live = k === d.activeSnapshot;
    const on = d.slots.filter((x) => x.kind === KIND.block && x.model !== null).map((x) => (live ? x.enabled : !!sn.enabled[x.number]));
    // in key order: the Helix reorders its list of controlled settings whenever a document is written
    const ctl = [...d.controlled].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([key, place]) => { const [b, i] = key.split(":").map(Number); return r(live ? d.slots.find((x) => x.number === b)?.values[i] : sn.values.get(place)); });
    return [sn.name, on, ctl];
  });
  return JSON.stringify([blocks, values, [...d.controlled.keys()].sort(), snaps, d.slots.filter((x) => x.ioSelect !== undefined).map((x) => x.ioSelect)]);
}
async function reloadDoc() {
  S.blob = await S.s.readCurrent();
  S.doc = parsePreset(S.blob);
  S.lastSnap = S.doc.activeSnapshot;
  // the DSP load comes with the preset info; refresh it with the document (model changes move it)
  try { const i = await S.s.presetInfo(); if (S.info && i.setlist === S.info.setlist && i.slot === S.info.slot) S.info.dsp = i.dsp; } catch {}
  if (!S.doc.slots.some((x) => x.number === S.sel && visible(x))) S.sel = (S.doc.slots.find((x) => x.kind === KIND.block && x.model !== null) || S.doc.slots[0]).number;
  renderSnaps(); renderFlow(); renderInspector();
}

/** Runs a device operation with a busy indicator; a lost session brings up the reconnect screen. */
async function op(label, fn) {
  if (!S.s) return;
  S.busy++;
  const t = setTimeout(() => { $("busy").hidden = false; $("busyText").textContent = label + "…"; }, 300);
  try { return await fn(); }
  catch (e) {
    if (e instanceof Poisoned || /closed|connection/i.test(e.message)) {
      overlay("Lost the connection to the Helix", e.message, { spin: false, retry: true });
      setConn(false, "Disconnected"); S.s = null;
    } else toast(`${label} failed: ${e.message}`);
    throw e;
  } finally {
    clearTimeout(t);
    if (--S.busy === 0) $("busy").hidden = true;
  }
}

/** Re-reads the edit buffer and redraws if the pedal changed it: a footswitch or toe switch toggling a block sends no notification. */
async function resync() {
  const doc = S.doc, b = await S.s.readCurrent();
  if (S.doc !== doc || S.busy || sending || outbox.size) return; // an edit of ours is under way; its own reload wins
  if (S.blob && b.length === S.blob.length && b.every((x, i) => x === S.blob[i])) return;
  S.blob = b; S.doc = parsePreset(b);
  if (!S.doc.slots.some((x) => x.number === S.sel && visible(x))) S.sel = (S.doc.slots.find((x) => x.kind === KIND.block && x.model !== null) || S.doc.slots[0]).number;
  renderSnaps(); renderFlow(); renderInspector();
}
async function pollLoop() {
  let tick = 0;
  while (S.s) {
    await sleep(1000);
    if (!S.s || S.busy || sending) continue;
    try {
      const events = await S.s.poll();
      if (!events.some((e) => [4, 42, 46].includes(e.event))) { if (++tick % 3 === 0 && !document.hidden) await resync(); continue; }
      // Something changed on the pedal itself: a preset or snapshot switch.
      const info = await S.s.presetInfo();
      if (info.setlist !== S.info.setlist || info.slot !== S.info.slot) {
        S.hist = []; S.fut = []; paintUndo(); setDirty(false);
        if (info.setlist !== S.setlist) { S.setlist = info.setlist; S.names = await S.s.presets(S.setlist); }
        S.info = info; await reloadDoc(); renderRail(); renderHeader();
      } else {
        await resync();
      }
    } catch (e) {
      if (e instanceof Poisoned || /closed|connection/i.test(e.message)) { overlay("Lost the connection to the Helix", e.message, { spin: false, retry: true }); setConn(false, "Disconnected"); S.s = null; }
    }
  }
}
addEventListener("pagehide", () => { S.s?.close(); });

/* ---------------- helpers over the document ---------------- */
const active = () => S.doc.activeSnapshot;
const slotBy = (n) => S.doc.slots.find((x) => x.number === n);
const visible = (x) => !isEmpty(x) || x.kind === KIND.input || x.kind === KIND.output || ((x.kind === KIND.split || x.kind === KIND.join) && pathBUsed(x.dsp));
function pathBUsed(dsp) { return S.doc.slots.some((x) => x.dsp === dsp && x.index >= 11 && x.index <= 18 && !isEmpty(x)); }
/** Block on/off in snapshot k: the active one is live in the slot, the rest are in their snapshot entries. */
function onIn(slot, k) { return k === active() ? slot.enabled : (S.doc.snapshots[k]?.enabled[slot.number] ?? slot.enabled); }
const ctlKey = (slot, p) => `${slot.number}:${p.index}`;
function valueIn(slot, p, k) {
  const place = S.doc.controlled.get(ctlKey(slot, p));
  if (k === active() || place === undefined) return p.id === "select" ? slot.ioSelect : slot.values[p.index];
  return S.doc.snapshots[k]?.values.get(place);
}
const liveValue = (slot, p) => (p.id === "select" ? slot.ioSelect : slot.values[p.index]);
const isFloatParam = (p, v) => typeof v !== "boolean" && p.vt === 1;

/* ---------------- dirty, undo ---------------- */
function setDirty(d) { S.dirty = d; $("dirty").hidden = !d; $("save").disabled = !d; }
function remember(label, undo, redo) { S.hist.push({ label, undo, redo }); if (S.hist.length > 100) S.hist.shift(); S.fut = []; paintUndo(); }
function paintUndo() {
  $("undoBtn").disabled = !S.hist.length; $("redoBtn").disabled = !S.fut.length;
  $("undoBtn").title = S.hist.length ? `Undo ${S.hist.at(-1).label} (⌘Z)` : "Nothing to undo";
  $("redoBtn").title = S.fut.length ? `Redo ${S.fut.at(-1).label} (⇧⌘Z)` : "Nothing to redo";
}
async function undo() {
  const h = S.hist.pop(); if (!h) return; paintUndo();
  try { await op(`Undo ${h.label}`, h.undo); S.fut.push(h); toast(`Undid ${h.label}`); } catch { S.hist.push(h); }
  paintUndo();
}
async function redo() {
  const h = S.fut.pop(); if (!h) return; paintUndo();
  try { await op(`Redo ${h.label}`, h.redo); S.hist.push(h); toast(`Redid ${h.label}`); } catch { S.fut.push(h); }
  paintUndo();
}
$("undoBtn").onclick = undo; $("redoBtn").onclick = redo;
addEventListener("keydown", (e) => {
  if (!(e.metaKey || e.ctrlKey) || e.key.toLowerCase() !== "z" || e.target.matches("input, select, textarea")) return;
  e.preventDefault(); e.shiftKey ? redo() : undo();
});

/** Runs fn with snapshot k active, then goes back. */
async function inSnapshot(k, fn) {
  const back = active();
  if (k === back) return fn();
  await S.s.selectSnapshot(k);
  try { return await fn(); } finally { await S.s.selectSnapshot(back); }
}

/* ---------------- header, snapshots, rail ---------------- */
function renderHeader() {
  $("slotLabel").textContent = slotLabel(S.info.slot);
  $("presetName").textContent = S.info.name;
  $("save").textContent = "Save";
}
function renderSnaps() {
  const cut = S.clip?.kind === "snap" && S.clip.cut ? S.clip.from : -1;
  $("snaps").innerHTML = S.doc.snapshots.map((s, i) => `<button class="snap ${i === cut ? "cutting" : ""}" data-k="${i}" aria-pressed="${i === active()}"><b>${i + 1}</b>${esc(s.name || `Snapshot ${i + 1}`)}</button>`).join("") +
    `<button class="snapmore" id="snapMore" aria-label="Snapshot actions">⋯</button>`;
  document.querySelectorAll(".snap").forEach((b) => {
    b.onclick = () => selectSnapshot(+b.dataset.k);
    b.oncontextmenu = (e) => { e.preventDefault(); snapMenu(+b.dataset.k, e.clientX, e.clientY); };
  });
  $("snapMore").onclick = (e) => { e.stopPropagation(); const r = e.currentTarget.getBoundingClientRect(); snapMenu(active(), r.left - 170, r.bottom + 4); };
}
async function selectSnapshot(k) {
  if (k === active()) return;
  await op("Switching snapshot", async () => { await S.s.selectSnapshot(k); await reloadDoc(); });
}

function renderRail() {
  $("setlist").innerHTML = S.setlists.map((s) => `<option value="${s.index}" ${s.index === S.setlist ? "selected" : ""}>${esc(s.name)}</option>`).join("");
  const cut = S.clip?.kind === "preset" && S.clip.cut && S.clip.setlist === S.setlist ? S.clip.from : -1;
  const cur = S.info.setlist === S.setlist ? S.info.slot : -1;
  $("presetList").innerHTML = S.names.map((n, i) => `<div class="prow ${i === cur ? "cur" : ""}"><button class="item ${n === EMPTY ? "empty" : ""} ${i === cut ? "cutting" : ""}" data-p="${i}" aria-current="${i === cur}"><span>${slotLabel(i)}</span><span>${esc(n)}</span></button>
    <button class="more" data-p="${i}" aria-label="Actions for ${slotLabel(i)}">⋯</button></div>`).join("");
  document.querySelectorAll(".item").forEach((b) => {
    b.onclick = () => loadPreset(S.setlist, +b.dataset.p);
    b.oncontextmenu = (e) => { e.preventDefault(); presetMenu(+b.dataset.p, e.clientX, e.clientY); };
  });
  document.querySelectorAll(".more").forEach((b) => b.onclick = (e) => { e.stopPropagation(); const r = b.getBoundingClientRect(); presetMenu(+b.dataset.p, r.left, r.bottom + 4); });
  document.querySelector(".prow.cur")?.scrollIntoView({ block: "nearest" });
}
$("setlist").onchange = async (e) => {
  const sl = +e.target.value;
  await op("Reading the setlist", async () => { S.names = await S.s.presets(sl); S.setlist = sl; renderRail(); });
  await loadFirst(sl);
};
/** Selects the setlist's first preset that isn't empty (01A if they all are). */
function loadFirst(sl) {
  const i = S.names.findIndex((n) => n !== EMPTY);
  return loadPreset(sl, Math.max(i, 0));
}

async function loadPreset(setlist, slot) {
  if (S.info.setlist === setlist && S.info.slot === slot) return;
  if (S.dirty && !(await confirmDialog(`Discard changes to ${S.info.name}?`, "Loading another preset throws away the unsaved edits.", "Discard"))) return;
  await op("Loading preset", async () => {
    S.info = await S.s.selectPreset(setlist, slot);
    S.info = await S.s.presetInfo();
    S.hist = []; S.fut = []; paintUndo(); setDirty(false);
    await reloadDoc(); renderRail(); renderHeader();
  });
}
function step(dir) {
  const n = S.names.length;
  for (let i = S.info.slot + dir; i >= 0 && i < n; i += dir) if (S.names[i] !== EMPTY) return loadPreset(S.setlist, i);
  toast(dir > 0 ? "This is the last preset in the setlist" : "This is the first preset in the setlist");
}
$("prev").onclick = () => step(-1);
$("next").onclick = () => step(1);

$("save").onclick = () => op("Saving", async () => {
  await S.s.save(S.info.setlist, S.info.slot, S.info.name);
  setDirty(false); toast(`Saved ${S.info.name} to ${slotLabel(S.info.slot)}`);
});

/* ---------------- signal flow ---------------- */
const isEmpty = (x) => x.model === null && ![KIND.input, KIND.output, KIND.split, KIND.join].includes(x.kind);
function tile(slot) {
  if (isEmpty(slot)) return `<div class="block emptyslot" data-node aria-label="Empty position">empty</div>`;
  const d = describe(slot), on = slot.kind === KIND.block ? slot.enabled : true;
  if (slot.kind === KIND.input || slot.kind === KIND.output) {
    const p = d.params.find((q) => q.id === "select");
    const where = p ? format(p, slot.ioSelect) : "";
    return `<button class="io ${slot.number === S.sel ? "selio" : ""}" data-n="${slot.number}" data-i="${slot.index}" data-node aria-selected="${slot.number === S.sel}"><b>${d.name}</b>${esc(where.replace(/ \(.*/, ""))}</button>`;
  }
  const dots = slot.kind === KIND.block ? S.doc.snapshots.map((_, k) => `<i class="${onIn(slot, k) ? "on" : ""} ${k === active() ? "cur" : ""}"></i>`).join("") : "";
  const sum = slot.kind === KIND.split || slot.kind === KIND.join ? junctionSummary(slot) : "";
  const where = slot.kind === KIND.split || slot.kind === KIND.join ? `<span class="where">${esc(junctionWhere(slot))}</span>${sum ? `<span class="jsum" title="${esc(sum)}">${esc(sum)}</span>` : ""}` : `<span class="snapdots" aria-hidden="true">${dots}</span>`;
  return `<button class="block ${on ? "" : "off"} ${slot.kind !== KIND.block ? "fixture" : ""}" style="--c:${d.color}" data-n="${slot.number}" data-i="${slot.index}" data-node aria-selected="${slot.number === S.sel}"
    aria-label="${esc(d.name)}, ${d.cat}, ${on ? "on" : "bypassed"}"><span class="led"></span><span class="cat">${SHORT[d.cat] || d.cat}</span><span class="model">${esc(d.name)}</span>${where}</button>`;
}
/** What a split or merge does, in words: "evenly to A and B", "A 0.0 dB · B −3.0 dB". */
function junctionSummary(slot) {
  const d = describe(slot), v = (id) => { const p = d.params.find((q) => q.id === id); return p ? { p, x: slot.values[p.index] } : null; };
  const f = (id) => { const q = v(id); return q ? format(q.p, q.x) : ""; };
  const id = d.params.map((p) => p.id);
  if (id.includes("BalanceA")) {
    const a = v("BalanceA"), b = v("BalanceB");
    return a && b && Math.abs(a.x - 0.5) < 0.01 && Math.abs(b.x - 0.5) < 0.01 ? "evenly to A and B" : `A ${f("BalanceA")} · B ${f("BalanceB")}`;
  }
  if (id.includes("RouteTo")) return `route ${f("RouteTo")}`;
  if (id.includes("Frequency")) return `crossover ${f("Frequency")}${v("Reverse")?.x ? ", reversed" : ""}`;
  if (id.includes("Threshold")) return `dynamic, threshold ${f("Threshold")}${v("Reverse")?.x ? ", reversed" : ""}`;
  if (id.includes("A Level")) return `A ${f("A Level")} · B ${f("B Level")}${v("B Polarity")?.x ? " · B inverted" : ""}`;
  return "";
}
/** Where path B leaves or rejoins the main line. A junction attaches before main slot `attach` (1 = right after the input, 9 = just before the output). */
function attachOf(slot) { return slot.attach ?? (slot.kind === KIND.split ? 1 : 9); }
function junctionWhere(slot) {
  const main = S.doc.slots.filter((x) => x.dsp === slot.dsp && x.index >= 1 && x.index <= 8 && !isEmpty(x));
  const at = attachOf(slot), name = (x) => SHORT[describe(x).cat] || describe(x).cat;
  if (slot.kind === KIND.split) { const b = main.filter((x) => x.index < at).at(-1); return b ? `after ${name(b)}` : "after Input"; }
  const b = main.find((x) => x.index >= at); if (b) return `before ${name(b)}`;
  const a = main.filter((x) => x.index < at).at(-1); return a ? `after ${name(a)}` : "before Output";
}
function renderFlow() {
  const rows = [];
  for (const dsp of [0, 1]) {
    const sl = S.doc.slots.filter((x) => x.dsp === dsp);
    if (!sl.length) continue;
    const byIdx = (i) => sl.find((x) => x.index === i);
    // Empty positions are left out: the editor does not add blocks, so they would only be noise.
    const a = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9].map((i) => byIdx(i)).filter((x) => x && !isEmpty(x));
    // Path B is a lane under the main line, column for column: the split sits under the input and the merge under the output.
    const label = pathBUsed(dsp) ? `Path ${dsp + 1}A · ${dsp + 1}B` : `Path ${dsp + 1}A`;
    const ld = S.info?.dsp?.[dsp], load = typeof ld === "number" ? ` · <b class="dspload ${ld >= 90 ? "hot" : ld >= 75 ? "warm" : ""}" title="DSP ${dsp + 1} load, as the Helix reports it">${Math.round(ld)}%</b>` : "";
    rows.push(`<span class="rowlabel">DSP ${dsp + 1}${load} · ${label}</span><div class="chain" data-chain="main" data-dsp="${dsp}">${a.map(tile).join("")}</div>`);
    if (pathBUsed(dsp)) {
      const b = [10, 11, 12, 13, 14, 15, 16, 17, 18, 19].map((i) => byIdx(i)).filter((x) => x && !isEmpty(x));
      rows.push(`<div class="chain" data-chain="b" data-dsp="${dsp}" data-split="${attachOf(byIdx(10))}" data-join="${attachOf(byIdx(19))}">${b.map(tile).join("")}</div>`);
    }
  }
  $("flow").innerHTML = `<svg id="wires" aria-hidden="true"></svg>${rows.join("")}`;
  document.querySelectorAll("#flow [data-n]").forEach((b) => {
    b.addEventListener("click", () => { S.sel = +b.dataset.n; renderFlow(); renderInspector(); $("inspector").classList.add("open"); });
    if (b.classList.contains("block")) b.addEventListener("dblclick", () => toggleBypass(slotBy(+b.dataset.n), active()));
  });
  layoutFlow();
}
function layoutFlow() {
  const inner = $("flow"), cs = getComputedStyle(inner);
  const w = inner.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
  const k = [10, 5, 4, 3, 2].find((n) => n * 80 + (n - 1) * 20 <= w) || 2;
  inner.querySelectorAll(".chain").forEach((c) => c.style.setProperty("--k", k));
  drawWires();
}
function drawWires() {
  const inner = $("flow"), svg = $("wires");
  if (!svg || !inner.offsetParent) return;
  const base = inner.getBoundingClientRect();
  const box = (el) => { const r = el.getBoundingClientRect(); return { l: r.left - base.left, r: r.right - base.left, b: r.bottom - base.top, cy: (r.top + r.bottom) / 2 - base.top }; };
  svg.setAttribute("width", inner.clientWidth); svg.setAttribute("height", inner.clientHeight);
  let d = "", heads = "";
  const head = (x, y, down) => { heads += down
    ? `<path d="M${x - 4.5},${y - 7} L${x},${y} L${x + 4.5},${y - 7}" fill="none" stroke="var(--wire)" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>`
    : `<path d="M${x - 7},${y - 4.5} L${x},${y} L${x - 7},${y + 4.5}" fill="none" stroke="var(--wire)" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>`; };
  const link = (a, b, under = a, right = a.r) => {
    if (Math.abs(a.cy - b.cy) < 4) d += `M${a.r},${a.cy} H${b.l - 1} `;
    else { const y = under.b + 15, x = Math.max(a.r, right) + 10; d += `M${a.r},${a.cy} H${x} V${y} H${b.l - 12} V${b.cy} H${b.l - 1} `; }
    head(b.l - 1, b.cy);
  };
  const mains = [...inner.querySelectorAll('.chain[data-chain="main"]')];
  mains.forEach((c, ci) => {
    const nodes = [...c.querySelectorAll("[data-node]")].map(box);
    for (let i = 0; i + 1 < nodes.length; i++) link(nodes[i], nodes[i + 1]);
    const next = mains[ci + 1]?.querySelector("[data-node]");
    // The wire on to the next DSP runs under this DSP's path B lane, if it has one.
    const lane = inner.querySelector(`.chain[data-chain="b"][data-dsp="${c.dataset.dsp}"]`);
    if (next && nodes.length) { const l = lane && box(lane); link(nodes.at(-1), box(next), l || undefined, l ? l.r : undefined); }
  });
  inner.querySelectorAll('.chain[data-chain="b"]').forEach((c) => {
    const nodes = [...c.querySelectorAll("[data-node]")].map(box);
    for (let i = 0; i + 1 < nodes.length; i++) link(nodes[i], nodes[i + 1]);
    // Drop from the main line to the split, and rise from the merge back into it, as HX Edit draws them.
    // Only when each path is one line: wrapped, the junction tiles say where they attach instead.
    const els = [...inner.querySelector(`.chain[data-chain="main"][data-dsp="${c.dataset.dsp}"]`).querySelectorAll("[data-node]")];
    const main = els.map(box);
    if (nodes.length < 2 || main.some((m) => Math.abs(m.cy - main[0].cy) > 4) || nodes.some((m) => Math.abs(m.cy - nodes[0].cy) > 4)) return;
    // A junction attaches before main slot `attach`: the gap in front of the first shown tile at or past it.
    const gap = (attach) => { const i = Math.max(1, els.findIndex((e) => +e.dataset.i >= attach)); return (main[i - 1].r + main[i].l) / 2; };
    const top = (n) => n.cy - (n.b - n.cy), cx = (n) => (n.l + n.r) / 2;
    // Two levels between the rows, so the split's run and the merge's run never share a line.
    const y0 = main[0].b, y1 = top(nodes[0]), ys = y0 + (y1 - y0) / 3, yj = y0 + (2 * (y1 - y0)) / 3;
    const sp = nodes[0], jn = nodes.at(-1);
    let gs = gap(+c.dataset.split), gj = gap(+c.dataset.join);
    if (Math.abs(gs - gj) < 1) { gs -= 4; gj += 4; } // both in the same gap: keep the two wires apart
    d += `M${gs},${main[0].cy} V${ys} H${cx(sp)} V${top(sp) - 1} `; head(cx(sp), top(sp) - 1, true);
    d += `M${cx(jn)},${top(jn)} V${yj} H${gj} V${main[0].cy} `;
  });
  svg.innerHTML = `<path d="${d}" fill="none" stroke="var(--wire)" stroke-width="2.5" stroke-linejoin="round"/>${heads}`;
}
new ResizeObserver(() => S.doc && layoutFlow()).observe($("flow"));

/* ---------------- inspector ---------------- */
function arc(t, color) {
  const r = 24, c = 32, start = 135, sweep = 270 * t;
  const pt = (deg) => { const a = (deg * Math.PI) / 180; return [c + r * Math.cos(a), c + r * Math.sin(a)]; };
  const [x0, y0] = pt(start), [x1, y1] = pt(start + 270), [xv, yv] = pt(start + sweep), ang = ((start + sweep) * Math.PI) / 180;
  return `<svg viewBox="0 0 64 64" aria-hidden="true"><path d="M${x0},${y0} A${r},${r} 0 1 1 ${x1},${y1}" fill="none" stroke="var(--line)" stroke-width="5" stroke-linecap="round"/>
    ${t > 0.002 ? `<path d="M${x0},${y0} A${r},${r} 0 ${sweep > 180 ? 1 : 0} 1 ${xv},${yv}" fill="none" stroke="${color}" stroke-width="5" stroke-linecap="round"/>` : ""}
    <circle cx="${c}" cy="${c}" r="15" fill="var(--raised)"/><line x1="${c}" y1="${c}" x2="${c + 12 * Math.cos(ang)}" y2="${c + 12 * Math.sin(ang)}" stroke="var(--fg)" stroke-width="2.5" stroke-linecap="round"/></svg>`;
}

function renderInspector() {
  const slot = slotBy(S.sel);
  if (!slot) { $("inspector").innerHTML = ""; return; }
  const d = describe(slot), isBlock = slot.kind === KIND.block, on = slot.enabled;
  const ps = d.params.filter((p) => !p.hidden);
  const ctrls = ps.map((p) => {
    const v = liveValue(slot, p), opts = options(p), key = ctlKey(slot, p), per = S.doc.controlled.has(key);
    const sbtn = p.id === "select" ? "" : `<button class="sbtn" data-per="${p.index}" aria-pressed="${per}" title="Keep a separate value in each snapshot">${per ? "per snapshot" : "global"}</button>`;
    const spark = per && typeof v === "number" ? `<span class="spark" aria-hidden="true">${S.doc.snapshots.map((_, k) => { const x = valueIn(slot, p, k); return `<i class="${k === active() ? "cur" : ""}" style="height:${2 + 12 * toNorm(p, typeof x === "number" ? x : 0)}px"></i>`; }).join("")}</span>` : "";
    if (typeof v === "boolean") return `<div class="param"><button class="sw" data-j="${p.index}" aria-pressed="${v}">${esc(format(p, v))}</button><span class="n">${esc(p.name)}</span>${sbtn}</div>`;
    if (opts) {
      const lo = Math.max(0, Math.round(p.min ?? 0)), hi = Math.min(opts.length - 1, Math.round(p.max ?? opts.length - 1));
      const choices = opts.map((o, i) => (i >= lo && i <= hi ? `<option value="${i}" ${i === Math.round(v) ? "selected" : ""}>${esc(o)}</option>` : "")).join("");
      return `<div class="param"><select data-j="${p.index}" data-id="${p.id}" aria-label="${esc(p.name)}">${choices}</select><span class="n">${esc(p.name)}</span>${sbtn}</div>`;
    }
    if (slot.kind === KIND.output && p.id === "gain" && typeof v === "number") {
      // the Output level as a fader: it's the preset's volume, and Align/Level move it
      const lo = Math.max(p.min ?? -120, -40), hi = Math.min(p.max ?? 20, 20);
      return `<div class="param fader"><input type="range" class="ofader" data-j="${p.index}" min="${lo}" max="${hi}" step="0.1" value="${v}" aria-label="${esc(p.name)}" aria-valuetext="${esc(format(p, v))}" style="--c:${d.color}">
        <span class="v">${esc(format(p, v))}</span><span class="n">${esc(p.name)}</span>${sbtn}${spark}</div>`;
    }
    return `<div class="param"><div class="knob" data-j="${p.index}" role="slider" tabindex="0" aria-label="${esc(p.name)}" aria-valuetext="${esc(format(p, v))}">${arc(toNorm(p, v), d.color)}<span class="v">${esc(format(p, v))}</span></div>
      <span class="n">${esc(p.name)}</span>${sbtn}${spark}</div>`;
  }).join("");
  const chips = isBlock ? `<div class="persnap"><span>On in snapshots</span>${S.doc.snapshots.map((s, k) => `<button data-s="${k}" aria-pressed="${onIn(slot, k)}" class="${k === active() ? "cur" : ""}" title="${esc(s.name)}">${k + 1}</button>`).join("")}</div>` : "";
  $("inspector").innerHTML = `
    <div class="ihead">
      <div style="display:grid;gap:2px"><span class="cat" style="color:color-mix(in srgb, ${d.color} 72%, var(--fg))">${esc(d.cat)} · DSP ${slot.dsp + 1}</span><h2>${esc(d.name)}</h2></div>
      ${isBlock ? `<button class="toggle" id="bypass" aria-pressed="${on}"><i></i>${on ? "On" : "Bypassed"} in ${esc(S.doc.snapshots[active()]?.name || "this snapshot")}</button>` : ""}
      <button class="icon iclose" id="iclose" aria-label="Close">✕</button>
    </div>
    ${chips}
    <div class="params">${ctrls || `<p class="hint">This block has no settings.</p>`}</div>
    <p class="hint">Changes go to the Helix immediately; Save keeps them. Knobs marked <b>per snapshot</b> hold a value for each snapshot and editing one changes ${esc(S.doc.snapshots[active()]?.name || "this snapshot")} only.</p>`;
  $("iclose").onclick = () => $("inspector").classList.remove("open");
  if (isBlock) {
    $("bypass").onclick = () => toggleBypass(slot, active());
    document.querySelectorAll(".persnap button").forEach((c) => c.onclick = () => toggleBypass(slot, +c.dataset.s));
  }
  const pOf = (j) => ps.find((p) => p.index === +j);
  document.querySelectorAll("#inspector .sw").forEach((b) => b.onclick = () => { const p = pOf(b.dataset.j); setValue(slot, p, !liveValue(slot, p), true); });
  document.querySelectorAll("#inspector select").forEach((sel) => sel.onchange = () => { const p = pOf(sel.dataset.j); setValue(slot, p, +sel.value, true); });
  document.querySelectorAll("#inspector .sbtn").forEach((b) => b.onclick = () => toggleControlled(slot, pOf(b.dataset.per)));
  document.querySelectorAll("#inspector .knob").forEach((k) => wireKnob(k, slot, pOf(k.dataset.j), d.color));
  document.querySelectorAll("#inspector .ofader").forEach((f) => {
    const p = pOf(f.dataset.j), out = f.parentElement.querySelector(".v");
    f.oninput = () => { const v = Math.round(+f.value * 10) / 10; slot.values[p.index] = v; out.textContent = format(p, v); f.setAttribute("aria-valuetext", format(p, v)); queueParam(slot, p, v); setDirty(true); };
    f.ondblclick = () => { f.value = 0; f.oninput(); };   // double-click: back to 0 dB
  });
}

// Knob drags: the newest value per parameter goes out; older ones are dropped.
let sending = false;
const outbox = new Map();
async function flush() {
  if (sending) return;
  sending = true;
  try {
    while (outbox.size) {
      const [key, job] = outbox.entries().next().value;
      outbox.delete(key);
      await op("Sending", () => S.s.setParam(job.block, job.index, job.value, job.isFloat)).catch(() => {});
    }
  } finally { sending = false; }
}
function queueParam(slot, p, v) {
  outbox.set(`${slot.number}:${p.index}`, { block: slot.number, index: p.index, value: v, isFloat: isFloatParam(p, v) });
  flush();
}

function wireKnob(k, slot, p, color) {
  let y0 = 0, t0 = 0, before = null;
  const show = () => {
    const v = liveValue(slot, p);
    k.querySelector("svg").outerHTML = arc(toNorm(p, v), color);
    k.querySelector(".v").textContent = format(p, v); k.setAttribute("aria-valuetext", format(p, v));
    const spark = k.parentElement.querySelector(".spark i.cur"); if (spark) spark.style.height = 2 + 12 * toNorm(p, v) + "px";
  };
  const update = (t) => { slot.values[p.index] = fromNorm(p, t); show(); queueParam(slot, p, slot.values[p.index]); setDirty(true); };
  const commit = () => { if (before !== null && before !== slot.values[p.index]) recordParam(slot, p, before, slot.values[p.index]); before = null; };
  k.addEventListener("pointerdown", (e) => { before = slot.values[p.index]; y0 = e.clientY; t0 = toNorm(p, before); k.setPointerCapture(e.pointerId); });
  k.addEventListener("pointermove", (e) => { if (k.hasPointerCapture(e.pointerId)) update(t0 + (y0 - e.clientY) / (e.shiftKey ? 600 : 180)); });
  k.addEventListener("pointerup", commit);
  k.addEventListener("pointercancel", commit);
  k.addEventListener("dblclick", () => { const d0 = slot.values[p.index]; const def = p.min + (p.max - p.min) / 2; update(toNorm(p, def)); recordParam(slot, p, d0, slot.values[p.index]); });
  let keyTimer = null;
  k.addEventListener("keydown", (e) => {
    const dd = { ArrowUp: .01, ArrowRight: .01, ArrowDown: -.01, ArrowLeft: -.01, PageUp: .1, PageDown: -.1 }[e.key];
    if (!dd) return;
    e.preventDefault();
    if (before === null) before = slot.values[p.index];
    const stepT = p.vt === 0 ? Math.sign(dd) / Math.max(1, p.max - p.min) : dd;
    update(toNorm(p, slot.values[p.index]) + stepT);
    clearTimeout(keyTimer); keyTimer = setTimeout(commit, 800);
  });
}

function recordParam(slot, p, before, after) {
  const n = slot.number, snap = active(), per = S.doc.controlled.has(ctlKey(slot, p)), d = describe(slot);
  const apply = (v) => async () => {
    const go = () => (p.id === "select" ? S.s.setRouting(n, v) : S.s.setParam(n, p.index, v, isFloatParam(p, v)));
    await (per ? inSnapshot(snap, go) : go());
    setDirty(true); await reloadDoc();
  };
  remember(`${d.name} ${p.name}`, apply(before), apply(after));
}

async function setValue(slot, p, v, record) {
  const before = liveValue(slot, p);
  await op(`Setting ${p.name}`, async () => {
    if (p.id === "select") await S.s.setRouting(slot.number, v);
    else await S.s.setParam(slot.number, p.index, v, isFloatParam(p, v));
    setDirty(true);
    await reloadDoc();
  });
  if (record) recordParam(slot, p, before, v);
}

async function toggleBypass(slot, k) {
  const n = slot.number, before = onIn(slot, k), name = describe(slot).name, label = S.doc.snapshots[k]?.name || `snapshot ${k + 1}`;
  const apply = (v) => async () => { await inSnapshot(k, () => S.s.setEnabled(n, v)); setDirty(true); await reloadDoc(); };
  await op(`${before ? "Bypassing" : "Turning on"} ${name}`, apply(!before));
  remember(`${name} on/off in ${label}`, apply(before), apply(!before));
}

async function toggleControlled(slot, p) {
  const n = slot.number, on = !S.doc.controlled.has(ctlKey(slot, p)), name = `${describe(slot).name} ${p.name}`;
  const apply = (v) => async () => { await S.s.setSnapshotControlled(n, p.index, v); setDirty(true); await reloadDoc(); };
  await op(on ? "Making it per snapshot" : "Making it global", apply(on));
  remember(`${name} snapshot setting`, apply(!on), apply(on));
  toast(on ? `${name} now keeps a value per snapshot` : `${name} is global again`);
}

/* ---------------- snapshots: copy, cut, paste, rename, delete ---------------- */
function snapState(k) {
  const enabled = {}, values = {};
  for (const sl of S.doc.slots) {
    if (sl.kind === KIND.block && sl.model !== null) enabled[sl.number] = { model: sl.model, on: onIn(sl, k) };
  }
  for (const [key, place] of S.doc.controlled) {
    const [b, i] = key.split(":").map(Number), sl = slotBy(b);
    if (!sl) continue;
    const p = describe(sl).params.find((q) => q.index === i);
    const v = k === active() ? sl.values[i] : S.doc.snapshots[k]?.values.get(place);
    if (v !== undefined && v !== null) values[key] = { model: sl.model, value: v, isFloat: p ? isFloatParam(p, v) : typeof v === "number" && !Number.isInteger(v) };
  }
  return { enabled, values };
}
/** Applies a captured snapshot state to snapshot k, block by block; returns what did not fit. */
async function applySnapState(k, st) {
  let skipped = 0;
  await inSnapshot(k, async () => {
    for (const [num, e] of Object.entries(st.enabled)) {
      const sl = slotBy(+num);
      if (!sl || sl.model !== e.model) { skipped++; continue; }
      if (onIn(sl, k) !== e.on) await S.s.setEnabled(+num, e.on);
    }
    for (const [key, e] of Object.entries(st.values)) {
      const [b, i] = key.split(":").map(Number), sl = slotBy(b);
      if (!sl || sl.model !== e.model || !S.doc.controlled.has(key)) { skipped++; continue; }
      await S.s.setParam(b, i, e.value, e.isFloat);
    }
  });
  return skipped;
}
/** Wraps a snapshot change so undo puts the whole document back the way HX Edit does. */
async function docChange(label, fn) {
  const before = S.blob;
  await op(label, fn);
  await op("Reading the preset", reloadDoc);
  const after = S.blob;
  setDirty(true);
  const write = (b) => async () => { await S.s.writeCurrent(b, (x) => sig(x) === sig(b)); await reloadDoc(); setDirty(true); };
  remember(label.toLowerCase(), write(before), write(after));
}
function sig(blob) {
  const d = parsePreset(blob);
  return JSON.stringify([d.snapshots.map((s) => [s.name, s.enabled, [...s.values]]), d.slots.map((s) => [s.number, s.enabled, s.values])]);
}
/**
 * Snapshot edits as one document write (about 2 s, whatever the preset holds).
 * The active snapshot keeps its live state in the blocks rather than in its
 * entry, so when it is involved another snapshot is made active for the write.
 */
async function snapshotWrite(involved, mutate) {
  const act = active();
  const park = involved.includes(act) ? [0, 1, 2, 3, 4, 5, 6, 7].find((k) => !involved.includes(k)) : null;
  if (park !== null) await S.s.selectSnapshot(park);
  const blob = await S.s.readCurrent();
  const want = mutate(blob), w = parsePreset(want);
  const view = (d) => JSON.stringify(involved.map((k) => [d.snapshots[k].name, d.snapshots[k].enabled, [...d.snapshots[k].values]]));
  const target = view(w);
  await S.s.writeCurrent(want, (b) => view(parsePreset(b)) === target);
  if (park !== null) await S.s.selectSnapshot(act);
}
const sameNamed = (blob, k, name) => (name ? renameSnapshotBlob(blob, k, name) : blob);

async function renameSnapshotTo(k, name) {
  const b = renameSnapshotBlob(S.blob, k, name);
  await S.s.writeCurrent(b, (x) => parsePreset(x).snapshots[k]?.name === name);
}

function snapMenu(k, x, y) {
  const name = S.doc.snapshots[k]?.name || `Snapshot ${k + 1}`;
  const paste = S.clip?.kind === "snap" ? `Paste ${S.clip.name} over this` : "Paste";
  showCtx([
    { head: `Snapshot ${k + 1} · ${name}` },
    { label: "Rename…", run: () => renameSnapDialog(k) },
    "-",
    { label: "Cut", key: "⌘X", run: () => clipSnap(k, true) },
    { label: "Copy", key: "⌘C", run: () => clipSnap(k, false) },
    { label: paste, key: "⌘V", disabled: S.clip?.kind !== "snap", run: () => pasteSnap(k) },
    "-",
    { label: "Export this snapshot…", run: () => exportSnapshot(k) },
    { label: "Import a snapshot here…", run: () => pickFile("snap", k) },
    { label: "Delete (reset to Snapshot 1)", key: "⌫", danger: true, disabled: k === 0, run: () => deleteSnap(k) },
  ], x, y);
}
function clipSnap(k, cut) {
  S.clip = { kind: "snap", name: S.doc.snapshots[k].name, from: k, cut, state: snapState(k), preset: `${S.info.setlist}:${S.info.slot}` };
  renderSnaps(); toast(`${cut ? "Cut" : "Copied"} ${S.clip.name}. Choose Paste on another snapshot.`);
}
async function pasteSnap(k) {
  const c = S.clip;
  if (c?.kind !== "snap" || (c.cut && c.from === k)) return;
  const here = c.preset === `${S.info.setlist}:${S.info.slot}`, target = S.doc.snapshots[k].name;
  await docChange(`Paste of ${c.name} over ${target}`, async () => {
    if (here) {
      // Same preset: copy the entry byte for byte in one write.
      await snapshotWrite(c.cut ? [c.from, k, 0] : [c.from, k], (b) => {
        b = copySnapshotBlob(b, c.from, k);
        if (c.cut) { b = sameNamed(b, k, c.name); if (c.from !== 0) b = copySnapshotBlob(b, 0, c.from); b = sameNamed(b, c.from, `SNAPSHOT ${c.from + 1}`); }
        return b;
      });
      if (c.cut) S.clip = null;
      toast(`${c.cut ? "Moved" : "Pasted"} ${c.name} into snapshot ${k + 1}`);
    } else {
      // From another preset: match block by block and set what fits.
      const skipped = await applySnapState(k, c.state);
      toast(skipped ? `Pasted; ${skipped} settings did not match this preset's blocks` : `Pasted ${c.name} into snapshot ${k + 1}`);
    }
  });
  renderSnaps();
}
async function deleteSnap(k) {
  const name = S.doc.snapshots[k].name;
  if (!(await confirmDialog(`Delete ${name}?`, `A preset always has 8 snapshots, so this resets snapshot ${k + 1}: its name goes back to "SNAPSHOT ${k + 1}" and its blocks and knobs match Snapshot 1. Undo brings it back.`, "Delete"))) return;
  await docChange(`Delete of ${name}`, () => snapshotWrite([0, k], (b) => sameNamed(copySnapshotBlob(b, 0, k), k, `SNAPSHOT ${k + 1}`)));
}
async function renameSnapDialog(k) {
  const v = await promptDialog(`Rename snapshot ${k + 1}`, "Snapshot name (up to 15 characters)", S.doc.snapshots[k].name, 15);
  if (!v || v === S.doc.snapshots[k].name) return;
  await docChange(`Rename of ${S.doc.snapshots[k].name}`, () => renameSnapshotTo(k, v));
  renderSnaps();
}

/* ---------------- presets: copy, cut, paste, rename, delete, import, export ---------------- */
function presetMenu(i, x, y) {
  const name = S.names[i], empty = name === EMPTY;
  const paste = S.clip?.kind === "preset" ? (empty ? `Paste ${S.clip.name} here` : `Replace with ${S.clip.name}`) : "Paste";
  showCtx([
    { head: `${slotLabel(i)} · ${name}` },
    { label: "Rename…", disabled: empty, run: () => renamePreset(i) },
    "-",
    { label: "Cut", key: "⌘X", disabled: empty, run: () => clipPreset(i, true) },
    { label: "Copy", key: "⌘C", disabled: empty, run: () => clipPreset(i, false) },
    { label: paste, key: "⌘V", disabled: S.clip?.kind !== "preset", run: () => pastePreset(i) },
    "-",
    { label: "Export…", disabled: empty, run: () => exportPreset(i) },
    { label: "Import a preset here…", run: () => pickFile("preset", i) },
    { label: "Load a song from Shreddy here…", run: () => pickSong(i) },
    { label: "Delete", key: "⌫", danger: true, disabled: empty, run: () => deletePreset(i) },
  ], x, y);
}
async function clipPreset(i, cut) {
  const doc = await op("Reading the preset", () => S.s.readStored(S.setlist, i));
  if (!doc) { toast(`${slotLabel(i)} is empty`); return; }
  S.clip = { kind: "preset", name: S.names[i], from: i, setlist: S.setlist, cut, doc };
  renderRail(); toast(`${cut ? "Cut" : "Copied"} ${S.clip.name}. Choose Paste on another slot.`);
}
/** Puts a stored preset into a slot (or empties it), recording how to put back what was there. */
async function storeSlot(setlist, i, name, doc, label) {
  const prevDoc = await S.s.readStored(setlist, i), prevName = S.names[i];
  const write = (n, d) => async () => {
    if (d) await S.s.writeStored(setlist, i, n, d); else await S.s.emptySlot(setlist, i);
    if (setlist === S.setlist) { S.names[i] = d ? n : EMPTY; renderRail(); }
    if (S.info.setlist === setlist && S.info.slot === i) { await S.s.selectPreset(setlist, i); S.info = await S.s.presetInfo(); await reloadDoc(); renderHeader(); setDirty(false); }
  };
  await write(name, doc)();
  return { label, undo: write(prevName, prevDoc), redo: write(name, doc) };
}
async function pastePreset(i) {
  const c = S.clip;
  if (c?.kind !== "preset") return;
  if (c.cut && c.from === i && c.setlist === S.setlist) { S.clip = null; renderRail(); return; }
  if (S.names[i] !== EMPTY && !(await confirmDialog(`Replace ${S.names[i]}?`, `${slotLabel(i)} will be overwritten by ${c.name}. Undo can bring it back.`, "Replace"))) return;
  const steps = [];
  await op(`Pasting ${c.name}`, async () => {
    steps.push(await storeSlot(S.setlist, i, c.name, c.doc, "paste"));
    if (c.cut) { steps.push(await storeSlot(c.setlist, c.from, EMPTY, null, "cut")); S.clip = null; }
  });
  remember(`${c.cut ? "move" : "paste"} of ${c.name}`, async () => { for (const s of [...steps].reverse()) await s.undo(); }, async () => { for (const s of steps) await s.redo(); });
  toast(`${c.cut ? "Moved" : "Pasted"} ${c.name} to ${slotLabel(i)}`); renderRail();
}
async function deletePreset(i) {
  const name = S.names[i];
  if (!(await confirmDialog(`Delete ${name}?`, `${slotLabel(i)} becomes an empty slot on the Helix. Undo can bring it back.`, "Delete"))) return;
  const st = await op(`Deleting ${name}`, () => storeSlot(S.setlist, i, EMPTY, null, "delete"));
  remember(`delete of ${name}`, st.undo, st.redo); toast(`Deleted ${slotLabel(i)}`);
}
async function renamePreset(i) {
  const old = S.names[i];
  const v = await promptDialog(`Rename ${slotLabel(i)}`, "Preset name (up to 16 characters)", old, 16);
  if (!v || v === old) return;
  const setlist = S.setlist;
  const apply = (n) => async () => {
    // A rename is a flash write: never read the list straight after it (TonePush).
    await S.s.renamePreset(setlist, i, n);
    if (S.setlist === setlist) { S.names[i] = n; renderRail(); }
    if (S.info.setlist === setlist && S.info.slot === i) { S.info.name = n; renderHeader(); }
  };
  await op("Renaming", apply(v));
  remember(`rename of ${old}`, apply(old), apply(v));
}

/* ---------------- files ---------------- */
const b64 = (u8) => { let s = ""; for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode(...u8.subarray(i, i + 0x8000)); return btoa(s); };
const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
function download(name, obj) {
  const url = URL.createObjectURL(new Blob([JSON.stringify(obj)], { type: "application/json" }));
  const a = Object.assign(document.createElement("a"), { href: url, download: name });
  document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 10000);
}
const safe = (s) => String(s).replace(/[\\/:*?"<>|]+/g, "_").trim() || "preset";

async function exportPreset(i) {
  const doc = await op("Reading the preset", () => S.s.readStored(S.setlist, i));
  if (!doc) return toast(`${slotLabel(i)} is empty`);
  // HX Edit's .hlx; the device's own bytes ride along so this editor can restore it exactly.
  const { file, skipped } = toHlx(doc, S.names[i]);
  file.data.meta.helix_bridge_doc = b64(doc);
  download(`${safe(S.names[i])}.hlx`, file);
  if (skipped.length) toast(`Exported; not carried: ${skipped.slice(0, 2).join("; ")}`);
  if (S.dirty && S.info.setlist === S.setlist && S.info.slot === i) toast("Exported the saved version; save first to include your latest edits");
}
async function exportSetlist() {
  const presets = [], sl = S.setlist;
  await op("Exporting the setlist", async () => {
    for (let i = 0; i < PRESETS; i++) {
      $("busyText").textContent = `Reading ${slotLabel(i)} of 32D…`;
      const doc = await S.s.readStored(sl, i);
      if (doc) { const d = presetData(doc, S.names[i]).data; d.meta.helix_bridge_doc = b64(doc); presets.push(d); }
      else presets.push(emptyPresetData());
    }
  });
  const slName = S.setlists.find((x) => x.index === sl)?.name;
  download(`${safe(slName)}.hls`, await toHls(slName, presets));
}
function exportSnapshot(k) {
  download(`${safe(S.info.name)} - ${safe(S.doc.snapshots[k].name)}.hxsnapshot`,
    { format: "helix-bridge-snapshot", version: 1, name: S.doc.snapshots[k].name, preset: S.info.name, state: snapState(k) });
}

let pickTarget = null;
function pickFile(kind, target) {
  pickTarget = { kind, target };
  $("filePick").accept = { preset: ".hlx,.hxpreset,.json", setlist: ".hls,.hxsetlist,.json", snap: ".hxsnapshot,.json" }[kind];
  $("filePick").value = ""; $("filePick").click();
}
$("filePick").onchange = async (e) => {
  const f = e.target.files[0];
  if (!f || !pickTarget) return;
  let j;
  try { j = JSON.parse(await f.text()); } catch { return toast(`${f.name} isn't a file this editor wrote`); }
  const { kind, target } = pickTarget;
  if (kind === "preset" && j.schema === "L6Preset") {
    // An .hlx this editor wrote carries the Helix's own bytes: exact and quick.
    if (j.data?.meta?.helix_bridge_doc) j = { format: "helix-bridge-preset", name: j.data.meta.name, doc: j.data.meta.helix_bridge_doc };
    else return importHlx(j.data, target);
  }
  if (kind === "setlist" && j.schema === "L6Setlist") return importHls(j);
  if (kind === "preset") {
    if (j.format !== "helix-bridge-preset") return toast(`${f.name} isn't a preset file this editor can read`);
    const firstEmpty = S.names.indexOf(EMPTY);
    const slot = target ?? (firstEmpty >= 0 ? firstEmpty : S.info.slot);
    const name = await promptDialog(`Import into ${slotLabel(slot)}`, `Preset name${S.names[slot] !== EMPTY ? ` (replaces ${S.names[slot]})` : ""}`, j.name, 16);
    if (!name) return;
    const st = await op(`Importing ${name}`, () => storeSlot(S.setlist, slot, name, unb64(j.doc), "import"));
    remember(`import of ${name}`, st.undo, st.redo); toast(`Imported ${name} into ${slotLabel(slot)}`);
  } else if (kind === "setlist") {
    if (j.format !== "helix-bridge-setlist") return toast(`${f.name} isn't a setlist file from this editor`);
    const sl = S.setlist, slName = S.setlists.find((x) => x.index === sl)?.name;
    if (!(await confirmDialog(`Replace ${slName}?`, `All 128 presets in ${slName} are overwritten by ${j.name}. This takes a few minutes and can't be undone; export the setlist first if you want a copy.`, "Replace setlist"))) return;
    await op("Importing the setlist", async () => {
      for (const p of j.presets) {
        $("busyText").textContent = `Writing ${slotLabel(p.slot)} of 32D…`;
        if (p.empty) { if (S.names[p.slot] !== EMPTY) await S.s.emptySlot(sl, p.slot); }
        else await S.s.writeStored(sl, p.slot, p.name, unb64(p.doc));
      }
      S.names = await S.s.presets(sl);
      if (S.info.setlist === sl) { await S.s.selectPreset(sl, S.info.slot); S.info = await S.s.presetInfo(); await reloadDoc(); renderHeader(); setDirty(false); }
    });
    S.hist = []; S.fut = []; paintUndo(); renderRail();
    await loadFirst(sl);
    toast(`Imported ${j.name}`);
  } else if (kind === "snap") {
    if (j.format !== "helix-bridge-snapshot") return toast(`${f.name} isn't a snapshot file from this editor`);
    const k = target ?? active();
    await docChange(`Import of ${j.name}`, async () => {
      const skipped = await applySnapState(k, j.state);
      await reloadDoc();
      await renameSnapshotTo(k, j.name.slice(0, 15));
      toast(skipped ? `Imported ${j.name}; ${skipped} settings did not match this preset's blocks` : `Imported ${j.name} into snapshot ${k + 1}`);
    });
  }
};

/** Rebuilds an HX Edit preset in a slot, change by change (about 15 s), then saves it. */
async function rebuildInto(setlist, slot, data) {
  const plan = planHlx(data);
  const warn = await applyHlx(S.s, setlist, slot, plan, {
    progress: (m) => { $("busyText").textContent = `${plan.name}: ${m}`; },
    renameSnapshots: async (names) => {
      let b = await S.s.readCurrent();
      names.forEach((n, k) => { if (n) b = renameSnapshotBlob(b, k, n); });
      await S.s.writeCurrent(b, (x) => parsePreset(x).snapshots.every((sn, k) => !names[k] || sn.name === names[k]));
    },
  });
  return { plan, warn };
}
async function afterRebuild(setlist, slot, name) {
  if (S.setlist === setlist) { S.names[slot] = name; renderRail(); }
  S.info = await S.s.presetInfo(); S.hist = []; S.fut = []; paintUndo(); setDirty(false);
  if (S.info.setlist !== S.setlist) { S.setlist = S.info.setlist; S.names = await S.s.presets(S.setlist); }
  await reloadDoc(); renderRail(); renderHeader();
}
function showWarnings(title, warn) {
  if (!warn.length) return;
  dialog(title, `<p class="hint">Everything else came across. These did not:</p><ul class="hint" style="margin:0;padding-left:18px;display:grid;gap:4px">${warn.slice(0, 20).map((w) => `<li>${esc(w)}</li>`).join("")}${warn.length > 20 ? `<li>…and ${warn.length - 20} more</li>` : ""}</ul>`, "OK", { cancel: false });
}
async function importHlx(data, target) {
  const firstEmpty = S.names.indexOf(EMPTY), slot = target ?? (firstEmpty >= 0 ? firstEmpty : S.info.slot);
  const name = await promptDialog(`Import into ${slotLabel(slot)}`, `Preset name${S.names[slot] !== EMPTY ? ` (replaces ${S.names[slot]})` : ""}. The preset is rebuilt on the Helix one change at a time; it takes about 15 seconds.`, String(data?.meta?.name ?? "Imported").slice(0, 16), 16);
  if (!name) return;
  data.meta = { ...(data.meta ?? {}), name };
  const sl = S.setlist, prevDoc = await op("Reading the slot", () => S.s.readStored(sl, slot)), prevName = S.names[slot];
  const { warn } = await op(`Importing ${name}`, async () => { const r = await rebuildInto(sl, slot, data); await afterRebuild(sl, slot, name); return r; });
  remember(`import of ${name}`, async () => { if (prevDoc) await S.s.writeStored(sl, slot, prevName, prevDoc); else await S.s.emptySlot(sl, slot); if (S.setlist === sl) { S.names[slot] = prevDoc ? prevName : EMPTY; renderRail(); } },
    async () => { await rebuildInto(sl, slot, data); await afterRebuild(sl, slot, name); });
  toast(`Imported ${name} into ${slotLabel(slot)}`);
  showWarnings(`Imported ${name}`, warn);
}
/* Song presets made by Shreddy's Tone match (github.com/rachokthebot-dev/guitar-practice-apps), loaded like an .hlx file.
 * Its address comes from local.json in the build ({"shreddy": ["http://…"]}), or is asked for once. */
const fetchJson = async (url, ms = 6000) => { const r = await fetch(url, { cache: "no-store", signal: AbortSignal.timeout(ms) }); if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.json(); };
async function findShreddy() {
  let saved = null; try { saved = localStorage.getItem("hx-shreddy"); } catch {}
  const built = await fetchJson("local.json").then((j) => [j.shreddy ?? []].flat(), () => []);
  const tried = [...new Set([saved, ...built].filter(Boolean))];
  for (;;) {
    for (const base of tried.splice(0)) try { const songs = await fetchJson(`${base}/shreddy/api/tone-presets`); try { localStorage.setItem("hx-shreddy", base); } catch {} return { base, songs }; } catch {}
    const typed = await promptDialog("Shreddy isn't answering", "Check that your Mac is on and Shreddy is running, or enter its address", saved ?? built[0] ?? "http://", 80);
    if (!typed) return null;
    tried.push(typed.replace(/\/+$/, "").replace(/\/shreddy$/, ""));
  }
}
async function pickSong(target) {
  const found = await findShreddy();
  if (!found) return;
  if (!found.songs.length) return dialog("No songs yet", `<p class="hint">Record a part in Shreddy and tap Make the preset. The song then shows up here.</p>`, "OK", { cancel: false });
  const rows = found.songs.map((s, i) => `<label class="song"><input type="radio" name="song" value="${i}" ${i ? "" : "checked"}><span><b>${esc(s.title)}</b><small>${esc(s.amps.map((a) => `${a.snapshot}: ${a.amp}${a.estimated ? " (estimate)" : ""}`).join(" · "))}</small></span></label>`).join("");
  if (!(await dialog("Load a song from Shreddy", `<div class="songs" role="radiogroup" aria-label="Song">${rows}</div>`, "Next"))) return;
  const song = found.songs[+document.querySelector("input[name=song]:checked").value];
  let file;
  try { file = await fetchJson(`${found.base}/shreddy/api/tone-presets/${encodeURIComponent(song.id)}`); } catch (e) { return toast(`Couldn't load ${song.title}: ${e.message}`); }
  return importHlx(file.data, target);
}
async function importHls(file) {
  const inner = await fromHls(file), sl = S.setlist, slName = S.setlists.find((x) => x.index === sl)?.name;
  const isBlank = (p) => !Object.keys(p.tone?.dsp0 ?? {}).some((k) => k.startsWith("block")) && !Object.keys(p.tone?.dsp1 ?? {}).some((k) => k.startsWith("block"));
  const rebuild = inner.presets.filter((p) => !p.meta?.helix_bridge_doc && !isBlank(p)).length;
  const mins = Math.ceil((rebuild * 15) / 60);
  if (!(await confirmDialog(`Replace ${slName}?`, `All 128 presets in ${slName} are overwritten by ${inner.meta?.name ?? "the file"}.${rebuild ? ` ${rebuild} of them come from HX Edit and are rebuilt one change at a time: about ${mins} minute${mins > 1 ? "s" : ""}.` : ""} This can't be undone; export the setlist first if you want a copy.`, "Replace setlist"))) return;
  const warnAll = [];
  await op("Importing the setlist", async () => {
    for (let i = 0; i < Math.min(128, inner.presets.length); i++) {
      const p = inner.presets[i], name = String(p.meta?.name ?? EMPTY).slice(0, 16);
      $("busyText").textContent = `${slotLabel(i)} ${name}…`;
      if (p.meta?.helix_bridge_doc) await S.s.writeStored(sl, i, name, unb64(p.meta.helix_bridge_doc));
      else if (isBlank(p) && name === EMPTY) { if (await S.s.readStored(sl, i)) await S.s.emptySlot(sl, i); }
      else { const { warn } = await rebuildInto(sl, i, p); warnAll.push(...warn.map((w) => `${slotLabel(i)} ${name}: ${w}`)); }
    }
    S.names = await S.s.presets(sl);
    await afterRebuild(sl, S.info.slot, S.info.name);
  });
  setDirty(false);
  await loadFirst(sl);
  toast(`Imported ${inner.meta?.name ?? "the setlist"}`);
  showWarnings("Setlist imported", warnAll);
}

const fileMenu = $("fileMenu");
$("fileBtn").onclick = (e) => { e.stopPropagation(); fileMenu.hidden = !fileMenu.hidden; $("fileBtn").setAttribute("aria-expanded", !fileMenu.hidden); };
document.addEventListener("click", (e) => { if (!fileMenu.contains(e.target)) { fileMenu.hidden = true; $("fileBtn").setAttribute("aria-expanded", "false"); } });
fileMenu.querySelectorAll("button").forEach((b) => b.onclick = () => {
  fileMenu.hidden = true;
  ({ "exp-setlist": exportSetlist, "exp-preset": () => exportPreset(S.info.setlist === S.setlist ? S.info.slot : 0), "exp-snap": () => exportSnapshot(active()),
     "imp-setlist": () => pickFile("setlist"), "imp-preset": () => pickFile("preset"), "shreddy": () => pickSong(), "imp-snap": () => pickFile("snap", active()) })[b.dataset.act]();
});

/* ---------------- menus, dialogs, toast, theme ---------------- */
function showCtx(items, x, y) {
  const m = $("ctx");
  m.innerHTML = items.map((it, n) => it === "-" ? "<hr>" : it.head ? `<h4>${esc(it.head)}</h4>`
    : `<button data-n="${n}" class="${it.danger ? "danger" : ""}" ${it.disabled ? "disabled" : ""}>${esc(it.label)}${it.key ? `<kbd>${it.key}</kbd>` : ""}</button>`).join("");
  m.hidden = false;
  m.style.left = Math.max(8, Math.min(x, innerWidth - m.offsetWidth - 8)) + "px";
  m.style.top = Math.max(8, Math.min(y, innerHeight - m.offsetHeight - 8)) + "px";
  m.querySelectorAll("button").forEach((b) => b.onclick = () => { m.hidden = true; items[+b.dataset.n].run(); });
}
document.addEventListener("click", (e) => { if (!$("ctx").contains(e.target)) $("ctx").hidden = true; });
addEventListener("keydown", (e) => {
  if (e.key === "Escape") { $("ctx").hidden = true; $("dialog").hidden = true; }
  const el = document.activeElement, cmd = e.metaKey || e.ctrlKey, key = e.key.toLowerCase();
  const pi = el?.classList.contains("item") ? +el.dataset.p : null, sk = el?.classList.contains("snap") ? +el.dataset.k : null;
  if (pi === null && sk === null) return;
  const empty = pi !== null && S.names[pi] === EMPTY;
  if (cmd && key === "c" && !empty) { e.preventDefault(); pi !== null ? clipPreset(pi, false) : clipSnap(sk, false); }
  else if (cmd && key === "x" && !empty) { e.preventDefault(); pi !== null ? clipPreset(pi, true) : clipSnap(sk, true); }
  else if (cmd && key === "v") { e.preventDefault(); pi !== null ? pastePreset(pi) : pasteSnap(sk); }
  else if ((e.key === "Backspace" || e.key === "Delete") && !empty) { e.preventDefault(); pi !== null ? deletePreset(pi) : sk > 0 && deleteSnap(sk); }
});

function dialog(title, body, okLabel, { cancel = true } = {}) {
  return new Promise((resolve) => {
    $("dlgTitle").textContent = title; $("dlgBody").innerHTML = body; $("dlgOk").textContent = okLabel; $("dialog").hidden = false;
    $("dlgCancel").hidden = !cancel;
    const done = (v) => { $("dialog").hidden = true; $("dlgOk").onclick = $("dlgCancel").onclick = null; resolve(v); };
    $("dlgOk").onclick = () => done(true); $("dlgCancel").onclick = () => done(false);
    const input = $("dlgBody").querySelector("input");
    if (input) { setTimeout(() => input.select(), 0); input.onkeydown = (e) => { if (e.key === "Enter") done(true); }; }
  });
}
const confirmDialog = (title, text, ok) => dialog(title, `<p class="hint">${esc(text)}</p>`, ok);
async function promptDialog(title, label, value, max) {
  const okd = await dialog(title, `<label>${esc(label)}<input id="dName" value="${esc(value)}" maxlength="${max}" style="padding:8px 10px;border-radius:10px;border:1px solid var(--line);background:var(--glass-strong);color:var(--fg);font:inherit"></label>`, "OK");
  return okd ? $("dName").value.trim() : null;
}
let toastTimer;
function toast(msg) { $("toast").textContent = msg; $("toast").hidden = false; clearTimeout(toastTimer); toastTimer = setTimeout(() => ($("toast").hidden = true), 3000); }

const SUN = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></svg>`;
const MOON = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z"/></svg>`;
const isDark = () => { const t = document.documentElement.dataset.theme; return t ? t === "dark" : matchMedia("(prefers-color-scheme: dark)").matches; };
function paintTheme() { $("themeBtn").innerHTML = isDark() ? SUN : MOON; $("themeBtn").setAttribute("aria-label", isDark() ? "Switch to light mode" : "Switch to dark mode"); }
$("themeBtn").onclick = () => { const t = isDark() ? "light" : "dark"; document.documentElement.dataset.theme = t; try { localStorage.setItem("hx-theme", t); } catch {} paintTheme(); if (S.doc) renderInspector(); };
try { const t = localStorage.getItem("hx-theme"); if (t) document.documentElement.dataset.theme = t; } catch {}
matchMedia("(prefers-color-scheme: dark)").addEventListener("change", paintTheme);
paintTheme(); paintUndo();

// Test hook for the browser tests (inspects state; changes nothing).
var level = initLevel({ S, active, valueIn, describe, toast, docChange, inSnapshot, checkBuild, op }, bridgeHost);
window.__hx = { S, describe, level, reloadDoc: () => reloadDoc(), readStored: (sl, i) => S.s.readStored(sl, i), ready: () => !!S.doc && !S.busy && !sending && !outbox.size };
connect();

// Show the bridge's firmware version on the status button's tooltip.
if (!new URLSearchParams(location.search).has("bridge")) fetch("/status.json", { cache: "no-store" }).then((r) => r.json()).then((j) => {
  const a = document.querySelector('a[href="/status.html"]');
  if (a && j.version) a.title = `Bridge status, light meanings and log (firmware ${j.version}, built ${j.built})`;
}).catch(() => {});
