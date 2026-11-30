#!/usr/bin/env bash
# Sync the release-safe tree from this repo to G:/dsh-leader-public and commit locally (no push).
# Usage: scripts/sync-public.sh [commit message]
set -euo pipefail
SRC="$(cd "$(dirname "$0")/.." && pwd)"
DST="${PUBLIC_TREE:-G:/dsh-leader-public}"
MSG="${1:-sync: release tree}"
FILES=(README.md README.zh.md LICENSE CHANGELOG.md CHANGELOG.zh.md package.json cordis.patch.yml protocol.default.md protocol.zh.md index.js client.js .gitignore)
DIRS=(lib assets test)
mkdir -p "$DST"
for f in "${FILES[@]}"; do [ -e "$SRC/$f" ] && cp "$SRC/$f" "$DST/$f"; done
for d in "${DIRS[@]}"; do [ -d "$SRC/$d" ] && { mkdir -p "$DST/$d"; cp -r "$SRC/$d/." "$DST/$d/"; }; done
cd "$DST"
git add -A
git diff --cached --quiet || git -c user.name="MYCAIGC" -c user.email="feigo313@qq.com" commit -q -m "$MSG"
git log --oneline -1
