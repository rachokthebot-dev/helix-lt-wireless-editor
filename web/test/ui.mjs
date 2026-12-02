// Browser test: drives the real editor page against the real Helix.
//
//   node test/ui.mjs [page-url]     default http://localhost:8765/?bridge=192.168.1.52
//
// Edits happen on FACTORY 1 01A and are undone; nothing there is saved. Memory
// writes use only USER 5 slots that are empty, and they are emptied again.
import { chromium } from "playwright";
import fs from "node:fs";

const URL_ = process.argv[2] || "http://localhost:8765/?bridge=192.168.1.52";
const SHOTS = process.env.SHOTS || "/tmp/hx-ui";
fs.mkdirSync(SHOTS, { recursive: true });
const results = [];
const ok = (name, pass, detail = "") => { results.push({ name, pass }); console.log(`${pass ? "PASS" : "FAIL"}  ${name}${detail ? "  " + detail : ""}`); };
const near = (a, b) => (typeof a === "number" && typeof b === "number" ? Math.abs(a - b) <= Math.max(1e-3, Math.abs(b) * 1e-3) : a === b);

const browser = await chromium.launch({ executablePath: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" });
const page = await browser.newPage({ viewport: { width: 1366, height: 1024 }, acceptDownloads: true });
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
page.on("console", (m) => { if (m.type() === "error" && !/favicon/.test(m.text())) errors.push(m.text()); });
const idle = () => page.waitForFunction(() => window.__hx?.ready(), null, { timeout: 30000 });
const settle = async () => { await page.waitForTimeout(150); await idle(); };
const ev = (fn, arg) => page.evaluate(fn, arg);
const reload = async () => { await ev(() => window.__hx.reloadDoc()); await idle(); };
const slotVals = (n) => ev((n) => window.__hx.S.doc.slots.find((x) => x.number === n), n);
const loadItem = async (i) => { await page.click(`.item[data-p="${i}"]`); await page.waitForTimeout(200); if (await page.locator("#dialog:not([hidden])").count()) await page.click("#dlgOk"); await settle(); };
const shot = (name) => page.screenshot({ path: `${SHOTS}/${name}.png` });

try {
  await page.goto(URL_);
  await page.waitForFunction(() => document.getElementById("overlay").hidden, null, { timeout: 45000 });
  await idle();
  ok("connects and shows the loaded preset", !!(await page.textContent("#presetName")).trim(), await page.textContent("#presetName"));

  // never throw away someone's work: the test switches presets, which discards unsaved edits
  if (await ev(() => window.__hx.S.dirty)) throw new Error("the loaded preset has unsaved edits; save or revert them first");
  // Work on FACTORY 1 01A.
  if ((await ev(() => [window.__hx.S.info.setlist, window.__hx.S.info.slot].join())) !== "0,0") {
    await page.selectOption("#setlist", "0"); await settle(); // selects FACTORY 1's first preset, 01A
  }
  ok("loads FACTORY 1 01A", (await ev(() => [window.__hx.S.info.setlist, window.__hx.S.info.slot].join())) === "0,0");
  ok("lists 128 presets", (await page.locator(".item").count()) === 128);
  ok("shows 8 snapshots", (await page.locator(".snap").count()) === 8);
  const tiles = await page.locator("#flow .block[data-n]").count();
  ok("draws the signal chain", tiles > 2 && (await page.locator("#wires path").count()) > 0, `${tiles} blocks`);
  await shot("01-edit");

  // Every block: every knob up and back via undo, every switch and list.
  const nums = await ev(() => [...document.querySelectorAll("#flow [data-n]")].map((b) => +b.dataset.n));
  for (const n of nums) {
    await page.click(`#flow [data-n="${n}"]`); await settle();
    const name = await page.textContent("#inspector h2");
    const knobs = await page.locator("#inspector .knob").count();
    let bad = [];
    for (let i = 0; i < knobs; i++) {
      const k = page.locator("#inspector .knob").nth(i), j = +(await k.getAttribute("data-j"));
      const before = (await slotVals(n)).values[j];
      await k.focus(); await page.keyboard.press("ArrowUp"); await page.keyboard.press("ArrowUp"); await page.keyboard.press("ArrowUp");
      await page.waitForTimeout(900); await settle(); await reload();
      const after = (await slotVals(n)).values[j];
      const lim = await ev(({ n, j }) => { const p = window.__hx.describe(window.__hx.S.doc.slots.find((x) => x.number === n)).params.find((p) => p.index === j); return [p.min, p.max]; }, { n, j });
      if (near(after, before)) {
        if (!(near(before, lim[1]))) bad.push(`knob ${j} did not move (${before})`);
        continue; // already at its maximum: nothing to undo
      }
      await page.click("#undoBtn"); await settle();
      const back = (await slotVals(n)).values[j];
      if (!near(back, before)) bad.push(`knob ${j} undo ${back} != ${before}`);
    }
    const sws = await page.locator("#inspector .sw").count();
    for (let i = 0; i < sws; i++) {
      const b = page.locator("#inspector .sw").nth(i), j = +(await b.getAttribute("data-j"));
      const before = (await slotVals(n)).values[j];
      await b.click(); await settle();
      if ((await slotVals(n)).values[j] === before) bad.push(`switch ${j} did not flip`);
      await page.click("#undoBtn"); await settle();
      if ((await slotVals(n)).values[j] !== before) bad.push(`switch ${j} undo failed`);
    }
    const sels = await page.locator("#inspector select:not([disabled])").count();
    for (let i = 0; i < sels; i++) {
      const sel = page.locator("#inspector select:not([disabled])").nth(i), j = +(await sel.getAttribute("data-j")), id = await sel.getAttribute("data-id");
      const opts = await sel.locator("option").evaluateAll((os) => os.map((o) => o.value));
      const cur = await sel.inputValue(), pick = opts.find((o) => o !== cur);
      if (!pick) continue;
      await sel.selectOption(pick); await settle();
      const s1 = await slotVals(n), got = id === "select" ? s1.ioSelect : s1.values[j];
      if (Math.round(got) !== +pick) bad.push(`list ${j} = ${got}, chose ${pick}`);
      await page.click("#undoBtn"); await settle();
      const s2 = await slotVals(n), back = id === "select" ? s2.ioSelect : s2.values[j];
      if (Math.round(back) !== +cur) bad.push(`list ${j} undo ${back} != ${cur}`);
    }
    ok(`${name}: ${knobs} knobs, ${sws} switches, ${sels} lists`, !bad.length, bad.join("; "));
  }

  // Bypass: the toggle, a snapshot chip, double-click on the tile.
  const blk = await ev(() => +document.querySelector("#flow .block[data-n]").dataset.n);
  await page.click(`#flow [data-n="${blk}"]`); await settle();
  let on0 = (await slotVals(blk)).enabled;
  await page.click("#bypass"); await settle();
  ok("bypass toggle", (await slotVals(blk)).enabled === !on0);
  await page.click("#undoBtn"); await settle();
  ok("undo bypass", (await slotVals(blk)).enabled === on0);
  await page.dblclick(`#flow [data-n="${blk}"]`); await settle();
  ok("double-click bypass", (await slotVals(blk)).enabled === !on0);
  await page.click("#undoBtn"); await settle();
  const act = await ev(() => window.__hx.S.doc.activeSnapshot), other = (act + 1) % 8;
  const otherBefore = await ev(({ blk, other }) => window.__hx.S.doc.snapshots[other].enabled[blk], { blk, other });
  await page.click(`.persnap button[data-s="${other}"]`); await settle();
  const otherAfter = await ev(({ blk, other }) => window.__hx.S.doc.snapshots[other].enabled[blk], { blk, other });
  ok("bypass in another snapshot", otherAfter === !otherBefore && (await ev(() => window.__hx.S.doc.activeSnapshot)) === act);
  await page.click("#undoBtn"); await settle();
  ok("undo it", (await ev(({ blk, other }) => window.__hx.S.doc.snapshots[other].enabled[blk], { blk, other })) === otherBefore);

  // Per-snapshot switch on a knob.
  const sb = page.locator('#inspector .sbtn[aria-pressed="false"]').first();
  if (await sb.count()) {
    const j = +(await sb.getAttribute("data-per"));
    await sb.click(); await settle();
    ok("make a knob per-snapshot", await ev(({ blk, j }) => window.__hx.S.doc.controlled.has(`${blk}:${j}`), { blk, j }));
    ok("per-snapshot knob shows 8 values", (await page.locator("#inspector .spark").count()) > 0);
    await page.locator(`#inspector .sbtn[data-per="${j}"]`).click(); await settle();
    ok("make it global again", !(await ev(({ blk, j }) => window.__hx.S.doc.controlled.has(`${blk}:${j}`), { blk, j })));
  }

  // Snapshots: select each.
  let snapsOk = true;
  for (let k = 0; k < 8; k++) { await page.click(`.snap[data-k="${k}"]`); await settle(); if ((await ev(() => window.__hx.S.doc.activeSnapshot)) !== k) snapsOk = false; }
  ok("select every snapshot", snapsOk);
  await page.click('.snap[data-k="0"]'); await settle();
  await shot("02-snapshot");

  // Snapshot rename and undo (document write).
  const oldName = await ev(() => window.__hx.S.doc.snapshots[2].name);
  await page.click('.snap[data-k="2"]', { button: "right" });
  await page.click('#ctx button:has-text("Rename")');
  await page.fill("#dName", "UITEST"); await page.click("#dlgOk"); await settle();
  ok("rename a snapshot", (await ev(() => window.__hx.S.doc.snapshots[2].name)) === "UITEST");
  await page.click("#undoBtn"); await settle();
  ok("undo the rename", (await ev(() => window.__hx.S.doc.snapshots[2].name)) === oldName);

  // Snapshot copy and paste.
  await page.click('.snap[data-k="0"]', { button: "right" }); await page.click('#ctx button:has-text("Copy")');
  await page.click('.snap[data-k="1"]', { button: "right" }); await page.click('#ctx button:has-text("Paste")'); await settle();
  const same = await ev(() => { const d = window.__hx.S.doc; return d.slots.filter((x) => x.kind === 6 && x.model !== null).every((x) => (d.activeSnapshot === 0 ? x.enabled : d.snapshots[0].enabled[x.number]) === (d.activeSnapshot === 1 ? x.enabled : d.snapshots[1].enabled[x.number])); });
  ok("paste snapshot 1 over snapshot 2", same);
  await page.click("#undoBtn"); await settle();

  // Theme.
  const t0 = await ev(() => document.documentElement.dataset.theme || "system");
  await page.click("#themeBtn");
  const t1 = await ev(() => document.documentElement.dataset.theme);
  ok("theme switch", t1 && t1 !== t0, `${t0} -> ${t1}`);
  await shot("03-theme");
  await page.click("#themeBtn");

  // Presets: copy FACTORY 1 01A into empty USER 5 slots, rename, delete, undo, export, import, save.
  const src = 0;
  await page.click(`.item[data-p="${src}"]`, { button: "right" }); await page.click('#ctx button:has-text("Copy")'); await settle();
  await page.selectOption("#setlist", "6");
  // the edits above left 01A unsaved; the question comes once the setlist is read, which can queue behind a background resync
  const asked = await page.waitForSelector("#dlgOk", { state: "visible", timeout: 5000 }).then(() => true, () => false);
  if (asked) await page.click("#dlgOk");
  await settle();
  ok("asks before discarding unsaved edits when switching setlist", asked);
  const empties = [];
  const n5 = await ev(() => window.__hx.S.names);
  const first5 = Math.max(n5.findIndex((n) => n !== "New Preset"), 0);
  ok("switching setlist selects its first preset", (await ev(() => [window.__hx.S.info.setlist, window.__hx.S.info.slot].join())) === `6,${first5}`, `slot ${first5}`);
  for (let i = 127; i >= 0 && empties.length < 2; i--) if (n5[i] === "New Preset") empties.push(i); // HX Edit leaves real blank presets in unused slots
  ok("two empty slots in USER 5", empties.length === 2, empties.join(","));
  if (empties.length === 2) {
    const [a, b] = empties;
    const nameAt = (i) => page.textContent(`.item[data-p="${i}"] span:last-child`);
    await page.click(`.item[data-p="${a}"]`, { button: "right" }); await page.click('#ctx button:has-text("Paste")'); await settle();
    ok("paste a preset", (await nameAt(a)) !== "New Preset", await nameAt(a));
    await page.click(`.item[data-p="${a}"]`, { button: "right" }); await page.click('#ctx button:has-text("Rename")');
    await page.fill("#dName", "UITEST REN"); await page.click("#dlgOk"); await settle();
    ok("rename a preset", (await nameAt(a)) === "UITEST REN");
    await page.waitForTimeout(1500);
    const [dl] = await Promise.all([page.waitForEvent("download"), (async () => { await page.click(`.item[data-p="${a}"]`, { button: "right" }); await page.click('#ctx button:has-text("Export")'); })()]);
    const file = `${SHOTS}/${dl.suggestedFilename()}`; await dl.saveAs(file);
    const exp = JSON.parse(fs.readFileSync(file, "utf8"));
    ok("export a preset as HX Edit .hlx", exp.schema === "L6Preset" && !!exp.data?.tone?.dsp0 && !!exp.data?.meta?.helix_bridge_doc, dl.suggestedFilename());
    await page.click(`.item[data-p="${a}"]`, { button: "right" }); await page.click('#ctx button:has-text("Delete")'); await page.click("#dlgOk"); await settle();
    ok("delete a preset", (await nameAt(a)) === "New Preset" && (await ev((a) => window.__hx.readStored(6, a), a)) === null);
    await page.click("#undoBtn"); await settle();
    ok("undo the delete", (await nameAt(a)) === "UITEST REN" && (await ev((a) => window.__hx.readStored(6, a), a)) !== null);
    // import the exported file into b
    await page.click(`.item[data-p="${b}"]`, { button: "right" });
    const [fc] = await Promise.all([page.waitForEvent("filechooser"), page.click('#ctx button:has-text("Import")')]);
    await fc.setFiles(file);
    await page.fill("#dName", "UITEST IMP"); await page.click("#dlgOk"); await settle();
    ok("import a preset", (await nameAt(b)) === "UITEST IMP" && (await ev((b) => window.__hx.readStored(6, b), b)) !== null);
    // load it, change a knob, save, reload, check
    await loadItem(b);
    const n = await ev(() => +document.querySelector("#flow .block[data-n]").dataset.n);
    await page.click(`#flow [data-n="${n}"]`); await settle();
    const k = page.locator("#inspector .knob").first(), j = +(await k.getAttribute("data-j"));
    await k.focus(); for (let i = 0; i < 5; i++) await page.keyboard.press("ArrowUp");
    await page.waitForTimeout(900); await settle(); await reload();
    const want = (await slotVals(n)).values[j];
    await page.click("#save"); await settle(); await page.waitForTimeout(800);
    await loadItem(a);
    await loadItem(b);
    ok("save keeps an edit", near((await slotVals(n)).values[j], want));
    // clean up both slots
    for (const i of [a, b]) { await page.click(`.item[data-p="${i}"]`, { button: "right" }); await page.click('#ctx button:has-text("Delete")'); await page.click("#dlgOk"); await settle(); }
    ok("test slots emptied again", (await nameAt(a)) === "New Preset" && (await nameAt(b)) === "New Preset");
  }
  await shot("04-user5");

  // HX Edit file into an empty slot (rebuilt on the Helix), then an .hls export of USER 5.
  const hxFile = process.env.HX_EDIT_HLX;
  if (hxFile && fs.existsSync(hxFile)) {
    const names = await ev(() => window.__hx.S.names);
    const slot = names.lastIndexOf("New Preset");
    await page.click(`.item[data-p="${slot}"]`, { button: "right" });
    const [fc2] = await Promise.all([page.waitForEvent("filechooser"), page.click('#ctx button:has-text("Import")')]);
    await fc2.setFiles(hxFile);
    await page.fill("#dName", "UITEST HXE"); await page.click("#dlgOk");
    await page.waitForFunction(() => !window.__hx.S.busy, null, { timeout: 120000 }); await settle();
    await page.waitForTimeout(500);
    if (await page.locator("#dialog:not([hidden])").count()) await page.click("#dlgOk");
    const blocks = await ev(() => window.__hx.S.doc.slots.filter((x) => x.model !== null && x.kind === 6).length);
    ok("import a preset exported by HX Edit", (await ev(() => window.__hx.S.info.name)) === "UITEST HXE" && blocks > 3, `${blocks} blocks rebuilt`);
    await page.click(`.item[data-p="${slot}"]`, { button: "right" }); await page.click('#ctx button:has-text("Delete")'); await page.click("#dlgOk"); await settle();
  }
  const [dls] = await Promise.all([page.waitForEvent("download", { timeout: 180000 }), (async () => { await page.click("#fileBtn"); await page.click('#fileMenu button[data-act="exp-setlist"]'); })()]);
  const hls = `${SHOTS}/${dls.suggestedFilename()}`; await dls.saveAs(hls);
  const hj = JSON.parse(fs.readFileSync(hls, "utf8"));
  ok("export the setlist as HX Edit .hls", hj.schema === "L6Setlist" && hj.compression?.type === "zlib" && hj.encoded_data?.length > 100, dls.suggestedFilename());
  await settle();

  // Phone width
  await page.setViewportSize({ width: 390, height: 844 }); await page.waitForTimeout(400); await shot("05-phone");
  ok("no horizontal scroll at phone width", await ev(() => document.documentElement.scrollWidth <= innerWidth + 1));
  ok("no script errors", !errors.length, errors.slice(0, 3).join(" | "));
} catch (e) {
  ok("ui run", false, e.message);
  await shot("99-failure").catch(() => {});
} finally {
  // Back to FACTORY 1 01A unsaved: reload it to discard any edit still in the buffer.
  await browser.close();
  const failed = results.filter((r) => !r.pass);
  console.log(`\n${results.length - failed.length}/${results.length} passed; screenshots in ${SHOTS}`);
  process.exitCode = failed.length ? 1 : 0;
}
