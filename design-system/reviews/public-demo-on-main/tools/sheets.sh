#!/usr/bin/env bash
# sheets.sh <captured dir> <out dir> <state...>: two sheets for each state, light beside dark: one at 1440 px, one at 400 px.
# Reduced to a 256-colour palette without dithering, as the other review folders are.
IN=$1; OUT=$2; shift 2; mkdir -p "$OUT"
for s in "$@"; do for w in 1440 400; do
  f=("$IN/demo-$s-$w-light.png" "$IN/demo-$s-$w-dark.png")
  for x in "${f[@]}"; do [ -f "$x" ] || { echo "missing $x"; exit 1; }; done
  convert "${f[@]}" -bordercolor '#888888' -border 1 -bordercolor white -border 6 -background white -gravity north +append -dither None -colors 256 "PNG8:$OUT/$s-$w.png"
done; done
