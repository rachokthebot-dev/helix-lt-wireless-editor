#!/bin/sh
# Copies the UI assets the iPad app reads (fonts, image bundles, icons, model
# catalog) from an installed HX Edit into App/HXAssets. They are Line 6's files:
# kept out of git, and only for a personally sideloaded build.
set -eu
SRC="${1:-/Applications/Line6/HX Edit.app/Contents/Resources}"
DST="$(dirname "$0")/../App/HXAssets"
mkdir -p "$DST"
cp -R "$SRC/fonts" "$SRC/icons_category" "$SRC/icons_models" "$DST/"
cp "$SRC"/*.imb "$SRC"/*.models "$SRC/HX_ModelCatalog.json" "$SRC/HelixControls.json" "$DST/"
# Helix.sym (model numbers -> parameter order, needed to talk to the device)
# ships with Helix Native, not HX Edit.
SYM="/Library/Application Support/Line 6/Helix Native/res/Helix.sym"
if [ -f "$SYM" ]; then cp "$SYM" "$DST/"; else echo "warning: $SYM not found; device editing needs it" >&2; fi
echo "copied to $DST"
