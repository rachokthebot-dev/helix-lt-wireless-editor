import { HelixSession } from "../src/proto.js";
import { TCPPipe } from "./tcppipe.mjs";
const s = await HelixSession.open(await TCPPipe.connect());
try {
  console.log("info", await s.presetInfo());
  console.log("setlists", (await s.setlists()).map((x) => x.name).join(", "));
  console.log("presets[2]", (await s.presets(2)).slice(0, 6));
  const doc = await s.readCurrent();
  console.log("doc bytes", doc.length);
} finally { await s.close(); }
