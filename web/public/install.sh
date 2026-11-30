#!/bin/sh
# Radar Prism agent installer, for Linux with systemd.
#
#   Install or update:  curl -fsSL https://PANEL/install.sh | sudo sh -s -- https://PANEL
#   Remove:             curl -fsSL https://PANEL/install.sh | sudo sh -s -- uninstall
#
# What it does, and nothing else:
#   1. downloads the agent for this CPU from the panel and checks its SHA-256
#   2. creates the system account "prism-agent", which has no shell and no password
#   3. asks for the agent token on the terminal, so it stays out of the shell history,
#      and stores it in /etc/radar-prism/token, readable only by root and that account
#   4. installs a systemd service that runs the agent as that account
# The agent is never run as root, by this script or by the service.
#
# The agent reports system counters to the panel and takes no commands from it.
# Running this again updates the agent and keeps the stored token and settings.
#
# The checksum comes from the same panel as the agent, so it catches a broken
# download, not a panel that was taken over. Only run this for a panel you trust.
set -eu

BIN=/usr/local/bin/prism-agent
ETC=/etc/radar-prism
UNIT=/etc/systemd/system/prism-agent.service
ACCOUNT=prism-agent

say() { printf '%s\n' "$*"; }
die() {
  printf 'install: %s\n' "$*" >&2
  exit 1
}

# A script piped into sh runs line by line as it arrives. Everything from here on
# is one function, called on the last line, so a download that breaks off
# part-way runs nothing instead of half an install.
main() {
[ "$(id -u)" = 0 ] || die "run this as root, for example with sudo"
[ "$(uname -s)" = Linux ] || die "this installer is for Linux; on other systems start the agent by hand"
command -v systemctl >/dev/null 2>&1 || die "systemd was not found; start the agent by hand or under your own service manager"

if [ "${1:-}" = uninstall ]; then
  # Everything the installer put on this machine, and what systemd keeps about the service.
  systemctl disable --now prism-agent.service >/dev/null 2>&1 || true
  rm -f "$UNIT" "$BIN" "$BIN.new" /etc/systemd/system/multi-user.target.wants/prism-agent.service
  rm -rf "$UNIT.d" "$ETC"
  systemctl daemon-reload
  # A service that had failed stays listed until it is forgotten.
  systemctl reset-failed prism-agent.service >/dev/null 2>&1 || true
  if id "$ACCOUNT" >/dev/null 2>&1; then
    userdel "$ACCOUNT" >/dev/null 2>&1 || deluser "$ACCOUNT" >/dev/null 2>&1 || true
  fi
  if grep -q "^$ACCOUNT:" /etc/group 2>/dev/null; then
    groupdel "$ACCOUNT" >/dev/null 2>&1 || delgroup "$ACCOUNT" >/dev/null 2>&1 || true
  fi

  # Say what is still there instead of claiming a clean removal.
  LEFT=""
  for f in "$UNIT" "$UNIT.d" "$BIN" "$BIN.new" "$ETC"; do
    if [ -e "$f" ]; then LEFT="$LEFT $f"; fi
  done
  if id "$ACCOUNT" >/dev/null 2>&1; then LEFT="$LEFT account:$ACCOUNT"; fi
  if grep -q "^$ACCOUNT:" /etc/group 2>/dev/null; then LEFT="$LEFT group:$ACCOUNT"; fi
  [ -z "$LEFT" ] || die "could not remove:$LEFT"

  say "The Radar Prism agent was removed from this machine:"
  say "  its service      $UNIT"
  say "  its program      $BIN"
  say "  its settings     $ETC (with the token)"
  say "  its account      $ACCOUNT"
  say "Lines the agent wrote to the system journal stay until the journal rotates them out."
  exit 0
fi

PANEL="${1:-${PRISM_SERVER:-}}"
[ -n "$PANEL" ] || die "give the panel address, for example: sh -s -- https://prism.example.com"
PANEL="${PANEL%/}"
case "$PANEL" in
  https://?*) ;;
  http://127.0.0.1:* | http://localhost:*) ;; # a panel on this machine, for development
  *) die "the panel address must start with https://" ;;
esac

case "$(uname -m)" in
  x86_64 | amd64) ARCH=amd64 ;;
  aarch64 | arm64) ARCH=arm64 ;;
  *) die "there is no agent build for $(uname -m)" ;;
esac

if command -v curl >/dev/null 2>&1; then
  fetch() { curl -fsSL -o "$2" "$1"; }
elif wget --version 2>/dev/null | grep -q 'GNU Wget'; then
  # GNU wget only: the small wget built into BusyBox does not always check the panel's certificate.
  fetch() { wget -q -O "$2" "$1"; }
else
  die "curl or GNU wget is needed"
fi
command -v sha256sum >/dev/null 2>&1 || die "sha256sum is needed"

WORK="$(mktemp -d)"
restore_terminal() { :; }
cleanup() {
  restore_terminal
  rm -rf "$WORK"
}
trap cleanup EXIT
trap 'exit 130' INT TERM

FILE="prism-agent-linux-$ARCH"
say "Downloading $FILE from $PANEL"
fetch "$PANEL/agent/$FILE" "$WORK/$FILE" || die "could not download the agent from $PANEL"
fetch "$PANEL/agent/SHA256SUMS" "$WORK/SHA256SUMS" || die "could not download the checksums from $PANEL"
WANT="$(awk -v f="$FILE" '$2 == f { print $1 }' "$WORK/SHA256SUMS")"
[ -n "$WANT" ] || die "the panel does not offer $FILE; it may have been built without the agent"
GOT="$(sha256sum "$WORK/$FILE" | awk '{ print $1 }')"
[ "$WANT" = "$GOT" ] || die "the download does not match its checksum; nothing was installed"

# The token: from PRISM_TOKEN if set, else the one already stored, else ask.
TOKEN="${PRISM_TOKEN:-}"
if [ -z "$TOKEN" ] && [ -s "$ETC/token" ]; then
  TOKEN="$(cat "$ETC/token")"
  say "Keeping the token already stored in $ETC/token"
fi
if [ -z "$TOKEN" ]; then
  (: </dev/tty >/dev/tty) 2>/dev/null || die "there is no terminal to ask for the token on; set PRISM_TOKEN instead"
  printf 'Paste the agent token from the panel (it is not shown): ' >/dev/tty
  restore_terminal() { stty echo </dev/tty 2>/dev/null || true; }
  stty -echo </dev/tty 2>/dev/null || true
  IFS= read -r TOKEN </dev/tty || TOKEN=""
  restore_terminal
  restore_terminal() { :; }
  printf '\n' >/dev/tty
fi
TOKEN="$(printf '%s' "$TOKEN" | tr -d '[:space:]')"
printf '%s' "$TOKEN" | grep -Eq '^[0-9a-f]{12}\.[A-Za-z0-9_-]{43}$' || die "that does not look like an agent token; copy it again from the panel"

if ! id "$ACCOUNT" >/dev/null 2>&1; then
  NOLOGIN="$(command -v nologin || echo /bin/false)"
  if command -v useradd >/dev/null 2>&1; then
    useradd --system --user-group --no-create-home --home-dir /nonexistent --shell "$NOLOGIN" "$ACCOUNT"
  else
    addgroup -S "$ACCOUNT" 2>/dev/null || true
    adduser -S -D -H -h /nonexistent -s "$NOLOGIN" -G "$ACCOUNT" "$ACCOUNT"
  fi
fi
GROUP="$(id -gn "$ACCOUNT")"

umask 027
mkdir -p "$ETC"
chown root:"$GROUP" "$ETC"
chmod 0750 "$ETC"
printf '%s\n' "$TOKEN" >"$ETC/token"
chown root:"$GROUP" "$ETC/token"
chmod 0640 "$ETC/token"

# Settings. PRISM_PING and PRISM_INTERVAL lines set by hand are kept across updates.
KEEP=""
EVERY=""
if [ -f "$ETC/agent.env" ]; then
  KEEP="$(grep -E '^PRISM_PING=' "$ETC/agent.env" || true)"
  EVERY="$(grep -E '^PRISM_INTERVAL=' "$ETC/agent.env" || true)"
fi
{
  printf 'PRISM_SERVER=%s\n' "$PANEL"
  printf 'PRISM_TOKEN_FILE=%s\n' "$ETC/token"
  printf '# After changing anything below:  systemctl restart prism-agent\n'
  # Latency targets are not offered here yet: this version's panel does not show them. A line set by hand stays.
  if [ -n "$KEEP" ]; then
    printf '%s\n' "$KEEP"
  fi
  if [ -n "$EVERY" ]; then
    printf '%s\n' "$EVERY"
  else
    printf '# Time between reports, 1s to 1m. Longer costs the panel less of its daily allowance.\n'
    printf '#PRISM_INTERVAL=2s\n'
  fi
} >"$ETC/agent.env"
chown root:"$GROUP" "$ETC/agent.env"
chmod 0640 "$ETC/agent.env"

umask 022
cp "$WORK/$FILE" "$BIN.new"
chmod 0755 "$BIN.new"
mv -f "$BIN.new" "$BIN"

# A systemd that does not know a setting skips it, which is safe. Two settings are not safe to
# leave to that: before 232 "strict" is not a value it knows, and the file system would not be
# protected at all; before 239 it does not know the group "@system-service", and a filter it
# cannot read allows almost no system call, so the agent could not start.
SYSTEMD="$(systemctl --version 2>/dev/null | awk 'NR == 1 { print $2 + 0 }')"
[ -n "$SYSTEMD" ] || SYSTEMD=0
if [ "$SYSTEMD" -ge 232 ]; then
  PROTECT=strict
else
  PROTECT=full
fi
if [ "$SYSTEMD" -ge 239 ]; then
  CALLS="SystemCallFilter=@system-service
SystemCallErrorNumber=EPERM"
else
  CALLS="# No system call filter: systemd $SYSTEMD is older than 239 and does not know the group it names."
fi

cat >"$UNIT" <<UNIT_END
[Unit]
Description=Radar Prism agent
After=network-online.target
Wants=network-online.target

[Service]
User=$ACCOUNT
Group=$GROUP
EnvironmentFile=$ETC/agent.env
ExecStart=$BIN
Restart=always
RestartSec=5

# The agent reads system counters and talks to the panel. It needs nothing else.
NoNewPrivileges=yes
CapabilityBoundingSet=
AmbientCapabilities=
ProtectSystem=$PROTECT
ProtectHome=read-only
PrivateTmp=yes
PrivateDevices=yes
ProtectKernelTunables=yes
ProtectKernelModules=yes
ProtectKernelLogs=yes
ProtectControlGroups=yes
ProtectClock=yes
ProtectHostname=yes
RestrictAddressFamilies=AF_INET AF_INET6
RestrictNamespaces=yes
RestrictRealtime=yes
RestrictSUIDSGID=yes
LockPersonality=yes
MemoryDenyWriteExecute=yes
SystemCallArchitectures=native
$CALLS

[Install]
WantedBy=multi-user.target
UNIT_END

systemctl daemon-reload
systemctl enable prism-agent.service >/dev/null 2>&1 || true
systemctl restart prism-agent.service

# The downloaded program is not run here, not even to ask its version: this script is root,
# and the program is only ever started by systemd, as "$ACCOUNT" and inside the limits above.
say "The Radar Prism agent is installed and running as \"$ACCOUNT\"."
say "  Status:    systemctl status prism-agent"
say "  Log:       journalctl -u prism-agent -n 50"
say "  Settings:  $ETC/agent.env"
}

main "$@"
