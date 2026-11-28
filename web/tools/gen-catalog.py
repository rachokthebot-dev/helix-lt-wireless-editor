#!/usr/bin/env python3
"""Builds web/src/catalog.json from Line 6's own data (copied into App/HXAssets by
tools/import-hx-assets.sh): Helix.sym (model numbers and parameter order on the
device), the *.models files (names, types, ranges), HX_ModelCatalog.json
(categories and colours) and HelixControls.json (how each display type is shown).

catalog.json:
  models: {"<device model number>": [name, category, [[id, name, valueType, displayType, min, max, hidden], ...]]}
          parameters in device order; valueType 0 int, 1 float, 2 bool
  cats:   {category: "#rrggbb"}
  fmt:    {displayType: {format, formatUnits, dspToDisplayScale, isDiscrete, alias, ...}}
"""
import json, glob, os, re, sys

A = os.path.join(os.path.dirname(__file__), "..", "..", "App", "HXAssets")
sym = json.load(open(os.path.join(A, "Helix.sym")))
models = {}
for f in glob.glob(os.path.join(A, "*.models")):
    for m in json.load(open(f)):
        models[m["symbolicID"]] = m
cat_json = json.load(open(os.path.join(A, "HX_ModelCatalog.json")))
controls = json.load(open(os.path.join(A, "HelixControls.json")))

def find(s):
    for c in (s, re.sub(r"(Mono|Stereo)$", "", s), s + "Mono", re.sub(r"Stereo$", "Mono", s)):
        if c in models:
            return models[c]

# category and display name by catalog model id (ids there drop the Mono/Stereo suffix)
cat_of, name_of, cats = {}, {}, {}
def walk(cat, node):
    for m in node.get("models", []):
        cat_of[m["id"]] = cat["name"]
        if "name" in m: name_of[m["id"]] = m["name"]
    for s in node.get("subcategories", []):
        walk(cat, s)
for c in cat_json["categories"]:
    cats[c["name"]] = "#" + c["color"][2:].rjust(6, "0").lower()
    walk(c, c)

def lookup(table, s):
    for c in (s, re.sub(r"(Mono|Stereo)$", "", s)):
        if c in table:
            return table[c]

# device-order names that the .models files call something else
ALIAS = {"select": ("@input", "@output")}
HIDE = {"IrData", "PendingState", "Undo", "Once", "Reverse", "Slow", "OverdubEnable", "Transport", "DirectStop"}

def num(v):
    if isinstance(v, bool):
        return int(v)
    return v

out = {}
for idx, e in enumerate(sym):
    s = e["symbol"]
    if s.startswith(("HelixPlugin_", "HelixStomp_", "HelixFx_")):
        continue
    m = find(s)
    if not m:
        continue
    defs = {p["symbolicID"]: p for p in m.get("params", [])}
    params = []
    for pid in e["parameters"]:
        d = defs.get(pid)
        if d is None and pid in ALIAS:
            d = next((defs[a] for a in ALIAS[pid] if a in defs), None)
        if d is None:
            params.append([pid, pid, 1, None, 0, 1, 1])
            continue
        params.append([pid, d.get("name", pid), d.get("valueType", 1), d.get("displayType"),
                       num(d.get("min", 0)), num(d.get("max", 1)), 1 if pid in HIDE else 0])
    if "Input" in s and "AppDSPFlow" in s:
        name, cat = "Input", "Input"
    elif "Output" in s and "AppDSPFlow" in s:
        name, cat = "Output", "Output"
    else:
        name = lookup(name_of, s) or m.get("name", s)
        cat = lookup(cat_of, s) or "Other"
    out[str(idx)] = [name, cat, params]

# HX Edit's per-block @-attributes, by the shared model name a .hlx uses: the
# most common value in a corpus of real .hlx files when one is available
# (HX_HLX_CORPUS, a folder of .hlx), else rules by family.
import collections
corpus = os.environ.get("HX_HLX_CORPUS", os.path.expanduser("~/claude/data/helix-library/presets"))
attr_votes = collections.defaultdict(lambda: collections.defaultdict(collections.Counter))
if os.path.isdir(corpus):
    for f in glob.glob(os.path.join(corpus, "*.hlx"))[:6000]:
        try:
            t = json.load(open(f))["data"]["tone"]
        except Exception:
            continue
        for d in ("dsp0", "dsp1"):
            for k, b in (t.get(d) or {}).items():
                if not isinstance(b, dict) or "@model" not in b or not k.startswith("block") or "@cab" in b:
                    continue
                for a in ("@type", "@trails", "@bypassvolume", "@no_snapshot_bypass"):
                    if a in b:
                        attr_votes[b["@model"]][a][json.dumps(b[a])] += 1
hlx = {}
for base, votes in attr_votes.items():
    hlx[base] = {a: json.loads(c.most_common(1)[0][0]) for a, c in votes.items()}

keep = ("format", "formatUnits", "dspToDisplayScale", "isDiscrete", "alias", "minimumValue", "maximumValue",
        "dspToDisplayIntegerOffset", "zeroValue", "unitsMultiplier")
fmt = {k: {kk: vv for kk, vv in v.items() if kk in keep} for k, v in controls.items() if isinstance(v, dict)}
# Device-default boilerplate a .hlx carries beside the tone (Variax, DT, Powercab,
# global settings), from an HX Edit-exported Helix LT preset.
skel_path = os.environ.get("HX_HLX_SKELETON", os.path.expanduser("~/claude/projects/guitar-practice-apps/packages/gain-estimator/data/skeleton.hlx.json"))
boiler = {}
if os.path.exists(skel_path):
    t = json.load(open(skel_path))["data"]["tone"]
    boiler = {k: v for k, v in t.items() if k in ("variax", "dt0", "dt1", "dtdual", "powercab0", "powercab1", "powercabdual", "global")}
doc = {"models": out, "cats": cats, "fmt": fmt, "hlx": hlx, "boiler": boiler, "syms": [e["symbol"] for e in sym]}
dst = os.path.join(os.path.dirname(__file__), "..", "src", "catalog.json")
json.dump(doc, open(dst, "w"), separators=(",", ":"))
print(f"{len(out)} models, {os.path.getsize(dst)} bytes -> {os.path.relpath(dst)}")
