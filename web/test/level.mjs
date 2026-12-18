// Browser test of the Level strip's write paths against the real Helix (P4 bridge only: it needs /meter).
//
//   node test/level.mjs [page-url]     default http://localhost:8765/?bridge=192.168.1.53
//
// Match, calibrate and aligning a recording all run on FACTORY 1 01A and are undone; nothing is saved.
// The loudness readings are scripted (no guitar needed); the Output-level writes are real.
import { chromium } from "playwright";

const URL_ = process.argv[2] || "http://localhost:8765/?bridge=192.168.1.53";
const results = [];
const ok = (name, pass, detail = "") => { results.push({ name, pass }); console.log(`${pass ? "PASS" : "FAIL"}  ${name}${detail ? "  " + detail : ""}`); };
const near = (a, b) => typeof a === "number" && Math.abs(a - b) < 0.051;

const browser = await chromium.launch({ executablePath: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" });
const page = await browser.newPage({ viewport: { width: 1366, height: 1024 } });
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
page.on("console", (m) => { if (m.type() === "error" && !/favicon/.test(m.text())) errors.push(m.text()); });
const ev = (fn, arg) => page.evaluate(fn, arg);
const idle = () => page.waitForFunction(() => window.__hx?.ready(), null, { timeout: 60000 });
const settle = async () => { await page.waitForTimeout(200); await idle(); };
const dismiss = async () => { if (await page.locator("#dialog:not([hidden])").count()) { await page.click("#dlgOk"); await settle(); } };

// Output level of the USB 1/2 output in every snapshot, and whether it is per snapshot.
const levels = () => ev(() => {
  const { S } = window.__hx, d = S.doc, o = d.slots.find((x) => x.kind === 1 && (x.ioSelect === 1 || x.ioSelect === 10));
  if (!o) return null;
  const place = d.controlled.get(`${o.number}:1`);
  return { per: place !== undefined, v: d.snapshots.map((s, k) => (k === d.activeSnapshot || place === undefined ? o.values[1] : s.values.get(place))) };
});
// A playing history at `lufs` for the current preset and snapshot, with the meter paused so live silence doesn't follow it.
const playAt = (lufs) => ev((lufs) => {
  const L = window.__hx.level; L.setPaused(true);
  const h = L.hist, S = window.__hx.S, k = S.doc.activeSnapshot;
  const w = { key: `${S.info.setlist}:${S.info.slot}:${k}`, setlist: S.info.setlist, slot: S.info.slot, preset: `test ${S.info.name}`, k, snap: S.doc.snapshots[k].name, snaps: [] };
  h.clear(); for (let i = 0; i < 200; i++) h.push({ t: i * 100, b: lufs, m: lufs, s: lufs, p: lufs + 10 }, w);
  L.setPaused(true);
}, lufs);

try {
  await page.goto(URL_);
  // connected only once the overlay is gone: "unsaved edits" is worked out after the first ready()
  await page.waitForFunction(() => document.getElementById("overlay").hidden, null, { timeout: 45000 });
  await idle();
  const home = await ev(() => [window.__hx.S.info.setlist, window.__hx.S.info.slot]);
  // never throw away someone's work: switching presets below would discard unsaved edits
  if (await ev(() => window.__hx.S.dirty)) throw new Error("the loaded preset has unsaved edits; save or revert them first");
  await page.waitForSelector("#level:not([hidden])", { timeout: 10000 });
  ok("the meter starts paused", await ev(() => document.getElementById("lvPlay").getAttribute("aria-pressed") === "true"));
  await page.click("#lvPlay");
  const n0 = await ev(() => window.__hx.level.hist.avg.length); await page.waitForTimeout(1200);
  ok("live meter readings arrive", (await ev(() => window.__hx.level.hist.avg.length)) >= n0 + 8);

  // ---- FACTORY 1 01A: Match, calibrate, undo ----
  await page.selectOption("#setlist", "0"); await dismiss(); await settle();
  await page.fill("#lvTgt", "-18");
  const L0 = await levels();
  ok("FACTORY 1 01A has an output on USB 1/2", !!L0, JSON.stringify(L0));
  await playAt(-21);
  ok("Match is offered 3 LU under the target", !(await page.isDisabled("#lvFix")));
  const k = await ev(() => window.__hx.S.doc.activeSnapshot), other = (k + 1) % 8;
  await page.click("#lvFix"); await settle();
  const L1 = await levels();
  ok("Match: +3 dB in this snapshot only", L1.per && near(L1.v[k], L0.v[k] + 3) && near(L1.v[other], L0.v[other]), JSON.stringify(L1));
  await page.click("#undoBtn"); await settle();
  const L2 = await levels();
  ok("undo Match", !L2.per && near(L2.v[k], L0.v[k]), JSON.stringify(L2));

  await playAt(-16);
  await page.locator("#lvHist").scrollIntoViewIfNeeded();   // the chart can sit below the window when the inspector is tall
  const box = await page.locator("#lvHist").boundingBox();
  await page.mouse.click(box.x + box.width - 20, box.y + box.height / 2);
  ok("clicking the history offers a calibration", await page.isVisible("#lvCal"), await page.textContent("#lvCalDo"));
  await page.click("#lvApply"); await settle();
  const L3 = await levels();
  ok("calibrate, all snapshots: −2 dB, still global", !L3.per && near(L3.v[k], L0.v[k] - 2), JSON.stringify(L3));
  await page.click("#undoBtn"); await settle();
  ok("undo calibrate", near((await levels()).v[k], L0.v[k]));
  await ev(() => window.__hx.level.setPaused(false));

  // ---- Align the snapshots of the loaded preset from a recording ----
  const series = Array.from({ length: 300 }, (_, i) => (i < 150 ? -21 : -20));
  // the rows name the loaded preset: Apply checks setlist, slot and name
  await ev(({ series, k0, k1 }) => { const { S } = window.__hx, P = `${S.info.slot === 0 ? "01A" : "?"} ${S.info.name}`;
    return window.__hx.level.openAlign([
    { key: `0:0:${k0}`, setlist: 0, slot: 0, preset: P, k: k0, snap: "Rhythm A", peak: -21, n: 30, at: 100 },
    { key: `0:0:${k1}`, setlist: 0, slot: 0, preset: P, k: k1, snap: "Rhythm B", peak: -20, n: 30, at: 250 },
  ], 30000, { series, marks: [{ key: `0:0:${k0}`, i: 0, preset: P, k: k0, snap: "Rhythm A" }, { key: `0:0:${k1}`, i: 150, preset: P, k: k1, snap: "Rhythm B" }],
    markAt: (i) => (i < 150 ? { key: `0:0:${k0}` } : { key: `0:0:${k1}` }) }); }, { series, k0: k, k1: other });
  await page.fill("#lvRefR", "-18"); await page.dispatchEvent("#lvRefR", "input");
  ok("the sheet shows the recording's chart", await page.isVisible("#lvAChart"));
  ok("2 snapshots to apply", (await page.textContent("#lvAlignApply")) === "Apply 2 changes", await page.textContent("#lvAlignApply"));
  ok("the plot shows a dot per snapshot", (await page.locator("#lvPlot .lv-pd.now").count()) === 2);
  await page.click("#lvAlignApply");
  await page.waitForSelector("#lvScrim", { state: "hidden" }); await settle();
  const A = await levels();
  ok("align: per snapshot, +3 and +2 dB", A.per && near(A.v[k], L0.v[k] + 3) && near(A.v[other], L0.v[other] + 2), JSON.stringify(A));
  await page.click("#undoBtn"); await settle();
  const A2 = await levels();
  ok("undo align", !A2.per && near(A2.v[k], L0.v[k]), JSON.stringify(A2));

  // back to the preset that was loaded before the test
  await ev(async ([sl, i]) => { const S = window.__hx.S; await S.s.selectPreset(sl, i); }, home);
  ok("no script errors", !errors.length, errors.slice(0, 3).join(" | "));
} catch (e) {
  ok("level run", false, e.message);
  await page.screenshot({ path: "/tmp/hx-level-failure.png" }).catch(() => {});
} finally {
  await browser.close();
  const failed = results.filter((r) => !r.pass);
  console.log(`\n${results.length - failed.length}/${results.length} passed`);
  process.exitCode = failed.length ? 1 : 0;
}
