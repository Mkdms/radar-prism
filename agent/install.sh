#!/bin/sh
# Radar Prism agent installer, for Linux with systemd.
#
# This script is not piped into a shell. It is downloaded together with its
# signature and checked against the key that signs releases before anything
# runs as root. The panel's "Add server" dialog gives the lines to paste, with
# its own address and that key in them:
#
#   (cd "$(mktemp -d)" &&
#     curl -fsSLO https://PANEL/agent/install.sh -O https://PANEL/agent/install.sh.sig &&
#     echo KEY | base64 -d > install.key &&
#     openssl dgst -sha256 -verify install.key -keyform DER -signature install.sh.sig install.sh &&
#     sudo sh install.sh https://PANEL install.key)
#
# The script then stays on the machine as /usr/local/sbin/prism-agent-setup:
#
#   Update:  sudo /usr/local/sbin/prism-agent-setup update
#   Remove:  sudo /usr/local/sbin/prism-agent-setup uninstall
#
# What installing does, and nothing else:
#   1. checks itself once more against the key and the signature it came with
#   2. downloads the agent for this CPU from the panel and compares its SHA-256
#      with the one written below, which the signature on this script covers
#   3. creates the system account "prism-agent", which has no shell and no password
#   4. asks for the agent token on the terminal, so it stays out of the shell history,
#      and stores it in /etc/radar-prism/token, readable only by root and that account.
#      A machine that has a token is asked too, since the panel may have issued a new
#      one: pressing Enter keeps the one it has
#   5. keeps the key in /etc/radar-prism/release.pub and this script as
#      /usr/local/sbin/prism-agent-setup: later updates are checked with them
#   6. installs a systemd service that runs the agent as that account
# The agent is never run as root, by this script or by the service.
#
# An update fetches the panel's current installer and runs it only if it is
# signed by the key kept here and is not an older version than the one
# installed. It keeps the token and asks for nothing. The panel does not hold that key, so a panel that was taken over
# cannot give this machine a program of its own. Removing takes nothing from
# the panel at all.
#
# The agent reports system counters to the panel and takes no commands from it.
set -eu

# Written in when the agent is built: the version, and the SHA-256 of each build of that version.
VERSION='@VERSION@'
SUM_amd64='@SHA256_amd64@'
SUM_arm64='@SHA256_arm64@'

BIN=/usr/local/bin/prism-agent
SETUP=/usr/local/sbin/prism-agent-setup
ETC=/etc/radar-prism
TRUSTED=$ETC/release.pub
UNIT=/etc/systemd/system/prism-agent.service
ACCOUNT=prism-agent

say() { printf '%s\n' "$*"; }
die() {
  printf 'radar-prism: %s\n' "$*" >&2
  exit 1
}

HOWTO='this installer is checked against its signature before it runs as root, so it is
not piped into a shell and not started without the key. The lines to paste are in the
panel, under "Add server". They look like this, with the panel'"'"'s address and key in them:

  (cd "$(mktemp -d)" &&
    curl -fsSLO https://PANEL/agent/install.sh -O https://PANEL/agent/install.sh.sig &&
    echo KEY | base64 -d > install.key &&
    openssl dgst -sha256 -verify install.key -keyform DER -signature install.sh.sig install.sh &&
    sudo sh install.sh https://PANEL install.key)'

# True when the file carries a signature made with the key:  signed <key, as DER> <file> <signature>
signed() { openssl dgst -sha256 -verify "$1" -keyform DER -signature "$3" "$2" >/dev/null 2>&1; }

# True when version $1 is older than version $2.
older() {
  awk -v a="$1" -v b="$2" 'BEGIN {
    split(a, x, ".")
    split(b, y, ".")
    for (i = 1; i <= 3; i++) {
      if (x[i] + 0 < y[i] + 0) exit 0
      if (x[i] + 0 > y[i] + 0) exit 1
    }
    exit 1
  }'
}

# The token goes to the panel, and the agent comes from it: only over a connection nobody can read or alter.
check_panel() {
  case "$1" in
    https://?*) ;;
    http://127.0.0.1:* | http://localhost:*) ;; # a panel on this machine, for development
    *) die "the panel address must start with https://" ;;
  esac
}

# Sets up "fetch <address> <file>".
need_fetch() {
  if command -v curl >/dev/null 2>&1; then
    fetch() { curl -fsSL -o "$2" "$1"; }
  elif wget --version 2>/dev/null | grep -q 'GNU Wget'; then
    # GNU wget only: the small wget built into BusyBox does not always check the panel's certificate.
    fetch() { wget -q -O "$2" "$1"; }
  else
    die "curl or GNU wget is needed"
  fi
}

need() {
  for tool in "$@"; do
    command -v "$tool" >/dev/null 2>&1 || die "$tool is needed, and was not found on this machine"
  done
}

WORK=""
restore_terminal() { :; }
cleanup() {
  restore_terminal
  [ -z "$WORK" ] || rm -rf "$WORK"
}
workdir() {
  WORK="$(mktemp -d)"
  trap cleanup EXIT
  trap 'exit 130' INT TERM
}

do_uninstall() {
  # Everything the installer put on this machine, and what systemd keeps about the service.
  systemctl disable --now prism-agent.service >/dev/null 2>&1 || true
  rm -f "$UNIT" "$BIN" "$BIN.new" "$SETUP" "$SETUP.new" /etc/systemd/system/multi-user.target.wants/prism-agent.service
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
  for f in "$UNIT" "$UNIT.d" "$BIN" "$BIN.new" "$SETUP" "$SETUP.new" "$ETC"; do
    if [ -e "$f" ]; then LEFT="$LEFT $f"; fi
  done
  if id "$ACCOUNT" >/dev/null 2>&1; then LEFT="$LEFT account:$ACCOUNT"; fi
  if grep -q "^$ACCOUNT:" /etc/group 2>/dev/null; then LEFT="$LEFT group:$ACCOUNT"; fi
  [ -z "$LEFT" ] || die "could not remove:$LEFT"

  say "The Radar Prism agent was removed from this machine:"
  say "  its service      $UNIT"
  say "  its program      $BIN"
  say "  this script      $SETUP"
  say "  its settings     $ETC (with the token and the release key)"
  say "  its account      $ACCOUNT"
  say "Lines the agent wrote to the system journal stay until the journal rotates them out."
  exit 0
}

do_update() {
  DOWNGRADE=""
  case "${1:-}" in
    "") ;;
    --downgrade) DOWNGRADE=yes ;;
    *) die "unknown option \"$1\". The one there is: --downgrade" ;;
  esac
  if [ ! -s "$TRUSTED" ] || [ ! -s "$ETC/agent.env" ]; then
    die "there is no agent on this machine that this script installed ($TRUSTED or $ETC/agent.env is missing). Install it with the lines the panel gives under \"Add server\"."
  fi
  PANEL="$(sed -n 's/^PRISM_SERVER=//p' "$ETC/agent.env" | head -n 1)"
  [ -n "$PANEL" ] || die "$ETC/agent.env does not name the panel (PRISM_SERVER)"
  check_panel "$PANEL"
  need_fetch
  need openssl base64 sha256sum

  workdir
  base64 -d <"$TRUSTED" >"$WORK/install.key" 2>/dev/null || die "the release key in $TRUSTED cannot be read. Install again with the lines the panel gives under \"Add server\"."
  say "Asking $PANEL for its installer"
  fetch "$PANEL/agent/install.sh" "$WORK/install.sh" || die "could not download the installer from $PANEL"
  fetch "$PANEL/agent/install.sh.sig" "$WORK/install.sh.sig" || die "could not download the installer's signature from $PANEL"
  if ! signed "$WORK/install.key" "$WORK/install.sh" "$WORK/install.sh.sig"; then
    die "the installer that $PANEL offers is not signed by the release key this machine has trusted since the agent was installed ($TRUSTED). Nothing was changed.
radar-prism: if the panel now signs with another key on purpose, install again with the lines it gives under \"Add server\", after checking the key in them."
  fi
  NEW="$(sed -n "s/^VERSION='\([0-9][0-9]*\.[0-9][0-9]*\.[0-9][0-9]*\)'\$/\1/p" "$WORK/install.sh" | head -n 1)"
  [ -n "$NEW" ] || die "the installer that $PANEL offers does not say which version it is. Nothing was changed."
  if [ "$(sha256sum <"$WORK/install.sh")" = "$(sha256sum 2>/dev/null <"$0")" ]; then
    say "The agent is already at version $VERSION, which is what the panel offers."
    exit 0
  fi
  if older "$NEW" "$VERSION" && [ -z "$DOWNGRADE" ]; then
    die "the panel offers version $NEW, which is older than the $VERSION on this machine. Nothing was changed. If going back is what you want:  $SETUP update --downgrade"
  fi
  say "It is signed by the release key this machine trusts. Going from $VERSION to $NEW."
  # An update keeps the token that is here, and asks nobody for another.
  PRISM_KEEP_TOKEN=1 sh "$WORK/install.sh" "$PANEL" "$WORK/install.key" || exit $?
  exit 0
}

do_install() {
  PANEL="${1:-${PRISM_SERVER:-}}"
  GIVEN="${2:-}"
  [ -n "$PANEL" ] || die "$HOWTO"
  PANEL="${PANEL%/}"
  check_panel "$PANEL"

  # Run from a pipe, $0 is the shell and there is no signature beside it.
  if [ ! -f "$0" ] || [ ! -f "$0.sig" ] || [ -z "$GIVEN" ] || [ ! -f "$GIVEN" ]; then
    die "$HOWTO"
  fi
  need openssl base64 sha256sum
  # Checked before this script ran, by whoever ran it. Checked here as well, so that the key kept
  # for later updates is known to be the one this installer was signed with.
  signed "$GIVEN" "$0" "$0.sig" || die "this installer does not carry a signature made with the key in $GIVEN. Nothing was installed."

  case "$(uname -m)" in
    x86_64 | amd64)
      ARCH=amd64
      WANT="$SUM_amd64"
      ;;
    aarch64 | arm64)
      ARCH=arm64
      WANT="$SUM_arm64"
      ;;
    *) die "there is no agent build for $(uname -m)" ;;
  esac
  printf '%s' "$WANT" | grep -Eq '^[0-9a-f]{64}$' || die "this copy of the installer was not made by a build of the agent, and names no checksum for it"
  need_fetch

  workdir
  FILE="prism-agent-linux-$ARCH"
  say "Downloading $FILE $VERSION from $PANEL"
  fetch "$PANEL/agent/$FILE" "$WORK/$FILE" || die "could not download the agent from $PANEL"
  GOT="$(sha256sum "$WORK/$FILE" | awk '{ print $1 }')"
  [ "$WANT" = "$GOT" ] || die "the agent that $PANEL offers is not the one this installer was signed for. Nothing was installed."

  # The token: from PRISM_TOKEN if set, else asked for on the terminal. A machine that has one stored
  # is asked all the same, because the panel may have issued a new one and the old would no longer
  # connect: an empty answer keeps the stored one. It is kept without asking where there is nobody to
  # ask, and on an update, which changes the program and nothing else.
  TOKEN="${PRISM_TOKEN:-}"
  STORED=""
  if [ -s "$ETC/token" ]; then STORED="$(cat "$ETC/token")"; fi
  if [ -z "$TOKEN" ] && [ -n "$STORED" ]; then
    if [ -n "${PRISM_KEEP_TOKEN:-}" ] || ! (: </dev/tty >/dev/tty) 2>/dev/null; then TOKEN="$STORED"; fi
  fi
  if [ -z "$TOKEN" ]; then
    (: </dev/tty >/dev/tty) 2>/dev/null || die "there is no terminal to ask for the token on; set PRISM_TOKEN instead"
    if [ -n "$STORED" ]; then
      printf 'This machine already has an agent token. Press Enter to keep it, or paste a new one from the panel (it is not shown): ' >/dev/tty
    else
      printf 'Paste the agent token from the panel (it is not shown): ' >/dev/tty
    fi
    restore_terminal() { stty echo </dev/tty 2>/dev/null || true; }
    stty -echo </dev/tty 2>/dev/null || true
    IFS= read -r TOKEN </dev/tty || TOKEN=""
    restore_terminal
    restore_terminal() { :; }
    printf '\n' >/dev/tty
    TOKEN="$(printf '%s' "$TOKEN" | tr -d '[:space:]')"
    if [ -z "$TOKEN" ]; then TOKEN="$STORED"; fi
  fi
  TOKEN="$(printf '%s' "$TOKEN" | tr -d '[:space:]')"
  printf '%s' "$TOKEN" | grep -Eq '^[0-9a-f]{12}\.[A-Za-z0-9_-]{43}$' || die "that does not look like an agent token; copy it again from the panel"
  if [ -n "$STORED" ]; then
    if [ "$TOKEN" = "$STORED" ]; then
      say "Keeping the token already stored in $ETC/token"
    else
      say "Replacing the token stored in $ETC/token with the one given"
    fi
  fi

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
  # The key the next update has to be signed with, as the one line it is written as everywhere else.
  KEYLINE="$(base64 <"$GIVEN" | tr -d '\n')"
  if [ -s "$TRUSTED" ] && [ "$(cat "$TRUSTED")" != "$KEYLINE" ]; then
    say "Note: until now this machine trusted another release key. It is replaced by the one given."
  fi
  printf '%s\n' "$KEYLINE" >"$TRUSTED.new"
  chown 0:0 "$TRUSTED.new"
  chmod 0644 "$TRUSTED.new"
  mv -f "$TRUSTED.new" "$TRUSTED"

  cp "$WORK/$FILE" "$BIN.new"
  chmod 0755 "$BIN.new"
  mv -f "$BIN.new" "$BIN"

  # This script, to update and to remove with. Copied into place and then renamed, as the agent is,
  # so that a file already there and in use is replaced whole.
  mkdir -p "${SETUP%/*}"
  cp "$0" "$SETUP.new"
  chown 0:0 "$SETUP.new"
  chmod 0755 "$SETUP.new"
  mv -f "$SETUP.new" "$SETUP"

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
  say "The Radar Prism agent $VERSION is installed and running as \"$ACCOUNT\"."
  say "  Status:    systemctl status prism-agent"
  say "  Log:       journalctl -u prism-agent -n 50"
  say "  Settings:  $ETC/agent.env"
  say "  Update:    $SETUP update"
  say "  Remove:    $SETUP uninstall"
}

# A shell reads a script as it goes. Everything above is functions and this is the
# last line, so a file that was cut short runs nothing instead of half an install.
main() {
  [ "$(id -u)" = 0 ] || die "run this as root, for example with sudo"
  [ "$(uname -s)" = Linux ] || die "this installer is for Linux; on other systems start the agent by hand"
  command -v systemctl >/dev/null 2>&1 || die "systemd was not found; start the agent by hand or under your own service manager"
  case "${1:-}" in
    uninstall) do_uninstall ;;
    update)
      shift
      do_update "$@"
      ;;
    *) do_install "$@" ;;
  esac
}

main "$@"
