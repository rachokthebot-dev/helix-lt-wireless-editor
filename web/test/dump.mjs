import { HelixSession } from "../src/proto.js";
import { parsePreset } from "../src/preset.js";
import { TCPPipe } from "./tcppipe.mjs";
import fs from "node:fs";
const cat = JSON.parse(fs.readFileSync(new URL("../src/catalog.json", import.meta.url)));
const s = await HelixSession.open(await TCPPipe.connect());
try {
  const blob = await s.readCurrent();
  fs.writeFileSync(new URL("./fixture-gig.bin", import.meta.url), blob);
  const p = parsePreset(blob);
  console.log("active", p.activeSnapshot, "snapshots", p.snapshots.map((x) => x.name).join("|"));
  for (const sl of p.slots) {
    if (sl.model === null) continue;
    const m = cat.models[sl.model];
    console.log(sl.number, sl.kind, sl.model, m?.[0], m?.[1], "en", sl.enabled, "vals", sl.values.length, "params", m?.[2].length,
      m?.[2].map((q, i) => `${q[1]}=${JSON.stringify(sl.values[i])}`).join(" ").slice(0, 200));
  }
  console.log("controlled", [...p.controlled.entries()]);
  console.log("snap0 enabled", p.snapshots[0].enabled.map((b) => (b ? 1 : 0)).join(""));
  console.log("snap1 enabled", p.snapshots[1].enabled.map((b) => (b ? 1 : 0)).join(""));
  console.log("snap0 values", JSON.stringify(p.snapshots[0].values.slice(0, 16)));
  console.log("snap3 values", JSON.stringify(p.snapshots[3].values.slice(0, 16)));
} finally { await s.close(); }
