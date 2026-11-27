import { chromium } from "playwright";
const b = await chromium.launch({ executablePath: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" });
const p = await b.newPage({ viewport: { width: 1100, height: 1200 } });
await p.goto("http://192.168.1.52/status"); await p.waitForTimeout(2500);
await p.screenshot({ path: process.argv[2] }); await b.close();
