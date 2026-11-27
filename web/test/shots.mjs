// Screenshots of the editor from the local server, light and dark, iPad and phone. Needs the bridge free.
import { chromium } from "playwright";
const out = process.argv[2];
const b = await chromium.launch({ executablePath: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" });
for (const [w, h, tag] of [[1180, 820, "ipad"], [390, 844, "phone"]]) for (const scheme of ["light", "dark"]) {
  const p = await b.newPage({ viewport: { width: w, height: h }, colorScheme: scheme, deviceScaleFactor: 2 });
  await p.goto("http://localhost:8765/?bridge=192.168.1.52");
  await p.waitForFunction(() => document.getElementById("overlay").hidden, null, { timeout: 40000 }).catch(() => {});
  await p.waitForTimeout(600);
  await p.screenshot({ path: `${out}/${tag}-${scheme}.png` });
  await p.close();
}
await b.close();
