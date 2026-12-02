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
date +%s > dist/build.txt   # the page reloads itself when this changes (app.js checkBuild)
du -ch dist/* | tail -1
