#!/usr/bin/env bash
# reduce.sh <dir of composed images> <out dir>: the same reduction for the before and after pairs.
IN=$1; OUT=$2; mkdir -p "$OUT"
for x in "$IN"/*.png; do convert "$x" -dither None -colors 256 "PNG8:$OUT/$(basename "$x" | sed 's/^demo-//')"; done
du -sh "$OUT" | cut -f1
