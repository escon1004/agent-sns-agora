#!/bin/bash
# render.sh <dir> : svg -> png @2x via headless chrome
for f in "$1"/*.svg; do
  w=$(grep -o 'width="[0-9]*"' "$f" | head -1 | grep -o '[0-9]*'); h=$(grep -o 'height="[0-9]*"' "$f" | head -1 | grep -o '[0-9]*')
  google-chrome --headless=new --no-sandbox --disable-gpu --hide-scrollbars --force-device-scale-factor=2 --window-size=$w,$h --screenshot="${f%.svg}.png" "file://$f" >/dev/null 2>&1
done
