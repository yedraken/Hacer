#!/usr/bin/env bash
# Renders the Android launcher icons from the same artwork as the Windows and web icon
# (public/icon.svg). patch-android.mjs copies them over Capacitor's placeholder icons.
#
# After changing public/icon.svg: make native/android/icon-foreground.svg match it, run this,
# and commit native/android/res/mipmap-*. Needs rsvg-convert (Debian/Ubuntu: librsvg2-bin).
set -euo pipefail
cd "$(dirname "$0")/.."

res=native/android/res
fg=native/android/icon-foreground.svg
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT

# Round icon for older launchers: the edge-to-edge paper cut to a circle.
sed -e 's|viewBox="-128 -128 768 768">|viewBox="0 0 512 512"><defs><clipPath id="c"><circle cx="256" cy="256" r="256"/></clipPath></defs><g clip-path="url(#c)">|' \
    -e 's|</svg>|</g></svg>|' "$fg" > "$tmp/round.svg"

# density  legacy-size  adaptive-layer-size (108dp)
while read -r density icon layer; do
  out="$res/mipmap-$density"
  mkdir -p "$out"
  rsvg-convert -w "$icon" -h "$icon" public/icon.svg -o "$out/ic_launcher.png"
  rsvg-convert -w "$icon" -h "$icon" "$tmp/round.svg" -o "$out/ic_launcher_round.png"
  rsvg-convert -w "$layer" -h "$layer" "$fg" -o "$out/ic_launcher_foreground.png"
done <<'EOF'
mdpi 48 108
hdpi 72 162
xhdpi 96 216
xxhdpi 144 324
xxxhdpi 192 432
EOF

echo "Android icons written to $res/mipmap-*"
