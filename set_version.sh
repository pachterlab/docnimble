#!/bin/sh
# Set Docnimble's version (VERSION, which the app's Info.plist takes at build time). The release workflow refuses a
# tag that doesn't match it.
#
#   ./set_version.sh 0.2.0
set -eu
cd "$(dirname "$0")"
v="${1:?usage: ./set_version.sh X.Y.Z}"
echo "$v" | grep -Eq '^[0-9]+\.[0-9]+\.[0-9]+([-+][0-9A-Za-z.-]+)?$' || { echo "not a version: $v" >&2; exit 1; }
printf '%s\n' "$v" > VERSION
echo "version $v"
