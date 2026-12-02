// The Level strip (loudness of USB 1/2 against a target), Record preset and aligning its snapshots.
// Shown only when the bridge has a /meter socket (the ESP32-P4 bridge); the S2 bridge has no audio.
import { meterSocket, LoudnessHistory, SetRecorder, ROLES, guessRole, plan, GATE, HISTORY } from "./loudness.js";
import { KIND } from "./preset.js";
import { slotLabel } from "./proto.js";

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
    <label class="lv-target">Rhythm <input id="lvRefR" type="number" step="0.5"> LUFS</label>
    <label class="lv-target">Clean <input id="lvOffC" type="number" step="0.5"> LU</label>
    <label class="lv-target">Solo <input id="lvOffS" type="number" step="0.5"> LU</label>
    <span class="hint">Roles are guessed from snapshot names. Change any that are wrong.</span>
  </div>
  <div class="lv-twrap"><table class="lv-align"><thead><tr><th></th><th>Snapshot</th><th>Role</th><th class="num">Max avg</th><th class="num">Target</th><th class="num">Change</th></tr></thead><tbody id="lvAlignRows"></tbody></table></div>
  <div class="lv-histwrap" id="lvAChartWrap" hidden><canvas class="lv-hist lv-achart" id="lvAChart" aria-label="The recording. Click or drag in a snapshot's part of the chart to move its point."></canvas>
    <span class="lv-cue">Click or drag in a snapshot's part to move its point</span></div>
  <div class="lv-sfoot">
    <span class="hint">The Output levels change on the Helix now; Undo works, and Save keeps them.</span><span class="spacer"></span>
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
    if (!seen) { seen = true; sec.hidden = false; recBtn.hidden = false; }
    const w = where();
    if (paused) return;
    hist.push(r, w);
    if (rec && w && (w.setlist !== rec.setlist || w.slot !== rec.slot)) { stopRec("Another preset was loaded: recording stopped"); return; }
    if (rec) { rec.feed(hist.now, hist.full, w); paintRec(); }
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
    openAlign(rows, r.ms, { series: r.series, marks: r.marks, markAt: (i) => r.markAt(i) });
    lastTaken = alignRows;   // moving a point in the sheet moves it on the strip too
  }

  let alignRows = [];
  const offs = () => ({ ref: +$("lvRefR").value || -18, clean: +$("lvOffC").value || 0, solo: +$("lvOffS").value || 0 });
  const roleTarget = (role) => { const t = offs(); return t.ref + (role === "clean" ? t.clean : role === "solo" ? t.solo : 0); };
  // the recording's chart in the sheet: click or drag in a snapshot's part to move its point
  let recData = null;
  const ac = $("lvAChart");
  const alignX = (W, i) => (recData.series.length > 1 ? (i / (recData.series.length - 1)) * W : 0);
  function drawAlignChart() {
    if (!recData) return;
    drawChart(ac, { vals: recData.series, marks: recData.marks, xOf: alignX, ago: false, points: alignRows.map((r) => ({ i: r.at, v: r.peak, dim: !r.on || r.role === "skip" })) });
  }
  function movePoint(e) {
    const rc = ac.getBoundingClientRect(), n = recData.series.length;
    const i = Math.max(0, Math.min(n - 1, Math.round(((e.clientX - rc.left) / rc.width) * (n - 1))));
    const m = recData.markAt(i), row = m && alignRows.find((r) => r.key === m.key), v = recData.series[i];
    if (!row || v == null || !(v > GATE)) return;
    row.peak = v; row.at = i;
    paintAlign(); drawHist();
  }
  ac.addEventListener("pointerdown", (e) => { if (!recData) return; ac.setPointerCapture(e.pointerId); movePoint(e); });
  ac.addEventListener("pointermove", (e) => { if (recData && ac.hasPointerCapture(e.pointerId)) movePoint(e); });
  addEventListener("resize", drawAlignChart);

  function openAlign(rows, ms, data = null) {
    recData = data;
    $("lvAChartWrap").hidden = !data;
    alignRows = rows.map((x) => ({ ...x, role: guessRole(x.snap), on: true }));
    const s = Math.round(ms / 1000);
    $("lvAlignSum").textContent = `${rows[0].preset} · ${rows.length} snapshot${rows.length === 1 ? "" : "s"} · ${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")} recorded · highest moving average per snapshot, 1 s before each switch left out`;
    $("lvAlignApply").disabled = false;
    scrim.hidden = false; paintAlign();
  }
  function paintAlign() {
    let html = "", last = "";
    for (const [j, r] of alignRows.entries()) {
      const pk = `${r.setlist}:${r.slot}`;
      if (pk !== last) { const [lbl, ...nm] = r.preset.split(" "); html += `<tr class="pre"><td colspan="6"><small>${esc(lbl)}</small>${esc(nm.join(" "))}</td></tr>`; last = pk; }
      const skip = r.role === "skip" || !r.on, t = roleTarget(r.role), d = t - r.peak;
      const chg = skip ? `<span class="hint">unchanged</span>` : `<b class="lv-chg ${Math.abs(d) < 0.3 ? "same" : d > 0 ? "up" : "down"}">${Math.abs(d) < 0.3 ? "±0" : sgn(d)} dB</b>`;
      html += `<tr class="${skip ? "off" : ""}"><td><input type="checkbox" data-j="${j}" class="lv-inc" ${r.on ? "checked" : ""} aria-label="Include ${esc(r.snap)}"></td>
        <td>${r.k + 1} · ${esc(r.snap)}</td>
        <td><select data-j="${j}" class="lv-rsel" aria-label="Role of ${esc(r.snap)}">${["clean", "rhythm", "solo", "skip"].map((o) => `<option value="${o}" ${o === r.role ? "selected" : ""}>${o[0].toUpperCase() + o.slice(1)}</option>`).join("")}</select></td>
        <td class="num">${r.peak.toFixed(1)}</td><td class="num">${skip ? "–" : t.toFixed(1)}</td><td class="num">${chg}</td></tr>`;
    }
    $("lvAlignRows").innerHTML = html;
    document.querySelectorAll(".lv-inc").forEach((c) => c.onchange = () => { alignRows[+c.dataset.j].on = c.checked; paintAlign(); });
    document.querySelectorAll(".lv-rsel").forEach((c) => c.onchange = () => { alignRows[+c.dataset.j].role = c.value; paintAlign(); });
    const pl = plan(alignRows, offs()), n = pl.reduce((a, p) => a + p.snaps.length, 0);
    $("lvAlignApply").textContent = `Apply to ${n} snapshot${n === 1 ? "" : "s"}`;
    $("lvAlignApply").disabled = !n;
    drawAlignChart();
  }
  [["lvRefR", "ref"], ["lvOffC", "offC"], ["lvOffS", "offS"]].forEach(([id, k]) => $(id).addEventListener("input", () => { store.set(k, +$(id).value); paintAlign(); }));
  $("lvAlignClose").onclick = $("lvAlignCancel").onclick = () => { scrim.hidden = true; };
  $("lvAlignApply").onclick = async () => {
    const [p] = plan(alignRows, offs());
    if (!p) return;
    if (!S.info || p.setlist !== S.info.setlist || p.slot !== S.info.slot) { api.toast(`Load ${p.preset} to apply this recording`); return; }
    // the same change everywhere keeps the preset's own balance: move the global level
    const same = p.snaps.every((c) => Math.abs(c.d - p.snaps[0].d) < 0.05);
    scrim.hidden = true;
    try {
      await api.docChange("Output levels from the recording", () => shiftLevels(p.snaps, same ? p.snaps[0].d : undefined));
      api.toast(`Output levels set for ${p.snaps.length} snapshot${p.snaps.length === 1 ? "" : "s"}. Save to keep them.`);
    } catch {}
  };

  paintTarget(); paintRoles();
  setPaused(true);   // nothing is logged until the meter is started
  // test hook: open the Align sheet with given rows (the browser test has no guitar to record)
  return { hist, get rec() { return rec; }, setPaused, openAlign, reset: resetChart };
}
