// Hardware test of Level by reamp: inject a guitar clip, scan the loaded preset, check the Align sheet and that the
// routing is back as it was. Nothing is applied or saved. usage: node test/scan.mjs [url] [clip.b64]
import fs from "node:fs";
import { chromium } from "playwright";
const URL_ = process.argv[2] || "http://192.168.1.53/";
// "saved" picks the first saved recording from the editor's list instead of injecting a clip
const useSaved = process.argv[3] === "saved";
const clip = useSaved ? null : fs.readFileSync(process.argv[3] || "/tmp/clip.b64", "utf8").trim();
const ok = (n, p, d = "") => { console.log(`${p ? "PASS" : "FAIL"}  ${n}${d ? "  " + d : ""}`); if (!p) process.exitCode = 1; };
const browser = await chromium.launch({ executablePath: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" });
const page = await browser.newPage({ viewport: { width: 1366, height: 1024 } });
const errors = []; page.on("pageerror", (e) => errors.push(e.message));
try {
  await page.goto(URL_);
  await page.waitForFunction(() => window.__hx?.ready(), null, { timeout: 60000 });
  const io = () => page.evaluate(async () => { const { S } = window.__hx; const { parsePreset } = await import("./preset.js");
    const b = await S.s.readCurrent(), d = parsePreset(b);
    const snapState = d.snapshots.map((sn) => [sn.name, [...sn.values.entries()].sort((x, y) => x[0] - y[0])]);
    return { bytes: Array.from(b).sort((x, y) => x - y).join(","), controlled: [...d.controlled.keys()].sort(), snapState, active: d.activeSnapshot, io: d.slots.filter((x) => x.kind === 0 || x.kind === 1).map((x) => [x.number, x.ioSelect]) }; });
  const before = await io();
  if (useSaved) {
    await page.evaluate(() => localStorage.removeItem("hx-lv-guitar"));
    await page.waitForSelector("#lvGuitarPick:not([hidden])", { state: "attached", timeout: 20000 });
    const first = await page.$eval("#lvGuitarPick", (s) => s.options[1]?.value);
    await page.evaluate((v) => { const s = document.getElementById("lvGuitarPick"); s.value = v; s.dispatchEvent(new Event("change")); }, first);
    await page.waitForFunction(() => !!localStorage.getItem("hx-lv-guitar"), null, { timeout: 20000 });
    const g = await page.evaluate(() => JSON.parse(localStorage.getItem("hx-lv-guitar")));
    ok("saved recording loaded", g.clip.length > 100000, `${g.name}, ${g.lufs} LUFS, ${(g.clip.length * 3 / 4 / 4 / 48000).toFixed(1)} s`);
  } else await page.evaluate((clip) => localStorage.setItem("hx-lv-guitar", JSON.stringify({ name: "Strat · bridge HB (test)", at: Date.now(), lufs: -30, clip })), clip);
  const t0 = Date.now();
  await page.evaluate(() => window.__hx.level.scan());
  await page.waitForSelector("#lvScrim:not([hidden])", { timeout: 300000 });
  const rows = await page.$$eval("#lvPlot .lv-prow", (rs) => rs.map((r) => [r.querySelector(".name").textContent.trim(), r.querySelector("select").value, r.querySelector(".num").textContent.trim(), r.querySelector(".chg").textContent.trim()]));
  console.log(await page.textContent("#lvAlignSum")); rows.forEach((r) => console.log("   ", r.join(" | ")));
  ok("Align sheet lists the scanned snapshots", rows.length > 0, `${rows.length} rows in ${((Date.now() - t0) / 1000).toFixed(0)} s`);
  ok("every snapshot measured above -60 LUFS", rows.every((r) => +r[2] > -60));
  const after = await io();
  ok("Input and Output routing restored", JSON.stringify(after.io) === JSON.stringify(before.io), JSON.stringify(after.io));
  ok("per-snapshot settings kept", JSON.stringify(after.controlled) === JSON.stringify(before.controlled) && JSON.stringify(after.snapState) === JSON.stringify(before.snapState), `${before.controlled.length} -> ${after.controlled.length} controlled`);
  ok("edit buffer has the same content as before (the Helix reorders its controller list on any write)", after.bytes === before.bytes);
  ok("active snapshot restored", after.active === before.active, `${before.active} -> ${after.active}`);
  ok("no pending restore left", (await page.evaluate(() => localStorage.getItem("hx-lv-scanRestore"))) === "null");
  ok("no page errors", !errors.length, errors.join(" / "));
  await page.click("#lvAlignCancel");
} finally { await browser.close(); }
