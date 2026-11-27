// The Helix preset document: a blob holding three MessagePack values -
// "l6-helix", a section table of u32 LE byte offsets into the blob, and the
// tone map. Layout from TonePush's PROTOCOL.md "Layer 5" (MIT) and HelixKit.
//
//   tone[0], tone[1]       the two DSPs; [22] is 20 slots each:
//                          0 input, 1-8 path A, 9 output, 10 split, 11-18 path B, 19 join
//   tone[4][ordinal]       controller assignments by source; 19 is Snapshots
//   tone[10][6]            active snapshot
//   tone[10][10][i]        snapshot i: [4] name, [3] on/off per flattened slot (40),
//                          [2] values of controlled parameters, by assignment place (64)

import { decodeAll, at, text, MPMap, Raw } from "./mp.js";
import { SNAPSHOT_SOURCE } from "./proto.js";

export const KIND = { input: 0, output: 1, split: 2, join: 3, block: 6, empty: 8 };

export function parsePreset(blob) {
  const [magic, table, tone] = decodeAll(blob);
  if (text(magic) !== "l6-helix") throw new Error("not a Helix preset document");
  const slots = [];
  for (let dsp = 0; dsp < 2; dsp++) {
    const raw = at(tone, dsp, 22);
    if (!Array.isArray(raw)) continue;
    raw.forEach((s, i) => {
      const kind = at(s, 19);
      let body = at(s, 20);
      if (kind === KIND.split) body = at(body, 15) ?? body;
      if (kind === KIND.join) body = at(body, 17) ?? body;
      const model = at(body, 24, 25) ?? at(body, 8) ?? null;
      const paired = at(body, 24, 26);
      const values = at(body, 11, 4) ?? at(body, 7, 4) ?? [];
      slots.push({
        number: dsp * 20 + i, dsp, index: i, kind, model: typeof model === "number" ? model : null,
        pairedModel: typeof paired === "number" && paired >= 0 ? paired : null,
        enabled: at(body, 10) ?? true, values: Array.isArray(values) ? values.slice() : [],
        // Input From / Output To live outside the value array (keys 5 and 6).
        ioSelect: kind === KIND.input ? at(body, 5) : kind === KIND.output ? at(body, 6) : undefined,
      });
    });
  }
  // Parameters under the Snapshots controller: key "block:param" -> place in the value table.
  const controlled = new Map();
  const entries = at(tone, 4, SNAPSHOT_SOURCE);
  if (Array.isArray(entries)) {
    for (const e of entries) {
      const a = at(e, 1), place = at(e, 0);
      if (at(a, 1) !== 4) continue; // 4 = a parameter
      const target = at(a, 6);
      if (at(target, 41) === true) continue; // a model setting (a cab's mic), not a parameter
      controlled.set(`${at(a, 5)}:${at(target, 29)}`, place);
    }
  }
  const snapEntries = at(tone, 10, 10);
  const snapshots = Array.isArray(snapEntries) ? snapEntries.map((s, i) => ({
    index: i,
    name: text(at(s, 4)),
    nameRaw: at(s, 4),
    // [3] holds [changed?, on] per flattened slot
    enabled: (at(s, 3) ?? []).map((e) => (Array.isArray(e) ? e[1] : !!e)),
    // [2] holds [set?, place, value] per assignment place
    values: new Map((at(s, 2) ?? []).filter(Array.isArray).map((e) => [e[1], e[2]])),
    tempo: at(s, 5),
  })) : [];
  return {
    tone, slots, controlled, snapshots,
    activeSnapshot: at(tone, 10, 6) ?? 0,
    sectionsLength: table instanceof Raw ? table.bytes.length : 0,
  };
}

/** Effect, amp and cab slots plus the input and output blocks, in signal order per DSP. */
export function editableSlots(p) {
  return p.slots.filter((s) => (s.kind === KIND.block && s.model !== null) || s.kind === KIND.input || s.kind === KIND.output);
}

/**
 * A copy of the document blob with one snapshot renamed, keeping it byte-exact
 * otherwise. The section table holds byte offsets into the blob, so every
 * offset past the name shifts by the change in length (TonePush found that a
 * stale table makes the Helix read the preset as empty).
 */
export function renameSnapshotBlob(blob, index, name) {
  const p = parsePreset(blob);
  const raw = p.snapshots[index]?.nameRaw;
  if (!(raw instanceof Raw) || raw.start < 0) throw new Error(`no snapshot ${index + 1}`);
  const body = new TextEncoder().encode(name);
  if (!body.length || body.length > 15) throw new Error("A snapshot name needs 1 to 15 characters.");
  const n = body.length + 1; // C string: the length counts the NUL
  // The old value's header: fixstr (1 byte) or str8 (2 bytes) for short names.
  const oldLen = raw.end - raw.start;
  const oldHdr = oldLen < 32 && (blob[raw.start - 1] & 0xe0) === 0xa0 ? 1 : 2;
  const valueStart = raw.start - oldHdr;
  const hdr = n < 32 && oldHdr === 1 ? [0xa0 | n] : [0xd9, n];
  const repl = new Uint8Array(hdr.length + n);
  repl.set(hdr); repl.set(body, hdr.length); // trailing NUL is already 0
  const delta = repl.length - (raw.end - valueStart);
  const out = new Uint8Array(blob.length + delta);
  out.set(blob.subarray(0, valueStart));
  out.set(repl, valueStart);
  out.set(blob.subarray(raw.end), valueStart + repl.length);
  // Fix the section table: it is the second value, a bin/str right after the magic.
  const [, table] = decodeAll(blob);
  const dv = new DataView(out.buffer);
  for (let off = table.start; off + 4 <= table.end; off += 4) {
    const v = dv.getUint32(off, true);
    if (v > valueStart) dv.setUint32(off, v + delta, true);
  }
  return out;
}

/** What a snapshot rename should read back as. */
export function snapshotNamesOf(blob) { return parsePreset(blob).snapshots.map((s) => s.name); }
