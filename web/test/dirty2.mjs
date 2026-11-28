import { HelixSession } from "../src/proto.js";
import { parsePreset } from "../src/preset.js";
import { TCPPipe } from "./tcppipe.mjs";
const s = await HelixSession.open(await TCPPipe.connect());
try {
  await s.selectPreset(2, 0);
  const a = parsePreset(await s.readCurrent()), b = parsePreset(await s.readStored(2, 0));
  console.log("active", a.activeSnapshot, b.activeSnapshot, "slots", a.slots.length, b.slots.length);
  for (let i = 0; i < a.slots.length; i++) { const x = a.slots[i], y = b.slots[i]; if (JSON.stringify([x.model, x.pairedModel, x.values.map((v) => typeof v === "number" ? +v.toPrecision(5) : v), x.enabled, x.ioSelect]) !== JSON.stringify([y.model, y.pairedModel, y.values.map((v) => typeof v === "number" ? +v.toPrecision(5) : v), y.enabled, y.ioSelect])) console.log("slot", x.number, JSON.stringify([x.model, x.values, x.enabled, x.ioSelect]).slice(0, 150), "| stored", JSON.stringify([y.model, y.values, y.enabled, y.ioSelect]).slice(0, 150)); }
  console.log("controlled", [...a.controlled].join(" ") === [...b.controlled].join(" "));
  for (let k = 0; k < 8; k++) { if (JSON.stringify(a.snapshots[k].enabled) !== JSON.stringify(b.snapshots[k].enabled)) console.log("snap", k, "enabled differs"); if (JSON.stringify([...a.snapshots[k].values]) !== JSON.stringify([...b.snapshots[k].values])) console.log("snap", k, "values differ"); if (a.snapshots[k].name !== b.snapshots[k].name) console.log("name", k); }
} finally { await s.close(); }
