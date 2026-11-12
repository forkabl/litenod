#!/bin/sh
# Calls litenod with the key the installer saved. Prints the JSON response and
# exits non-zero when litenod refuses the request or fails.
set -eu
origin={{origin}}
config="$HOME/.config/litenod/"{{skill}}".key"
usage() {
  printf '%s\n' 'Usage: litenod.sh checks <pull-request-url> | approve <request.json> | me' >&2
  exit 2
}
[ -r "$config" ] || { printf 'No litenod key at %s. Run the install command from your litenod page again.\n' "$config" >&2; exit 1; }
response=$(mktemp)
trap 'rm -f "$response"' 0
call() {
  curl -sS -o "$response" -w '%{http_code}' --connect-timeout 10 --max-time 120 -H @"$config" "$@"
}
case "${1:-}" in
  me)
    [ "$#" -eq 1 ] || usage
    status=$(call "$origin/v1/me")
    ;;
  checks)
    [ "$#" -eq 2 ] || usage
    case "$2" in '' | *[!A-Za-z0-9_.:/#?=\&-]*) usage ;; esac
    status=$(printf '{"pr":"%s"}' "$2" | call -H 'Content-Type: application/json' --data-binary @- "$origin/v1/checks")
    ;;
  approve)
    [ "$#" -eq 2 ] && [ -r "$2" ] || usage
    status=$(call -H 'Content-Type: application/json' --data-binary @"$2" "$origin/v1/approvals")
    ;;
  *) usage ;;
esac
cat "$response"
printf '\n'
case "$status" in 2??) ;; *) exit 1 ;; esac
