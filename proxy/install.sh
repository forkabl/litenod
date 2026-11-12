#!/bin/sh
# Installs the litenod GitHub proxy as a launchd daemon that starts at boot and
# runs as the user who invoked sudo, using that user's `gh` login.
#
#   sudo ACCESS_TEAM_URL=https://<team>.cloudflareaccess.com ACCESS_AUD=<aud> \
#     ACCESS_CLIENT_ID=<service token client id> ALLOWED_REPOS='owner/*' sh proxy/install.sh
set -eu
fail() { printf '%s\n' "$1" >&2; exit 1; }
[ "$(id -u)" -eq 0 ] || fail 'Run with sudo.'
user=${SUDO_USER:-}
[ -n "$user" ] && [ "$user" != root ] || fail 'Run with sudo from your own account.'
: "${ACCESS_TEAM_URL:?}" "${ACCESS_AUD:?}" "${ACCESS_CLIENT_ID:?}" "${ALLOWED_REPOS:?}"
home=$(dscl . -read "/Users/$user" NFSHomeDirectory | awk '{print $2}')
server=$(cd "$(dirname "$0")" && pwd)/server.mjs
node=$(sudo -u "$user" -i command -v node) || fail 'node is not on your PATH.'
gh=$(sudo -u "$user" -i command -v gh) || fail 'gh is not on your PATH.'
sudo -u "$user" -i gh auth token >/dev/null || fail 'gh is not logged in.'
label=com.forkabl.litenod-proxy
plist=/Library/LaunchDaemons/$label.plist
log=$home/Library/Logs/litenod-proxy.log
touch "$log" && chown "$user" "$log"

xml() { printf '%s' "$1" | sed -e 's/&/\&amp;/g' -e 's/</\&lt;/g' -e 's/>/\&gt;/g'; }
cat > "$plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$label</string>
  <key>UserName</key><string>$(xml "$user")</string>
  <key>ProgramArguments</key>
  <array><string>$(xml "$node")</string><string>$(xml "$server")</string></array>
  <key>EnvironmentVariables</key>
  <dict>
    <key>HOME</key><string>$(xml "$home")</string>
    <key>PATH</key><string>$(xml "$(dirname "$gh")"):/usr/bin:/bin</string>
    <key>ACCESS_TEAM_URL</key><string>$(xml "$ACCESS_TEAM_URL")</string>
    <key>ACCESS_AUD</key><string>$(xml "$ACCESS_AUD")</string>
    <key>ACCESS_CLIENT_ID</key><string>$(xml "$ACCESS_CLIENT_ID")</string>
    <key>ALLOWED_REPOS</key><string>$(xml "$ALLOWED_REPOS")</string>
  </dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>StandardOutPath</key><string>$(xml "$log")</string>
  <key>StandardErrorPath</key><string>$(xml "$log")</string>
</dict>
</plist>
PLIST
chmod 644 "$plist"
launchctl bootout system "$plist" 2>/dev/null || :
launchctl bootstrap system "$plist"
printf 'Installed %s. Logs: %s\n' "$label" "$log"
