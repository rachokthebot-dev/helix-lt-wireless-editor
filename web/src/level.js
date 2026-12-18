// The Level strip (loudness of USB 1/2 against a target), Record preset and aligning its snapshots.
// Shown only when the bridge has a /meter socket (the ESP32-P4 bridge); the S2 bridge has no audio.
import { meterSocket, LoudnessHistory, SetRecorder, ROLES, guessRole, GATE, HISTORY, integratedLufs, steadyClip } from "./loudness.js";
import { KIND, parsePreset, setIoBlob } from "./preset.js";
import { slotLabel, SNAPSHOT_SOURCE } from "./proto.js";

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const sgn = (v) => (v > 0 ? "+" : v < 0 ? "−" : "") + Math.abs(v).toFixed(1);
const cls = (d) => (Math.abs(d) <= 1 ? "ok" : Math.abs(d) <= 3 ? "warn" : "hot");
const clampDb = (v) => Math.max(-120, Math.min(20, Math.round(v * 10) / 10));
const LO = -40, HI = 0, pct = (v) => Math.max(0, Math.min(100, ((v - LO) / (HI - LO)) * 100));
const store = { get: (k, d) => { try { const v = localStorage.getItem("hx-lv-" + k); return v === null ? d : JSON.parse(v); } catch { return d; } },
  set: (k, v) => { try { localStorage.setItem("hx-lv-" + k, JSON.stringify(v)); } catch {} } };

const PAUSE = '<svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true"><rect x="2" y="1.5" width="3.4" height="11" rx="1" fill="currentColor"/><rect x="8.6" y="1.5" width="3.4" height="11" rx="1" fill="currentColor"/></svg>';
const PLAY = '<svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true"><path d="M3 1.8 L12 7 L3 12.2 Z" fill="currentColor"/></svg>';
const UP = '<svg width="11" height="11" viewBox="0 0 11 11" aria-hidden="true"><path d="M5.5 1.5 L10 8.5 H1 Z" fill="currentColor"/></svg>';
const DOWN = '<svg width="11" height="11" viewBox="0 0 11 11" aria-hidden="true"><path d="M5.5 9.5 L10 2.5 H1 Z" fill="currentColor"/></svg>';

const STRIP = `
<div class="lv-row">
  <div class="lv-ctl">
    <button class="lv-ib lv-play" id="lvPlay" type="button" aria-pressed="false" aria-label="Pause" title="Pause the meter (Space)">${PAUSE}</button>
    <button class="lv-ib" id="lvClear" type="button" aria-label="Clear" title="Clear the history and restart the average"><svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true"><path d="M2.5 4h9M5.5 4V2.5h3V4M4 4l.6 8h4.8L10 4" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg></button>
    <button class="lv-ib lv-fix" id="lvFix" type="button" aria-label="Match the target in this snapshot" disabled><svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true"><circle cx="7" cy="7" r="5.2" fill="none" stroke="currentColor" stroke-width="1.6"/><circle cx="7" cy="7" r="2" fill="currentColor"/><path d="M7 0.5v2M7 11.5v2M0.5 7h2M11.5 7h2" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg></button>
    <button class="lv-ib" id="lvGuideBtn" type="button" aria-expanded="false" aria-controls="lvGuide" aria-label="Suggested targets" title="Suggested targets for clean, rhythm and solo"><svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true"><circle cx="7" cy="7" r="6" fill="none" stroke="currentColor" stroke-width="1.5"/><path d="M7 6.2v4" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/><circle cx="7" cy="3.9" r="1" fill="currentColor"/></svg></button>
    <label class="lv-target" title="Target loudness, LUFS"><span class="lv-tw">Target</span> <input id="lvTgt" type="number" step="0.5" aria-label="Target LUFS"></label>
    <label class="lv-target" title="Moving-average window"><select id="lvWin" aria-label="Average over"><option value="30">3s</option><option value="50">5s</option><option value="100">10s</option></select></label>
  </div>
  <div class="lv-big"><b id="lvAvg">–</b><span id="lvState" class="lv-chip"></span></div>
  <div class="lv-meterwrap">
    <div class="lv-meter"><div class="lv-band" id="lvBand"></div><div class="lv-fill" id="lvFill"></div><div class="lv-tgt" id="lvTgtMark"></div><div class="lv-st" id="lvSt"></div></div>
    <div class="lv-minor"><span>M <b id="lvM">–</b></span><span>Pk <b id="lvP">–</b></span><span>Out <b id="lvOut">–</b></span></div>
  </div>
</div>
<div class="lv-guide" id="lvGuide" hidden>
  <div class="lv-gtext"><b>Suggested targets</b><span>Set rhythm first: it is the level the band and the front of house set their mix around. A direct feed at line level usually sits near −18 LUFS. Then place the others relative to it.</span></div>
  <div class="lv-roles" id="lvRoles"></div>
  <label class="lv-target">Rhythm at <input id="lvRef" type="number" step="0.5" aria-label="Rhythm level, LUFS"> LUFS</label>
</div>
<div class="lv-histwrap">
  <canvas class="lv-hist" id="lvHist" aria-label="Moving-average loudness over the last two minutes. Click a point to calibrate to it."></canvas>
  <span class="lv-cue" id="lvCue">Click the line where the playing sounded right to calibrate to that moment</span>
  <div class="lv-cal" id="lvCal" hidden>
    <span id="lvCalWhat"></span><b id="lvCalDo"></b>
    <button class="save" id="lvApply" type="button">All snapshots</button>
    <button class="btn" id="lvApplySnap" type="button"></button>
    <button class="lv-ib" id="lvCancel" type="button" aria-label="Cancel" title="Cancel">✕</button>
  </div>
</div>`;

const SHEET = `
<div class="lv-sheet glass" role="dialog" aria-modal="true" aria-labelledby="lvAlignTitle">
  <div class="lv-shead"><div><h2 id="lvAlignTitle">Align the snapshots</h2><p class="hint" id="lvAlignSum"></p></div>
    <button class="lv-ib" id="lvAlignClose" type="button" aria-label="Close" title="Close">✕</button></div>
  <div class="lv-refs">
    <label for="lvMode">Bring to</label>
    <select id="lvMode"><option value="roles">Targets by role</option><option value="match">As loud as snapshot…</option><option value="middle">The middle of these readings</option><option value="typed">One level for all</option></select>
    <span id="lvModeX"></span>
    <span id="lvOffs">Rhythm <input id="lvRefR" type="number" step="0.5" aria-label="Rhythm target, LUFS"> · Clean <input id="lvOffC" type="number" step="0.5" aria-label="Clean offset, LU"> · Solo <input id="lvOffS" type="number" step="0.5" aria-label="Solo offset, LU"> LU</span>
    <span class="lv-seg" role="group" aria-label="Show"><button type="button" id="lvShowL" aria-pressed="true">LUFS</button><button type="button" id="lvShowP" aria-pressed="false">Peak</button></span>
  </div>
  <div class="lv-twrap"><div class="lv-plot" id="lvPlot"></div><p class="lv-notyet" id="lvNotYet"></p></div>
  <div class="lv-histwrap" id="lvAChartWrap" hidden><canvas class="lv-hist lv-achart" id="lvAChart" aria-label="The recording. Click or drag in a snapshot's part of the chart to move its point."></canvas>
    <span class="lv-cue">Click or drag in a snapshot's part to move its point</span></div>
  <div class="lv-sfoot">
    <span class="hint lv-sum" id="lvAlignNote"></span>
    <span class="lv-legend"><span><i class="q"></i>too quiet</span><span><i class="l"></i>too loud</span><span><i class="a"></i>after Apply</span></span>
    <button class="btn" id="lvAlignCancel" type="button">Cancel</button>
    <button class="save" id="lvAlignApply" type="button"></button>
  </div>
</div>`;

/**
 * api: { S, active, valueIn, describe, toast, docChange, inSnapshot, checkBuild }
 */
export function initLevel(api, bridgeHost) {
  const { S } = api;
  const hist = new LoudnessHistory([30, 50, 100].includes(store.get("win", 100)) ? store.get("win", 100) : 100);
  let paused = false, picked = null, rec = null, seen = false, lastTaken = [];

  // ---------- what is playing, and the Output blocks that feed USB 1/2 ----------
  const snapName = (k) => S.doc?.snapshots[k]?.name || `Snapshot ${k + 1}`;
  const where = () => {
    if (!S.doc || !S.info) return null;
    const k = api.active();
    return { key: `${S.info.setlist}:${S.info.slot}:${k}`, setlist: S.info.setlist, slot: S.info.slot, preset: `${slotLabel(S.info.slot)} ${S.info.name}`, k, snap: snapName(k), snaps: S.doc.snapshots.map((_, i) => snapName(i)) };
  };
  const outs = () => (S.doc ? S.doc.slots.filter((x) => x.kind === KIND.output && (x.ioSelect === 1 || x.ioSelect === 10)) : []);
  const gainP = (o) => api.describe(o).params.find((p) => p.id === "gain");
  const outLevel = (k) => { const o = outs()[0]; return o ? api.valueIn(o, gainP(o), k) : null; };

  /** Moves the Output level of every USB 1/2 output: by `all` dB in every snapshot, or per snapshot [{k, d}]. */
  async function shiftLevels(changes, all) {
    for (const o of outs()) {
      const p = gainP(o), per = S.doc.controlled.has(`${o.number}:${p.index}`);
      if (all !== undefined && !per) { await S.s.setParam(o.number, p.index, clampDb(o.values[p.index] + all), true); continue; }
      const list = all !== undefined ? S.doc.snapshots.map((_, k) => ({ k, d: all })) : changes;
      const base = list.map((c) => ({ ...c, v: api.valueIn(o, p, c.k) }));
      if (!per) await S.s.setSnapshotControlled(o.number, p.index, true);
      for (const c of base) await api.inSnapshot(c.k, () => S.s.setParam(o.number, p.index, clampDb(c.v + c.d), true));
    }
  }

  // ---------- DOM ----------
  const sec = document.createElement("section");
  sec.className = "lv glass"; sec.id = "level"; sec.hidden = true;
  sec.setAttribute("aria-label", "Level: loudness of USB 1/2 from the Helix, after the Output block");
  sec.innerHTML = STRIP;
  $("inspector").after(sec);   // at the bottom, below the block settings
  const recBtn = document.createElement("button");
  recBtn.className = "lv-rec"; recBtn.id = "lvRec"; recBtn.type = "button"; recBtn.hidden = true; recBtn.setAttribute("aria-pressed", "false");
  recBtn.title = "Record this preset (R): play through its snapshots on the pedal, then align them at once";
  recBtn.innerHTML = `<i></i><span id="lvRecText">Record preset</span>`;
  $("save").before(recBtn);
  const scanBtn = document.createElement("button");
  scanBtn.className = "btn lv-scan"; scanBtn.id = "lvScan"; scanBtn.type = "button"; scanBtn.hidden = true;
  scanBtn.title = "Level this preset silently: the bridge plays your recorded guitar through each snapshot and measures it";
  scanBtn.innerHTML = `<span id="lvScanText">Level by reamp</span>`;
  sec.querySelector(".lv-ctl").append(scanBtn);   // with the other level controls, not in the header
  const scrim = document.createElement("div");
  scrim.className = "lv-scrim"; scrim.id = "lvScrim"; scrim.hidden = true; scrim.innerHTML = SHEET;
  document.body.append(scrim);

  $("lvTgt").value = store.get("tgt", -18); $("lvRef").value = store.get("ref", -18); $("lvWin").value = String(hist.win);
  $("lvRefR").value = store.get("ref", -18); $("lvOffC").value = store.get("offC", -1); $("lvOffS").value = store.get("offS", 3);
  const target = () => (Number.isFinite(+$("lvTgt").value) && $("lvTgt").value !== "" ? +$("lvTgt").value : -18);

  function paintTarget() {
    const t = target();
    $("lvTgtMark").style.left = `calc(${pct(t)}% - 1px)`;
    $("lvBand").style.left = pct(t - 1) + "%"; $("lvBand").style.width = pct(t + 1) - pct(t - 1) + "%";
  }
  $("lvTgt").addEventListener("input", () => { store.set("tgt", target()); paintTarget(); paintRoles(); if (picked) showCal(); paint(); });
  $("lvWin").onchange = () => { hist.win = +$("lvWin").value; store.set("win", hist.win); };

  // ---------- the live readings ----------
  function onReading(r) {
    if (!seen) { seen = true; sec.hidden = false; recBtn.hidden = false; scanBtn.hidden = false; paintGuitar(); }
    const w = where();
    if (paused) return;
    hist.push(r, w);
    if (rec && w && (w.setlist !== rec.setlist || w.slot !== rec.slot)) { stopRec("Another preset was loaded: recording stopped"); return; }
    if (rec) { rec.feed(hist.now, hist.full, w, r.p); paintRec(); }
    if (picked) { picked.i--; if (picked.i < 0) closeCal(); }
    paint();
  }
  meterSocket(`ws://${bridgeHost}/meter`, onReading, (on) => {
    if (!on && seen) $("lvState").textContent = "No signal from the bridge";
    if (on && seen) { resetChart(); api.checkBuild?.(); }
  });
  /** A fresh chart (on reconnecting); a recording carries on. Not while the Align sheet shows one. */
  function resetChart() {
    if (!scrim.hidden) return;
    hist.clear(); lastTaken = [];
    if (rec) recBase = rec.series.length;
    closeCal(); drawHist();
  }

  function paint() {
    const r = hist.last, a = hist.now, t = target();
    if (!r) { $("lvState").className = "lv-chip"; $("lvState").textContent = paused ? "Paused" : "Waiting for playing"; return; }
    $("lvFill").style.width = pct(r.m) + "%";
    $("lvSt").style.left = `calc(${pct(a ?? LO)}% - 1px)`;
    $("lvAvg").innerHTML = a == null ? "–<em>LUFS</em>" : `${a.toFixed(1)}<em>LUFS</em>`;
    const d = a == null ? 0 : a - t, st = $("lvState");
    if (paused) { st.className = "lv-chip"; st.textContent = "Paused"; }
    else {
      st.className = "lv-chip " + (a == null ? "" : cls(d));
      st.innerHTML = a == null ? "Waiting for playing" : Math.abs(d) <= 1 ? `On target<span class="u"> ${sgn(d)} LU</span>` : `${d < 0 ? DOWN : UP}${sgn(d)}<span class="u"> LU</span>`;
      st.title = a == null ? "" : `Average ${a.toFixed(1)} LUFS: ${Math.abs(d).toFixed(1)} LU ${d < 0 ? "under" : "over"} the target`;
    }
    const fix = $("lvFix"), k = S.doc ? api.active() : 0, noOut = !outs().length;
    fix.disabled = a == null || Math.abs(d) < 0.5 || noOut || !S.s;
    fix.title = noOut ? "No Output block feeds USB 1/2 in this preset" : fix.disabled ? "On target in this snapshot" : `Match the target in snapshot ${k + 1} (${sgn(-d)} dB on its Output level)`;
    $("lvM").textContent = r.m > GATE ? r.m.toFixed(1) : "–";
    $("lvP").textContent = r.p > -90 ? r.p.toFixed(1) : "–";
    $("lvP").className = r.p > -1 ? "hot" : "";
    const ol = S.doc ? outLevel(k) : null;
    $("lvOut").textContent = ol == null ? "–" : `${sgn(ol)} dB`;
    drawHist();
  }

  $("lvFix").onclick = () => {
    const a = hist.now; if (a == null) return;
    const d = target() - a, k = api.active();
    api.docChange(`Output level in ${snapName(k)}`, () => shiftLevels([{ k, d }])).then(() => api.toast(`Output level ${sgn(outLevel(k))} dB in ${snapName(k)}. Save to keep it.`)).catch(() => {});
  };

  // ---------- history: click a point to calibrate to it ----------
  const cv = $("lvHist");
  const yOf = (H, v) => { const lo = target() - 12, hi = target() + 6; return H - 18 - ((Math.max(lo, Math.min(hi, v)) - lo) / (hi - lo)) * (H - 50); };
  const liveX = (W, i) => W - (hist.avg.length - 1 - i) * (W / HISTORY);
  const mmss = (sec) => `${Math.floor(sec / 60)}:${String(Math.floor(sec % 60)).padStart(2, "0")}`;
  /**
   * A loudness chart: vals (one per 100 ms), marks [{i, preset, k, snap}] where the snapshot changed,
   * xOf(W, i) for the x of value i, ago (time back from now) or elapsed time, points [{i, v, dim}] to dot.
   */
  function drawChart(c, { vals, marks, xOf, ago, points = [], pick = null }) {
    const rc = c.getBoundingClientRect(); if (!rc.width) return;
    const dpr = Math.min(devicePixelRatio || 1, 2);
    c.width = rc.width * dpr; c.height = rc.height * dpr;
    const g = c.getContext("2d"); g.scale(dpr, dpr);
    const W = rc.width, H = rc.height, cs = getComputedStyle(document.documentElement), col = (n) => cs.getPropertyValue(n).trim(), t = target();
    g.fillStyle = col("--ok") + "26"; g.fillRect(0, yOf(H, t + 1), W, yOf(H, t - 1) - yOf(H, t + 1));
    g.strokeStyle = col("--ok"); g.setLineDash([4, 4]); g.beginPath(); g.moveTo(0, yOf(H, t)); g.lineTo(W, yOf(H, t)); g.stroke(); g.setLineDash([]);
    g.font = "11px ui-monospace, Menlo, monospace"; g.fillStyle = col("--muted"); g.fillText(`${t} LUFS`, 8, yOf(H, t) - 6);
    const fit = (s, w) => { if (g.measureText(s).width <= w) return s; while (s.length > 1 && g.measureText(s + "…").width > w) s = s.slice(0, -1); return s.length > 1 ? s + "…" : ""; };
    marks.forEach((m, j) => {
      const mx = Math.max(0, xOf(W, m.i)), next = marks[j + 1] ? xOf(W, marks[j + 1].i) : W, room = next - mx - 8;
      const presetChanged = j === 0 || marks[j - 1].preset !== m.preset;
      g.strokeStyle = col(presetChanged ? "--muted" : "--line"); g.lineWidth = 1; g.beginPath(); g.moveTo(mx, 0); g.lineTo(mx, H - 16); g.stroke();
      g.font = "600 11px -apple-system, system-ui, sans-serif"; g.fillStyle = col("--fg");
      if (presetChanged) g.fillText(fit(m.preset, room), mx + 4, 12);
      g.font = "11px -apple-system, system-ui, sans-serif"; g.fillStyle = col("--muted");
      g.fillText(fit(`${m.k + 1} ${m.snap}`, room), mx + 4, presetChanged ? 25 : 12);
    });
    g.font = "10.5px ui-monospace, Menlo, monospace"; g.fillStyle = col("--muted"); g.strokeStyle = col("--line");
    const total = ago ? HISTORY / 10 : Math.max(1, (vals.length - 1) / 10);
    const step = ago ? 30 : [5, 10, 15, 30, 60, 120, 300, 600].find((x) => total / x <= 7) || 900;
    for (let sec = 0; sec <= total + 1e-9; sec += step) {
      const tx = ago ? W - sec * 10 * (W / HISTORY) : xOf(W, sec * 10);
      const edgeR = ago ? sec === 0 : false, edgeL = ago ? sec === total : sec === 0;
      g.beginPath(); g.moveTo(tx, H - 16); g.lineTo(tx, H - 12); g.stroke();
      g.textAlign = edgeR ? "right" : edgeL ? "left" : "center";
      g.fillText(ago ? (sec === 0 ? "now" : "−" + mmss(sec)) : mmss(sec), edgeR ? tx - 2 : edgeL ? tx + 2 : tx, H - 2);
    }
    g.textAlign = "left";
    g.lineWidth = 2; g.strokeStyle = col("--cool"); g.beginPath(); let pen = false;
    vals.forEach((v, i) => { if (v == null) { pen = false; return; } const px = xOf(W, i), py = yOf(H, v); pen ? g.lineTo(px, py) : g.moveTo(px, py); pen = true; });
    g.stroke();
    // Record set: the point taken for each snapshot
    g.font = "600 10.5px ui-monospace, Menlo, monospace"; g.textAlign = "center";
    for (const p of points) {
      if (p.i < 0 || p.i >= vals.length) continue;
      const px = xOf(W, p.i), py = yOf(H, p.v);
      g.fillStyle = col(p.dim ? "--muted" : "--hot"); g.beginPath(); g.arc(px, py, 4.5, 0, 7); g.fill();
      g.strokeStyle = col("--panel"); g.lineWidth = 1.5; g.stroke();
      g.fillStyle = col(p.dim ? "--muted" : "--fg"); g.fillText(p.v.toFixed(1), Math.min(W - 18, Math.max(18, px)), Math.max(36, py - 9));
    }
    g.textAlign = "left";
    if (pick) {
      const px = xOf(W, pick.i), py = yOf(H, pick.v);
      g.fillStyle = col("--accent-fill"); g.beginPath(); g.arc(px, py, 6, 0, 7); g.fill();
      g.strokeStyle = col("--accent-fill"); g.beginPath(); g.moveTo(px, py); g.lineTo(px, yOf(H, t)); g.stroke();
    }
  }
  // dots on the live chart: the recording's series index -> history index
  let recBase = 0;
  const livePoints = () => (rec ? rec.rows() : lastTaken).map((e) => ({ i: hist.indexOf(e.at - recBase), v: e.peak, dim: e.on === false || e.role === "skip" }));
  function drawHist() { drawChart(cv, { vals: hist.avg, marks: hist.marks, xOf: liveX, ago: true, points: livePoints(), pick: picked }); }
  addEventListener("resize", drawHist);
  cv.addEventListener("click", (e) => {
    const rc = cv.getBoundingClientRect(), n = hist.avg.length;
    let i = Math.round(n - 1 - (rc.width - (e.clientX - rc.left)) / (rc.width / HISTORY));
    if (rec) return;   // recording: the chart is the recording's
    for (let k = 0; k < 40 && hist.avg[i] == null; k++) i += hist.avg[i - 1] != null ? -1 : 1;
    if (hist.avg[i] == null) return;
    const m = hist.markAt(i);
    if (!m) return;
    picked = { i, v: hist.avg[i], m };
    showCal(); drawHist();
  });
  function showCal() {
    const { m, v } = picked, d = target() - v, here = S.info && m.setlist === S.info.setlist && m.slot === S.info.slot;
    $("lvCal").hidden = false; $("lvCue").hidden = true;
    $("lvCalWhat").textContent = `${m.preset.split(" ")[0]} · ${m.k + 1} ${m.snap} · ${v.toFixed(1)} LUFS`;
    const on = Math.abs(d) < 0.3, ol = here ? outLevel(m.k) : null;
    $("lvCalDo").textContent = on ? "Already on target" : !here ? `${sgn(d)} dB · load ${m.preset.split(" ")[0]} to adjust` : `Out ${sgn(ol)} → ${sgn(clampDb(ol + d))} dB`;
    $("lvApply").hidden = $("lvApplySnap").hidden = on || !here || !outs().length;
    $("lvApplySnap").textContent = `Snapshot ${m.k + 1}`;
    $("lvApply").onclick = () => { closeCal(); api.docChange("Output level in every snapshot", () => shiftLevels(null, d)).then(() => api.toast(`Output level moved ${sgn(d)} dB in every snapshot. Save to keep it.`)).catch(() => {}); };
    $("lvApplySnap").onclick = () => { const k = m.k; closeCal(); api.docChange(`Output level in ${snapName(k)}`, () => shiftLevels([{ k, d }])).then(() => api.toast(`Output level ${sgn(outLevel(k))} dB in ${snapName(k)}. Save to keep it.`)).catch(() => {}); };
  }
  function closeCal() { picked = null; $("lvCal").hidden = true; $("lvCue").hidden = false; drawHist(); }
  $("lvCancel").onclick = closeCal;

  // ---------- pause, clear ----------
  function setPaused(p) {
    paused = p;
    $("lvPlay").setAttribute("aria-pressed", p); $("lvPlay").innerHTML = p ? PLAY : PAUSE;
    $("lvPlay").title = p ? "Resume the meter (Space)" : "Pause the meter (Space)"; $("lvPlay").setAttribute("aria-label", p ? "Resume" : "Pause");
    sec.classList.toggle("paused", p);
    $("lvCue").textContent = p ? "Paused · click the line to calibrate to that moment" : "Click the line where the playing sounded right to calibrate to that moment";
    paint();
  }
  $("lvPlay").onclick = () => setPaused(!paused);
  $("lvClear").onclick = () => { hist.clear(); lastTaken = []; if (rec) recBase = rec.series.length; closeCal(); drawHist(); api.toast("Level history cleared"); };
  const typing = () => /INPUT|SELECT|TEXTAREA|BUTTON/.test(document.activeElement?.tagName) || !$("dialog").hidden || !scrim.hidden;
  addEventListener("keydown", (e) => {
    if (!seen || e.metaKey || e.ctrlKey || e.altKey || typing()) return;
    if (e.code === "Space") { e.preventDefault(); setPaused(!paused); }
    else if (e.key.toLowerCase() === "r") toggleRec();
  });

  // ---------- suggested targets ----------
  const ref = () => (Number.isFinite(+$("lvRef").value) ? +$("lvRef").value : -18);
  function paintRoles() {
    $("lvRoles").innerHTML = ROLES.map((r) => { const v = ref() + r.off; return `<button class="lv-role" type="button" data-off="${r.off}" aria-pressed="${Math.abs(target() - v) < 0.01}" title="${r.why}"><b>${r.name}</b><span>${v.toFixed(1)} LUFS</span><small>${r.off === 0 ? "reference" : (r.off > 0 ? "+" : "") + r.off + " LU"}</small></button>`; }).join("");
    document.querySelectorAll(".lv-role").forEach((b) => b.onclick = () => { $("lvTgt").value = (ref() + +b.dataset.off).toFixed(1); $("lvTgt").dispatchEvent(new Event("input")); });
  }
  $("lvRef").addEventListener("input", () => { store.set("ref", ref()); $("lvRefR").value = ref(); paintRoles(); });
  // ---------- level by reamp (silent): play a recorded guitar through each snapshot over USB ----------
  const USB78_IN = 16, USB12_OUT = 10;     // Input From / Output To values on the LT
  const g = document.createElement("div"); g.className = "lv-gtext lv-guitar";
  g.innerHTML = `<b>Guitar for Level by reamp</b><span id="lvGuitar"></span><span class="lv-gpick"><button class="btn" id="lvGuitarRec" type="button">Record guitar (10 s)</button>
    <select id="lvGuitarPick" aria-label="Use a saved recording" hidden><option value="">or use a saved recording…</option></select></span>`;
  $("lvGuide").append(g);
  const b64 = { enc: (f) => { const u = new Uint8Array(f.buffer, f.byteOffset, f.byteLength); let t = ""; for (let i = 0; i < u.length; i += 0x8000) t += String.fromCharCode(...u.subarray(i, i + 0x8000)); return btoa(t); },
    dec: (t) => { const u = Uint8Array.from(atob(t), (c) => c.charCodeAt(0)); return new Float32Array(u.buffer); } };
  const guitar = () => { const v = store.get("guitar", null); return v && { ...v, clip: b64.dec(v.clip) }; };
  function paintGuitar() {
    const v = store.get("guitar", null);
    $("lvGuitar").textContent = v ? `${v.name} · ${v.lufs.toFixed(1)} LUFS · recorded ${new Date(v.at).toLocaleDateString()}` : "None yet: record 10 s of typical playing on the guitar you gig with.";
  }
  const http = (path, body) => fetch(`http://${bridgeHost}${path}`, { method: "POST", body }).then(async (r) => {
    if (!r.ok) throw new Error((await r.text()).trim() || `HTTP ${r.status}`); return new Float32Array(await r.arrayBuffer()); });
  // Saved recordings packed into the editor's build (web/tools/di-clips.py): 3 s of chords or notes per guitar.
  fetch("di.json", { cache: "no-store" }).then((r) => (r.ok ? r.json() : [])).then((list) => {
    if (!list.length) return;
    $("lvGuitarPick").innerHTML += list.map((d) => `<option value="${esc(d.file)}" data-name="${esc(`${d.name} · ${d.take}`)}" data-lufs="${d.lufs}">${esc(d.name)} · ${esc(d.take)}</option>`).join("");
    $("lvGuitarPick").hidden = false;
  }).catch(() => {});
  $("lvGuitarPick").onchange = async (e) => {
    const o = e.target.selectedOptions[0]; if (!o?.value) return;
    try {
      const r = await fetch(o.value); if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const clip = new Float32Array(await r.arrayBuffer());
      store.set("guitar", { name: o.dataset.name, at: Date.now(), lufs: +o.dataset.lufs, clip: b64.enc(clip) });
      paintGuitar(); api.toast(`Level by reamp will use ${o.dataset.name}`);
    } catch (err) { api.toast(`Could not load ${o.dataset.name}: ${err.message}`); }
    e.target.value = "";
  };
  $("lvGuitarRec").onclick = async () => {
    const name = prompt("Name this guitar (for example Strat · bridge HB)", store.get("guitar", null)?.name || "");
    if (name === null) return;
    api.toast("Play now for 10 seconds: chords and single notes at your usual strength");
    try {
      const take = await http("/reamp?rec=7&seconds=10&tail=0", new Uint8Array(0));
      const clip = steadyClip(take, 48000, 3);
      if (!clip) { api.toast("Not enough steady playing came in. Is the guitar plugged into the Helix's guitar input?"); return; }
      store.set("guitar", { name: name || "Guitar", at: Date.now(), lufs: integratedLufs(clip), clip: b64.enc(clip) });
      paintGuitar(); api.toast(`Saved 3 s of ${name || "your guitar"} for Level by reamp`);
    } catch (e) { api.toast(`Recording failed: ${e.message}`); }
  };
  // The routing change lives in the edit buffer only. Its original values are kept here until put back, so an
  // interrupted scan (closed tab, lost Wi-Fi) is undone on the next connect.
  async function restoreRouting() {
    const p = store.get("scanRestore", null);
    if (!p || !S.s || !S.info) return;
    store.set("scanRestore", null);
    if (p.setlist !== S.info.setlist || p.slot !== S.info.slot) return;   // another preset was loaded: the edit buffer is gone
    const orig = Uint8Array.from(atob(p.doc), (c) => c.charCodeAt(0));
    await S.s.writeCurrent(orig, (x) => sameIo(x, orig));
    api.toast("Routing restored after an interrupted Level by reamp");
  }
  const ioOf = (b) => JSON.stringify(parsePreset(b).slots.filter((x) => x.ioSelect !== undefined).map((x) => [x.number, x.ioSelect]));
  const sameIo = (a, b) => ioOf(a) === ioOf(b);
  let scanning = false;
  async function scan() {
    const gtr = guitar();
    if (!gtr) { $("lvGuide").hidden = false; $("lvGuideBtn").setAttribute("aria-expanded", true); api.toast("Record your guitar first (Suggested targets → Record guitar)"); return; }
    if (!S.info || !S.doc) return;
    const guard = levelGuard(); if (guard) { api.toast(guard); return; }
    const used = S.doc.snapshots.map((x, k) => ({ k, name: x.name })).filter((x) => !/^snapshot \d+$/i.test((x.name || "").trim()));
    const snaps = used.length ? used : [{ k: api.active(), name: snapName(api.active()) }];
    const io = S.doc.slots.filter((x) => (x.kind === KIND.input && x.ioSelect) || (x.kind === KIND.output && x.ioSelect === 1)).map((x) => [x.number, x.kind === KIND.output]);
    const preset = `${slotLabel(S.info.slot)} ${S.info.name}`, t0 = Date.now(), rows = [];
    api.toast(`Level by reamp: ${snaps.length} snapshot${snaps.length === 1 ? "" : "s"}, about ${Math.max(1, Math.round(snaps.length * 15 / 60))} min. The speakers stay silent.`);
    scanning = true; scanBtn.setAttribute("aria-pressed", "true");
    let orig = null;
    const say = (t) => { $("lvScanText").textContent = t; const b = $("busyText"); if (b) b.textContent = t; };
    // As one app operation: the editor's background poll waits, so the active snapshot can't drift under the scan.
    // The background poll pauses during an app operation, but it is what keeps the editor session alive: a reamp
    // takes seconds, so send the keep-alives ourselves while the scan runs.
    let alive = null;
    try { await api.op("Level by reamp", async () => { alive = setInterval(() => { S.s?.poll().catch(() => {}); }, 1000); try {
      // The routing is changed by writing the whole document with the two values edited, and put back by writing
      // the original: opcode 42 would drop the blocks' snapshot-controlled settings (per-snapshot Output levels).
      orig = await S.s.readCurrent();
      store.set("scanRestore", { setlist: S.info.setlist, slot: S.info.slot, doc: b64.enc(orig) });
      let scanDoc = orig;
      for (const [n, out] of io) scanDoc = setIoBlob(scanDoc, n, out ? USB12_OUT : USB78_IN);
      await S.s.writeCurrent(scanDoc, (x) => sameIo(x, scanDoc));
      for (const [j, sn] of snaps.entries()) {
        say(`Level by reamp: ${j + 1}/${snaps.length} · ${sn.name}`);
        const reads = []; let pk = -120;
        await S.s.selectSnapshot(sn.k);
        for (let r = 0; r < 2; r++) {
          const y = await http("/reamp?out=7&rec=1&tail=300", gtr.clip);
          const z = y.subarray(Math.round(0.05 * 48000)), v = integratedLufs(z);
          if (v !== null) reads.push(v);
          let m = 0; for (const x of z) m = Math.max(m, Math.abs(x)); pk = Math.max(pk, 20 * Math.log10(m + 1e-9));
        }
        if (!reads.length) throw new Error(`no signal came back in ${sn.name}: is a block muting it?`);
        reads.sort((a, b) => a - b);
        rows.push({ key: `${S.info.setlist}:${S.info.slot}:${sn.k}`, setlist: S.info.setlist, slot: S.info.slot, preset, k: sn.k, snap: sn.name, peak: reads[Math.floor((reads.length - 1) / 2)], pk, at: 0 });
      }
    } finally {
      try { if (orig) { await S.s.writeCurrent(orig, (x) => sameIo(x, orig)); store.set("scanRestore", null); } }
      catch (e) { api.toast(`Could not put the routing back (${e.message}); it will be restored on the next connect`); }
    } }); } catch (e) { api.toast(`Level by reamp stopped: ${e.message}`); }
    finally { clearInterval(alive); scanning = false; scanBtn.setAttribute("aria-pressed", "false"); $("lvScanText").textContent = "Level by reamp"; }
    if (rows.length) openAlign(rows, Date.now() - t0, null, `measured silently with ${gtr.name}`);
  }
  scanBtn.onclick = () => { if (!scanning && !rec) scan(); };

  $("lvGuideBtn").onclick = () => { const open = $("lvGuide").hidden; $("lvGuide").hidden = !open; $("lvGuideBtn").setAttribute("aria-expanded", open); paintRoles(); drawHist(); };

  // ---------- record the set ----------
  function toggleRec() { rec ? stopRec() : startRec(); }
  recBtn.onclick = toggleRec;
  function startRec() {
    // a clean chart: the recording's points are the only ones on it
    hist.clear(); closeCal(); lastTaken = []; recBase = 0;
    if (paused) setPaused(false);
    if (!S.info) return;
    rec = new SetRecorder();
    rec.setlist = S.info.setlist; rec.slot = S.info.slot;
    recBtn.setAttribute("aria-pressed", "true");
    api.toast(`Recording ${slotLabel(S.info.slot)} ${S.info.name}. Play through its snapshots on the pedal.`);
    paintRec();
  }
  function paintRec() {
    const s = Math.floor(rec.ms / 1000);
    $("lvRecText").textContent = `Stop · ${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")} · ${rec.rows().length} snapshot${rec.rows().length === 1 ? "" : "s"}`;
  }
  function stopRec(why) {
    const r = rec; rec = null;
    if (why) api.toast(why);
    recBtn.setAttribute("aria-pressed", "false"); $("lvRecText").textContent = "Record preset";
    setPaused(true);   // the chart stops rolling: it shows the recording until the meter is resumed
    const rows = r.rows();
    lastTaken = rows; drawHist();
    if (!rows.length) { api.toast(why ? `${why}. Nothing was long enough to use.` : "Nothing recorded: play each snapshot for a few seconds longer than the average window"); return; }
    openAlign(rows, r.ms, { series: r.series, marks: r.marks, markAt: (i) => r.markAt(i) }, "your playing");
    lastTaken = alignRows;   // moving a point in the sheet moves it on the strip too
  }

  // ---------- the Align sheet: a dot per snapshot on one LUFS axis (after HX Edit Unbound's Levels screen) ----------
  let alignRows = [], mode = "roles", matchK = null, typed = -18, sel = null;
  const offs = () => ({ ref: +$("lvRefR").value || -18, clean: +$("lvOffC").value || 0, solo: +$("lvOffS").value || 0 });
  const roleTarget = (role) => { const t = offs(); return t.ref + (role === "clean" ? t.clean : role === "solo" ? t.solo : 0); };
  const live = (r) => r.on && r.role !== "skip";
  function targetOf(r) {
    if (mode === "match") return (alignRows.find((x) => x.k === matchK) || r).peak;
    if (mode === "middle") { const vs = alignRows.filter(live).map((x) => x.peak).sort((a, b) => a - b); return vs.length ? vs[Math.floor(vs.length / 2)] : r.peak; }
    if (mode === "typed") return typed;
    return roleTarget(r.role);
  }
  // the change, held at ±12 dB and wherever the snapshot's sample peak would pass −1 dBFS
  function change(r) {
    let d = targetOf(r) - r.peak, why = "";
    if (d > 12) { d = 12; why = "held at +12 dB"; }
    if (d < -12) { d = -12; why = "held at −12 dB"; }
    if (typeof r.pk === "number" && r.pk + d > -1) { d = Math.min(d, -1 - r.pk); why = "held: peak would pass −1 dBFS"; }
    return { d, why };
  }
  const lastKey = (r) => `last:${r.setlist}:${r.slot}`;
  // the recording's chart in the sheet: click or drag in a snapshot's part to move its point
  let recData = null;
  const ac = $("lvAChart");
  const alignX = (W, i) => (recData.series.length > 1 ? (i / (recData.series.length - 1)) * W : 0);
  function drawAlignChart() {
    if (!recData) return;
    drawChart(ac, { vals: recData.series, marks: recData.marks, xOf: alignX, ago: false, points: alignRows.map((r) => ({ i: r.at, v: r.peak, dim: !live(r) })) });
  }
  function movePoint(e) {
    const rc = ac.getBoundingClientRect(), n = recData.series.length;
    const i = Math.max(0, Math.min(n - 1, Math.round(((e.clientX - rc.left) / rc.width) * (n - 1))));
    const m = recData.markAt(i), row = m && alignRows.find((r) => r.key === m.key), v = recData.series[i];
    if (!row || v == null || !(v > GATE)) return;
    row.peak = v; row.at = i; sel = row.k;
    paintAlign(); drawHist();
  }
  ac.addEventListener("pointerdown", (e) => { if (!recData) return; ac.setPointerCapture(e.pointerId); movePoint(e); });
  ac.addEventListener("pointermove", (e) => { if (recData && ac.hasPointerCapture(e.pointerId)) movePoint(e); });
  addEventListener("resize", drawAlignChart);

  function openAlign(rows, ms, data = null, how = "playing") {
    recData = data; mode = $("lvMode").value = "roles"; sel = null;
    $("lvAChartWrap").hidden = !data;
    alignRows = rows.map((x) => ({ pk: null, ...x, role: guessRole(x.snap), on: true }));
    matchK = alignRows[0]?.k ?? null; alignRows.how = how;
    const s = Math.round(ms / 1000), last = store.get(lastKey(alignRows[0]), null);
    $("lvAlignTitle").innerHTML = `<small>${esc(rows[0].preset.split(" ")[0])}</small> ${esc(rows[0].preset.split(" ").slice(1).join(" "))}`;
    $("lvAlignSum").textContent = `${data ? `Recorded ${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")} · ` : ""}${rows.length} snapshot${rows.length === 1 ? "" : "s"} · ${how}`
      + (last ? ` · last leveled ${new Date(last.at).toLocaleDateString()} with ${last.how}` : "");
    scrim.hidden = false; paintAlign();
  }
  function paintAlign() {
    $("lvOffs").hidden = mode !== "roles";
    $("lvModeX").innerHTML = mode === "match" ? `<select id="lvMatchK" aria-label="Snapshot to match">${alignRows.map((r) => `<option value="${r.k}" ${r.k === matchK ? "selected" : ""}>${r.k + 1} ${esc(r.snap)} (${r.peak.toFixed(1)})</option>`).join("")}</select>`
      : mode === "typed" ? `<input id="lvTyped" type="number" step="0.5" value="${typed}" aria-label="Level, LUFS"> LUFS` : "";
    if ($("lvMatchK")) $("lvMatchK").onchange = (e) => { matchK = +e.target.value; paintAlign(); };
    if ($("lvTyped")) $("lvTyped").onchange = (e) => { typed = Number.isFinite(+e.target.value) ? +e.target.value : -18; paintAlign(); };
    // snapshots with the same role and target that measure within 0.3 LU are one sound
    const groups = [];
    for (const r of alignRows) {
      const g = groups.find((g) => g[0].role === r.role && live(g[0]) === live(r) && Math.abs(g[0].peak - r.peak) < 0.3 && Math.abs(targetOf(g[0]) - targetOf(r)) < 0.01);
      g ? g.push(r) : groups.push([r]);
    }
    const vals = alignRows.flatMap((r) => [r.peak, targetOf(r), r.peak + change(r).d]);
    const lo = Math.floor((Math.min(...vals) - 2) / 4) * 4, hi = Math.max(lo + 12, Math.ceil((Math.max(...vals) + 2) / 4) * 4);
    const X = (v) => ((Math.max(lo, Math.min(hi, v)) - lo) / (hi - lo)) * 100, ticks = [];
    for (let t = lo; t <= hi; t += 4) ticks.push(t);
    const showPeak = $("lvShowP").getAttribute("aria-pressed") === "true";
    let html = `<div class="lv-axis"><span class="h">Snapshot</span><span class="h">Role</span><div class="scale wide">${ticks.map((t) => `<span style="left:${X(t)}%">${t}</span>`).join("")}</div><span class="h r wide">${showPeak ? "Peak" : "LUFS"}</span><span class="h r">Output level</span></div>`;
    let n = 0;
    for (const g of groups) {
      const r = g[0], on = live(r), t = targetOf(r), { d, why } = change(r);
      const cls = !on || Math.abs(d) < 0.3 ? "t" : d > 0 ? "q" : "l";
      if (on && Math.abs(d) >= 0.3) n += g.length;
      const name = g.length > 1 ? `<b>${g.map((x) => x.k + 1).join(", ")}</b><span>${g.map((x) => esc(x.snap)).join(", ")}</span><em>sound alike</em>` : `<b>${r.k + 1}</b><span>${esc(r.snap)}</span>`;
      const a = X(r.peak), b = X(r.peak + d), now = outLevel(r.k);
      const chg = !on ? `<span class="on">unchanged</span>` : Math.abs(d) < 0.3 ? `<span class="on">on target</span>`
        : `<b class="${d > 0 ? "up" : "down"}">${sgn(d)} dB</b>${typeof now === "number" ? `<small>→ ${sgn(now + d)}</small>` : ""}`;
      html += `<div class="lv-prow ${on ? "" : "off"} ${g.some((x) => x.k === sel) ? "sel" : ""}" data-k="${r.k}">
        <div class="name">${name}</div>
        <div class="lv-prole"><select data-k="${r.k}" aria-label="Role of ${esc(r.snap)}">${["clean", "rhythm", "solo", "skip"].map((o) => `<option value="${o}" ${o === r.role ? "selected" : ""}>${o === "skip" ? "Leave alone" : o[0].toUpperCase() + o.slice(1)}</option>`).join("")}</select></div>
        <div class="lv-ptrack ${cls}">${ticks.map((v) => `<i class="lv-pg" style="left:${X(v)}%"></i>`).join("")}<i class="lv-pr"></i>
          ${on ? `<i class="lv-pt" style="left:${X(t)}%" title="Target ${t.toFixed(1)} LUFS"></i><i class="lv-pl" style="left:${Math.min(a, b)}%;width:${Math.abs(b - a)}%"></i><i class="lv-pd after" style="left:${b}%" title="After Apply ${(r.peak + d).toFixed(1)} LUFS"></i>` : ""}
          <i class="lv-pd now" style="left:${a}%" title="Measured ${r.peak.toFixed(1)} LUFS"></i></div>
        <div class="num wide">${showPeak ? (typeof r.pk === "number" ? r.pk.toFixed(1) : "–") : r.peak.toFixed(1)}</div>
        <div class="chg">${chg}${why && on ? `<span class="held">${why}</span>` : ""}</div></div>`;
    }
    $("lvPlot").innerHTML = html;
    $("lvPlot").querySelectorAll("select[data-k]").forEach((el) => el.onchange = () => {
      const g = groups.find((g) => g[0].k === +el.dataset.k); g.forEach((r) => (r.role = el.value)); paintAlign();
    });
    $("lvPlot").querySelectorAll(".lv-prow").forEach((el) => el.onmouseenter = () => { sel = +el.dataset.k; drawAlignChart(); });
    const same = S.info && alignRows[0] && alignRows[0].setlist === S.info.setlist && alignRows[0].slot === S.info.slot;
    const seen = new Set(alignRows.map((r) => r.k));
    const missing = same && S.doc ? S.doc.snapshots.map((x, k) => (seen.has(k) || /^snapshot \d+$/i.test((x.name || "").trim()) ? null : `${k + 1} ${esc(x.name)}`)).filter(Boolean) : [];
    $("lvNotYet").innerHTML = missing.length ? `Not measured: <b>${missing.join(", ")}</b>. Their Output levels stay as they are.` : "";
    $("lvAlignNote").textContent = `${groups.length} different sound${groups.length === 1 ? "" : "s"} in ${alignRows.length} snapshot${alignRows.length === 1 ? "" : "s"}. Nothing changes on the Helix until you Apply; Undo puts it back.`;
    $("lvAlignApply").textContent = n ? `Apply ${n} change${n === 1 ? "" : "s"}` : "Nothing to change";
    $("lvAlignApply").disabled = !n;
    drawAlignChart();
  }
  $("lvMode").onchange = (e) => { mode = e.target.value; paintAlign(); };
  [["lvShowL", "lvShowP"], ["lvShowP", "lvShowL"]].forEach(([on, off]) => $(on).onclick = () => { $(on).setAttribute("aria-pressed", "true"); $(off).setAttribute("aria-pressed", "false"); paintAlign(); });
  [["lvRefR", "ref"], ["lvOffC", "offC"], ["lvOffS", "offS"]].forEach(([id, k]) => $(id).addEventListener("input", () => { store.set(k, +$(id).value); paintAlign(); }));
  $("lvAlignClose").onclick = $("lvAlignCancel").onclick = () => { scrim.hidden = true; };
  $("lvAlignApply").onclick = async () => {
    const r0 = alignRows[0];
    // check setlist, slot and name before changing anything
    if (!S.info || r0.setlist !== S.info.setlist || r0.slot !== S.info.slot || r0.preset !== `${slotLabel(S.info.slot)} ${S.info.name}`) { api.toast(`Load ${r0.preset} to apply this`); return; }
    const why = levelGuard(); if (why) { api.toast(why); return; }
    const snaps = alignRows.filter(live).map((r) => ({ k: r.k, d: change(r).d })).filter((c) => Math.abs(c.d) >= 0.3);
    if (!snaps.length) return;
    // the same change everywhere keeps the preset's own balance: move the global level
    const all = snaps.length === alignRows.length && snaps.every((c) => Math.abs(c.d - snaps[0].d) < 0.05);
    scrim.hidden = true;
    try {
      await api.docChange("Output levels", () => shiftLevels(snaps, all ? snaps[0].d : undefined));
      store.set(lastKey(r0), { at: Date.now(), how: alignRows.how });
      api.toast(`Output levels set for ${snaps.length} snapshot${snaps.length === 1 ? "" : "s"}. Save to keep them.`);
    } catch {}
  };
  // Presets where leveling by the Output block would be wrong or would not stick.
  function levelGuard() {
    const o = outs();
    if (!o.length) return "No Output block feeds USB 1/2 in this preset";
    // several outputs (both DSPs to Multi) are fine: they all move by the same amount
    for (const x of o) {
      const g = gainP(x), src = g && S.doc.assigned?.get(`${x.number}:${g.index}`);
      if (src !== undefined && src !== SNAPSHOT_SOURCE) return "This preset's Output level is on a pedal, footswitch or MIDI controller: leveling would fight it";
    }
    return null;
  }

  paintTarget(); paintRoles();
  setPaused(true);   // nothing is logged until the meter is started
  // test hook: open the Align sheet with given rows (the browser test has no guitar to record)
  return { hist, get rec() { return rec; }, setPaused, openAlign, reset: () => { resetChart(); restoreRouting().catch(() => {}); }, scan };
}
