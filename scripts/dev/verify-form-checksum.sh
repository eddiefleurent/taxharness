#!/usr/bin/env bash
set -euo pipefail

name="$1"
file="$2"
manifest="$3"
entry="$(awk -v name="$name" '$2 == name { print }' "$manifest")"
if ! [[ "$entry" =~ ^[0-9a-f]{64}\ \ (states/)?[a-zA-Z0-9._-]+\.pdf$ ]] || [ "${entry:66}" != "$name" ]; then
  echo "Error: missing or duplicate checksum for ${name}" >&2
  exit 1
fi
sha256_hash() {
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$1" | awk '{ print $1 }'
  elif command -v shasum >/dev/null 2>&1; then
    shasum -a 256 "$1" | awk '{ print $1 }'
  else
    echo "Error: neither sha256sum nor shasum is available" >&2
    return 1
  fi
}

actual="$(sha256_hash "$file")"
if [ "${actual}" != "${entry:0:64}" ]; then
  echo "Error: SHA-256 mismatch for ${name}" >&2
  exit 1
fi
