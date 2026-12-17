#!/usr/bin/env bash
# Usage: update-lash.sh LASH_REPO REVISION [LABEL]
# Rebuilds vendor/lash-<label-or-rev12>.hpkg from a committed Lash revision with
# the toolchain on PATH, then prints the root to pin in ../hirsel.hcfg.
set -euo pipefail
repo=$1
rev=$(git -C "$repo" rev-parse --verify "$2^{commit}")
label=${3:-${rev:0:12}}
here=$(cd "$(dirname "$0")" && pwd)
work=$(mktemp -d "${TMPDIR:-/tmp}/lash-vendor.XXXXXX")
trap 'rm -rf "$work"' EXIT
git -C "$repo" archive --format=tar "$rev" | tar -x -C "$work"
hirsel vendor import "$work" --archive "$work/vendor/lash.hpkg-set" --package-store "$work/.packages"
out="$here/lash-$label.hpkg"
hirsel pack "$work/harness" --output "$out" --package-store "$work/.packages" --frozen
hirsel inspect "$out" --interface > /dev/null
git -C "$repo" show "$rev:LICENSE" > "$here/LICENSE"
git -C "$repo" show "$rev:vendor/LICENSE-APACHE" > "$here/LICENSE-APACHE"
echo "revision $rev"
echo "archive  vendor/lash-$label.hpkg"
sha256sum "$out"
