#!/bin/sh
# Packs web/src into web/dist as gzipped files for the bridge's www partition.
# The firmware build (idf.py build) picks up web/dist automatically.
set -e
cd "$(dirname "$0")"
rm -rf dist && mkdir dist
for f in src/*; do
  n=$(basename "$f")
  gzip -9 -n -c "$f" > "dist/$n.gz"
done
# saved guitar recordings for Level by reamp (personal, only in the build): DI_DIR or ~/claude/data/di
DI_DIR=${DI_DIR:-$HOME/claude/data/di}
if [ -d "$DI_DIR" ]; then
  python3 tools/di-clips.py "$DI_DIR" dist
  for f in dist/di*.f32 dist/di.json; do [ -f "$f" ] && gzip -9 -n "$f"; done
fi
# this network's settings (personal, not committed): {"shreddy": ["http://<your Mac>.local:8080"]}
[ -f local.json ] && gzip -9 -n -c local.json > dist/local.json.gz
date +%s > dist/build.txt   # the page reloads itself when this changes (app.js checkBuild)
du -ch dist/* | tail -1
