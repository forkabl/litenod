#!/bin/sh
set -eu
main() {
  umask 077
  origin={{origin}}
  skill={{skill}}
  approver={{approver}}
  fail() { printf '%s\n' "$1" >&2; exit 1; }
  [ "$#" -eq 1 ] || fail 'Usage: sh install.sh <key>'
  key=$1
  case "$key" in ln_*) ;; *) fail 'Invalid litenod key format.' ;; esac
  rest=${key#ln_}
  id=${rest%%_*}
  secret=${rest#*_}
  [ "${#id}" -eq 16 ] && [ "${#secret}" -eq 43 ] || fail 'Invalid litenod key format.'
  case "$id" in *[!0-9a-f]*) fail 'Invalid litenod key format.' ;; esac
  case "$secret" in *[!A-Za-z0-9_-]*) fail 'Invalid litenod key format.' ;; esac
  command -v curl >/dev/null 2>&1 || fail 'curl is required.'
  status=$(printf 'Authorization: Bearer %s\n' "$key" | curl -sS -o /dev/null -w '%{http_code}' --connect-timeout 10 --max-time 30 -H @- "$origin/v1/me") || fail 'Could not reach litenod. Check your connection and try again.'
  case "$status" in
    200) ;;
    401) fail "Litenod rejected this key. It may have been revoked. Ask $approver for a new link." ;;
    *) fail "Litenod verification failed (HTTP $status). Nothing was installed." ;;
  esac

  # The key lives outside the skill, in a curl header file only this user can read.
  config_dir="$HOME/.config/litenod"
  config="$config_dir/$skill.key"
  [ ! -L "$config" ] || fail "$config is a symlink. It was not changed, so your key cannot land in a linked dotfiles repository."
  mkdir -p "$config_dir"
  staged=$(mktemp "$config_dir/.$skill.XXXXXX")
  printf 'Authorization: Bearer %s\n' "$key" > "$staged"
  chmod 600 "$staged"
  mv -f "$staged" "$config"

  install_skill() {
    dir="$1/$skill"
    mkdir -p "$dir"
    cat > "$dir/SKILL.md" <<'LITENOD_SKILL_MD'
{{skill_md}}
LITENOD_SKILL_MD
    cat > "$dir/litenod.sh" <<'LITENOD_HELPER'
{{helper}}
LITENOD_HELPER
    chmod 700 "$dir/litenod.sh"
    chmod 644 "$dir/SKILL.md"
  }
  install_skill "$HOME/.claude/skills"
  printf 'Installed the %s skill for Claude Code.\n' "$skill"
  if command -v codex >/dev/null 2>&1 || [ -d "$HOME/.agents/skills" ]; then
    install_skill "$HOME/.agents/skills"
    printf 'Installed the %s skill for Codex.\n' "$skill"
  fi
  printf 'Saved your key to %s.\n' "$config"
  printf 'Next: start a new session in a repository and ask your agent to get the pull request approved by %s.\n' "$approver"
}
main "$@"
