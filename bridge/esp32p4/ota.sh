#!/bin/sh
# Over-the-air update of the bridge from this Mac (after the OTA partition table was flashed over USB once).
#
#   ./ota.sh [host]          the editor's files, then the firmware, both from build/
#   ./ota.sh [host] www      only the editor's files (seconds; no restart)
#   ./ota.sh [host] app      only the firmware (the bridge restarts into it on trial)
#
# Build first: ../../web/build.sh && idf.py build. The password is OTA_PASSWORD in main/secrets.h.
set -e
cd "$(dirname "$0")"
HOST=${1:-helixbridge.local}
WHAT=${2:-both}
KEY=$(sed -n 's/^#define OTA_PASSWORD *"\(.*\)".*/\1/p' main/secrets.h)
[ -n "$KEY" ] || { echo "no OTA_PASSWORD in main/secrets.h"; exit 1; }

status() { curl -s -m 3 "http://$HOST/status.json" | python3 -c 'import json,sys; j=json.load(sys.stdin); print(j["slot"], j["version"], "on trial" if j.get("trial") else "confirmed")' 2>/dev/null; }
send() {
  file=$1 path=$2
  [ -f "$file" ] || { echo "missing $file: build first"; exit 1; }
  sha=$(shasum -a 256 "$file" | cut -d' ' -f1)
  echo "sending $file ($(wc -c < "$file" | tr -d ' ') bytes) to http://$HOST$path"
  # the key goes in through stdin, not the command line
  printf 'header = "X-OTA-Key: %s"\n' "$KEY" | curl -sS -K - --fail-with-body --max-time 300 \
    -H "X-SHA256: $sha" -H "Content-Type: application/octet-stream" --data-binary @"$file" "http://$HOST$path"
}

echo "bridge now: $(status || echo 'not reachable')"
[ "$WHAT" = app ] || send build/www.bin /ota-www
[ "$WHAT" = www ] && exit 0
send build/hxbridge_p4.bin /ota
printf "waiting for it to come back"
i=0; while [ $i -lt 60 ] && ! status >/dev/null; do printf .; sleep 2; i=$((i + 1)); done; echo
echo "bridge now: $(status || echo 'not reachable')"
printf "waiting for it to confirm itself"
i=0; while [ $i -lt 30 ] && status | grep -q "on trial"; do printf .; sleep 2; i=$((i + 1)); done; echo
echo "bridge now: $(status || echo 'not reachable')"
