#!/bin/sh
PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
export PATH
if ! /bin/sh "$(dirname "$0")/start.sh" "$@"; then
  printf '\nНажмите Enter, чтобы закрыть окно. '
  read -r line
  exit 1
fi
