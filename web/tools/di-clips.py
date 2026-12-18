#!/usr/bin/env python3
"""Saved guitar recordings for Level by reamp, packed into the editor's build (web/dist, never committed).

Reads DI takes (mono 48 kHz WAV) from a folder of profiles, e.g. ~/claude/data/di/strat-bridge-hb/{chords,notes}.wav
with an optional profile.json {"name": "Strat · bridge HB"}. For each take it keeps the 3 s of steady playing at the
middle loudness (the same rule as steadyClip in src/loudness.js) and writes dist/diN.f32 (float32 LE) plus dist/di.json.
Standard library only, so build.sh needs nothing extra.
    usage: di-clips.py <profiles folder> <dist folder>
"""
import json, math, os, struct, sys, wave

RATE, SECONDS = 48000, 3

def read_mono(path):
    with wave.open(path, 'rb') as w:
        if w.getframerate() != RATE: raise SystemExit(f'{path}: needs {RATE} Hz')
        ch, width, raw = w.getnchannels(), w.getsampwidth(), w.readframes(w.getnframes())
    if width not in (2, 3, 4): raise SystemExit(f'{path}: unsupported sample width {width}')
    scale, out = float(1 << (8 * width - 1)), []
    step = width * ch
    for i in range(0, len(raw) - step + 1, step):
        b = raw[i:i + width]                      # first channel only
        v = int.from_bytes(b, 'little', signed=True)
        out.append(v / scale)
    return out

def steady(x):
    hop, n = RATE // 10, RATE * SECONDS
    blocks = [10 * math.log10(sum(v * v for v in x[s:s + hop]) / hop + 1e-20) for s in range(0, len(x) - hop + 1, hop)]
    per, cands = n // hop, []
    for b in range(0, len(blocks) - per + 1):
        w = blocks[b:b + per]
        if all(v > -50 for v in w): cands.append((sum(10 ** (v / 10) for v in w), b))
    if not cands: return None
    cands.sort()
    b = cands[len(cands) // 2][1]
    return x[b * hop:b * hop + n]

def lufs(x):   # BS.1770 integrated, mono 48 kHz (matches integratedLufs in src/loudness.js)
    def bq(s, b, a):
        y, x1, x2, y1, y2 = [], 0.0, 0.0, 0.0, 0.0
        for v in s:
            o = b[0] * v + b[1] * x1 + b[2] * x2 - a[1] * y1 - a[2] * y2; x2, x1, y2, y1 = x1, v, y1, o; y.append(o)
        return y
    k = bq(bq(x, [1.53512485958697, -2.69169618940638, 1.19839281085285], [1, -1.69065929318241, 0.73248077421585]),
           [1, -2, 1], [1, -1.99004745483398, 0.99007225036621])
    blk, hop = int(0.4 * RATE), int(0.1 * RATE)
    z = [sum(v * v for v in k[s:s + blk]) / blk for s in range(0, len(k) - blk + 1, hop)]
    L = lambda m: -0.691 + 10 * math.log10(m)
    a = [m for m in z if m > 0 and L(m) > -70]
    if not a: return None
    rel = L(sum(a) / len(a)) - 10; g = [m for m in a if L(m) > rel]
    return L(sum(g) / len(g))

def main(src, dist):
    items = []
    for prof in sorted(os.listdir(src)):
        d = os.path.join(src, prof)
        if not os.path.isdir(d): continue
        meta = json.load(open(os.path.join(d, 'profile.json'))) if os.path.exists(os.path.join(d, 'profile.json')) else {}
        for take in ('chords', 'notes'):
            f = os.path.join(d, f'{take}.wav')
            if not os.path.exists(f): continue
            clip = steady(read_mono(f))
            if clip is None: print(f'  {prof}/{take}: no 3 s of steady playing, skipped'); continue
            name = f'di{len(items)}.f32'
            with open(os.path.join(dist, name), 'wb') as o: o.write(struct.pack(f'<{len(clip)}f', *clip))
            items.append({'file': name, 'name': meta.get('name', prof), 'take': take, 'lufs': round(lufs(clip), 1)})
            print(f'  {prof}/{take} -> {name} ({items[-1]["lufs"]} LUFS)')
    json.dump(items, open(os.path.join(dist, 'di.json'), 'w'))

if __name__ == '__main__':
    main(sys.argv[1], sys.argv[2])
