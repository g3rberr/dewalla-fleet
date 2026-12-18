#!/bin/sh
set -eu
dir=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
if ! command -v node >/dev/null 2>&1; then
  echo 'Установите Node.js 22 или новее с https://nodejs.org/' >&2
  exit 1
fi
helper="$dir/source/local/start.cjs"
if [ ! -f "$helper" ]; then helper="$dir/start.cjs"; fi
if [ ! -f "$helper" ]; then
  echo 'Распакуйте архив целиком, сохранив структуру папок.' >&2
  exit 1
fi
exec node "$helper" "$@"
