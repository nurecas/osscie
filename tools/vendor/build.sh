#!/usr/bin/env bash
# Rebuilds vendor/three.min.js and vendor/media.min.js from npm packages (pinned versions).
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"; root="$here/../.."; work="$(mktemp -d)"
cp "$here/three-entry.js" "$here/media-entry.js" "$work/"
cd "$work" && echo '{"name":"v","private":true,"type":"module"}' > package.json
npm install -q --no-audit --no-fund three@0.187.0 mp4-muxer@5.2.2 webm-muxer@5.1.4 gifenc@1.0.3 esbuild@0.25.12
npx esbuild three-entry.js --bundle --format=esm --minify --legal-comments=eof --target=es2022 --outfile="$root/vendor/three.min.js"
npx esbuild media-entry.js --bundle --format=esm --minify --legal-comments=eof --target=es2022 --outfile="$root/vendor/media.min.js"
