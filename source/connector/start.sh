#!/bin/sh
set -eu
if ! command -v node >/dev/null 2>&1; then
  echo 'Установите Node.js 22 или новее с https://nodejs.org/' >&2
  exit 1
fi
exec node "$(dirname "$0")/start.mjs"
