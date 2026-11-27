// Writes test files for HX Edit with the same code the editor uses, and loads USER 5 32D as the current preset.
import fs from "node:fs";
import { HelixSession } from "../src/proto.js";
import { useCatalog } from "../src/catalog.js";
import { toHlx, presetData, emptyPresetData, toHls } from "../src/hlx.js";
import { TCPPipe } from "./tcppipe.mjs";
useCatalog(JSON.parse(fs.readFileSync(new URL("../src/catalog.json", import.meta.url))));
const out = process.env.HOME + "/Documents/helix-bridge-tests";
const b64 = (u8) => Buffer.from(u8).toString("base64");
const s = await HelixSession.open(await TCPPipe.connect());
try {
  const gig = await s.readStored(2, 0), fac = await s.readStored(0, 0);
  for (const [doc, name, file] of [[gig, "Gig", "Gig.hlx"], [fac, "General Presest", "Factory 01A.hlx"]]) {
    const { file: f, skipped } = toHlx(doc, name); f.data.meta.helix_bridge_doc = b64(doc);
    fs.writeFileSync(`${out}/${file}`, JSON.stringify(f)); console.log("wrote", file, "skipped:", skipped);
  }
  const presets = [presetData(gig, "Gig").data, presetData(fac, "General Presest").data];
  while (presets.length < 128) presets.push(emptyPresetData());
  fs.writeFileSync(`${out}/Bridge test setlist.hls`, JSON.stringify(await toHls("BRIDGE TEST", presets)));
  console.log("wrote Bridge test setlist.hls (Gig, General Presest, 126 empty; no device bytes, so it tests the HX Edit path)");
  await s.selectPreset(6, 127);
  console.log("current preset:", await s.presetInfo());
} finally { await s.close(); }
