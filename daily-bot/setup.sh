#!/bin/bash
# Run on the Mac. Asks for the two keys, tests them, then schedules the bot.
# Run it again any time to replace a key; press return to keep the one you have.
# With a telegram.env here it also schedules messages about deploys. `./setup.sh telegram` does only that.
set -euo pipefail
cd "$(dirname "$0")"
umask 077
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"

here="$(pwd)"
secrets="$here/secrets.env"
only="${1:-}"

saved() { [ -f "$secrets" ] && sed -n "s/^$1=//p" "$secrets" || true; }

ask() {
  local current value
  current="$(saved "$1")"
  read -rsp "$2${current:+ (return keeps the saved one)}: " value
  echo >&2
  printf '%s' "${value:-$current}" | tr -d '[:space:]'
}

# Runs one of the scripts here on a schedule: schedule <label> <script> <log> <when, as plist lines>
schedule() {
  local plist="$HOME/Library/LaunchAgents/$1.plist"
  mkdir -p logs "$HOME/Library/LaunchAgents"
  cat > "$plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$1</string>
  <key>ProgramArguments</key>
  <array>
    <string>$(command -v node)</string>
    <string>--env-file=$secrets</string>
    <string>$here/$2</string>
  </array>
  $4
  <key>RunAtLoad</key><true/>
  <key>ProcessType</key><string>Background</string>
  <key>StandardOutPath</key><string>$here/logs/$3</string>
  <key>StandardErrorPath</key><string>$here/logs/$3</string>
</dict>
</plist>
PLIST
  chmod 644 "$plist"
  plutil -lint -s "$plist"
  launchctl bootout "gui/$UID/$1" 2>/dev/null || true
  launchctl bootstrap "gui/$UID" "$plist"
}

ask_for_keys() {
  echo "GitHub token: fine-grained, JSDecloak only, Contents read and write."
  github="$(ask GITHUB_TOKEN 'GitHub token')"
  case "$github" in
    github_pat_*) ;;
    ghp_*) echo "That is a classic token, which reaches every repo you have. Make a fine-grained one."; exit 1 ;;
    *) echo "That doesn't look like a fine-grained token. They start with github_pat_."; exit 1 ;;
  esac

  echo "Claude API key: from platform.claude.com/keys/api-keys, scoped to one workspace."
  anthropic="$(ask ANTHROPIC_API_KEY 'Claude API key')"
  case "$anthropic" in
    sk-ant-admin*) echo "That is an admin key, which can't write puzzles. Make a regular API key."; exit 1 ;;
    sk-ant-*) ;;
    *) echo "That doesn't look like a Claude API key. They start with sk-ant-."; exit 1 ;;
  esac

  printf 'GITHUB_TOKEN=%s\nANTHROPIC_API_KEY=%s\n' "$github" "$anthropic" > "$secrets"
  echo
}

if [ "$only" = telegram ] && [ ! -f telegram.env ]; then
  echo "There is no telegram.env here. Make one with TELEGRAM_BOT_TOKEN=... and TELEGRAM_CHAT_ID=... in it."
  exit 1
fi
[ "$only" = telegram ] || ask_for_keys
node --env-file="$secrets" bot.mjs check || { echo; echo "Not scheduled. Fix the line marked FAIL and run this again."; exit 1; }

echo
if [ "$only" != telegram ]; then
  schedule com.jsdecloak.daily bot.mjs bot.log \
    '<key>StartCalendarInterval</key><dict><key>Hour</key><integer>6</integer><key>Minute</key><integer>10</integer></dict>'
  echo "Scheduled: every day at 6:10, and once right now if a puzzle is missing."
  echo "Watch it: tail -f $here/logs/bot.log"
fi
if [ -f telegram.env ]; then
  schedule com.jsdecloak.deploys watch.mjs deploys.log '<key>StartInterval</key><integer>300</integer>'
  echo "Scheduled: a Telegram message within five minutes of every deploy."
fi
