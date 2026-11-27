// Opens the page from the bridge, waits for it to connect, then kills the browser without warning.
import { chromium } from "playwright";
const b = await chromium.launch({ executablePath: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" });
const p = await b.newPage();
await p.goto(process.argv[2] || "http://192.168.1.52/");
await p.waitForFunction(() => document.getElementById("overlay").hidden && window.__hx?.ready(), null, { timeout: 45000 });
console.log("connected:", await p.textContent("#presetName"));
process.kill(process.pid, "SIGKILL");
process.exit(0);
