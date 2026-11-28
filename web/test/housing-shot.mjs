import { chromium } from "/Users/rachok/claude/projects/helix-lt-wireless-editor/web/node_modules/playwright/index.mjs";
const b = await chromium.launch({ executablePath: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", args: ["--use-gl=angle", "--enable-unsafe-swiftshader"] });
const p = await b.newPage({ viewport: { width: 1100, height: 900 } });
await p.goto("http://localhost:8790/"); await p.waitForTimeout(4000);
for (const v of ["assembled", "exploded", "base", "under"]) { await p.click(`button[data-v="${v}"]`); await p.waitForTimeout(800); await p.locator(".viewer").screenshot({ path: `/private/tmp/claude-501/-Users-rachok-claude/e19d96a1-5f51-42c4-8e71-5a397e5d22ad/scratchpad/h-${v}.png` }); }
await b.close();
