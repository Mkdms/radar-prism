#!/bin/sh
# Checks the agent's installer from start to finish inside a throwaway Alpine container.
# systemctl is a stub that records its calls, so this covers everything except systemd itself.
#   pnpm build:agent && pnpm test:install        (needs Docker)
#
# /srv is what the build made. /sites holds stand-ins for a panel, set up by run.mjs, each
# offering something else; "offer" picks which one answers on port 8000.
set -eu
step() { printf '\n== %s\n' "$*"; }
fail() {
  echo "FAIL: $*"
  exit 1
}
# A check that stops the run when it does not hold:  must "<what>" <command...>
must() {
  what="$1"
  shift
  if "$@"; then echo "$what: ok"; else fail "$what"; fi
}
# True when the text holds the words:  has "<text>" "<words>"
has() { printf '%s\n' "$1" | grep -q "$2"; }
mkdir -p /etc/systemd/system /usr/local/bin
printf '#!/bin/sh\necho "systemctl $*" >> /tmp/systemctl.log\n' > /usr/local/bin/systemctl
chmod +x /usr/local/bin/systemctl
apk add --no-cache openssl >/dev/null 2>&1 || fail "openssl could not be installed in this container (no network?), and everything here needs it"

serve() { ROOT="$2" nc -lk -s 127.0.0.1 -p "$1" -e /usr/local/bin/serve.sh & }
offer() { ln -sfn "/sites/$1" /panel; }
offer now
serve 8000 /panel
PANEL=http://127.0.0.1:8000
SETUP=/usr/local/sbin/prism-agent-setup
KEY="$(cat /sites/k1.b64)"
TOKEN="0123456789ab.$(head -c 96 /dev/urandom | base64 | tr -d '/+=\n' | cut -c1-43)"

# What the pasted lines do before they run anything: fetch the installer and its signature into a
# new directory, and check them against the key. Prints the directory. BusyBox's own wget fetches,
# so that the steps below can decide what the installer itself finds to download with.
fetched() {
  d="$(mktemp -d)"
  busybox wget -q -O "$d/install.sh" "$PANEL/agent/install.sh" || return 1
  busybox wget -q -O "$d/install.sh.sig" "$PANEL/agent/install.sh.sig" || return 1
  echo "$1" | base64 -d >"$d/install.key"
  openssl dgst -sha256 -verify "$d/install.key" -keyform DER -signature "$d/install.sh.sig" "$d/install.sh" >/dev/null 2>&1 || return 1
  echo "$d"
}
# Everything an install or an update may change, to see that a refused one changed nothing.
state() { cat "$SETUP" /usr/local/bin/prism-agent /etc/radar-prism/release.pub /etc/radar-prism/agent.env /etc/radar-prism/token /etc/systemd/system/prism-agent.service 2>&1 | sha256sum; }
nothing_installed() { [ ! -e /usr/local/bin/prism-agent ] && [ ! -e "$SETUP" ] && [ ! -e /etc/radar-prism ]; }

step "what the build made checks against the key it is served with"
base64 -d </srv/agent/release.pub >/tmp/build.key
for f in install.sh SHA256SUMS; do
  printf '%s: ' "$f"
  openssl dgst -sha256 -verify /tmp/build.key -keyform DER -signature "/srv/agent/$f.sig" "/srv/agent/$f"
done
(cd /srv/agent && sha256sum -c SHA256SUMS)
for arch in amd64 arm64; do
  must "the installer names the checksum of the $arch build" grep -q "^SUM_$arch='$(sha256sum "/srv/agent/prism-agent-linux-$arch" | cut -d' ' -f1)'\$" /srv/agent/install.sh
done
must "and its own version, $NOW" grep -q "^VERSION='$NOW'\$" /srv/agent/install.sh

step "the address the installer used to be at installs nothing"
if sh /srv/install.sh "$PANEL" 2>/tmp/old.err; then fail "the old address still does something"; fi
cat /tmp/old.err
must "it says so" grep -q 'nothing was changed' /tmp/old.err
must "nothing installed" nothing_installed

D="$(fetched "$KEY")" || fail "the installer the panel offers does not check against its key"

step "refuses a plain http panel"
if sh "$D/install.sh" http://example.com "$D/install.key"; then fail "took a panel over plain http"; fi

step "refuses to run from a pipe, where nothing can have checked it"
if PRISM_TOKEN="$TOKEN" sh -s -- "$PANEL" "$D/install.key" <"$D/install.sh" 2>/tmp/pipe.err; then fail "ran from a pipe"; fi
must "it says how it is run instead" grep -q 'not piped into a shell' /tmp/pipe.err
must "nothing installed" nothing_installed

step "refuses to run without the key, and with a key that did not sign it"
if PRISM_TOKEN="$TOKEN" sh "$D/install.sh" "$PANEL" 2>/dev/null; then fail "ran without a key"; fi
base64 -d </sites/k2.b64 >/tmp/other.key
if PRISM_TOKEN="$TOKEN" sh "$D/install.sh" "$PANEL" /tmp/other.key 2>/tmp/key.err; then fail "ran with a key that did not sign it"; fi
cat /tmp/key.err
must "it says so" grep -q 'does not carry a signature made with the key' /tmp/key.err
must "nothing installed" nothing_installed

step "an installer changed after it was signed, or signed with another key, does not pass the check the pasted lines make"
offer tampered
if fetched "$KEY" >/dev/null; then fail "a changed installer passed"; fi
echo "changed after signing: refused"
offer other
if fetched "$KEY" >/dev/null; then fail "an installer signed with another key passed"; fi
echo "signed with another key: refused"
offer now

step "refuses to download with a wget that is not GNU's (this container has only BusyBox's, which does not check certificates)"
if command -v curl >/dev/null 2>&1; then fail "curl is already here, so this step shows nothing"; fi
if PRISM_TOKEN="$TOKEN" sh "$D/install.sh" "$PANEL" "$D/install.key"; then fail "downloaded with BusyBox's wget"; fi
must "nothing installed" nothing_installed
step "downloads with GNU wget when there is no curl"
apk add --no-cache wget >/dev/null 2>&1 || fail "GNU wget could not be installed in this container (no network?)"
wget --version | head -n 1
PRISM_TOKEN="$TOKEN" sh "$D/install.sh" "$PANEL" "$D/install.key"
must "installed with wget" test -x /usr/local/bin/prism-agent
"$SETUP" uninstall
: >/tmp/systemctl.log
apk add --no-cache curl >/dev/null 2>&1 || fail "curl could not be installed in this container (no network?), and the rest needs it"
step "refuses something that is not a token"
if PRISM_TOKEN=nope sh "$D/install.sh" "$PANEL" "$D/install.key"; then fail "took something that is not a token"; fi
must "nothing installed yet" nothing_installed
step "no terminal and no token"
if sh "$D/install.sh" "$PANEL" "$D/install.key" </dev/null; then fail "installed without a token"; fi

step "install, with the command the panel gives to paste, as its copy button hands it over"
cat /sites/paste.sh
# Read into this shell, as a paste is, with the token in the environment because there is no terminal to ask on.
export PRISM_TOKEN="$TOKEN"
. /sites/paste.sh
unset PRISM_TOKEN
ls -la /etc/radar-prism /usr/local/bin/prism-agent "$SETUP"
id prism-agent
grep prism-agent /etc/passwd
echo "--- agent.env"; cat /etc/radar-prism/agent.env
echo "--- systemctl calls"; cat /tmp/systemctl.log
echo "--- unit"; cat /etc/systemd/system/prism-agent.service
must "the pasted lines left the shell where it was" test "$(pwd)" = /

step "the key and the installer are kept, for updating with"
must "the release key is stored as it was given" test "$(cat /etc/radar-prism/release.pub)" = "$KEY"
modes="$(stat -c '%a %U:%G' /etc/radar-prism/release.pub "$SETUP" | tr '\n' ' ')"
must "root owns both, and only root can change them ($modes)" test "$modes" = "644 root:root 755 root:root "
must "prism-agent-setup is the installer that was checked" cmp -s "$D/install.sh" "$SETUP"

step "the account can read the token, others cannot"
su -s /bin/sh prism-agent -c 'cat /etc/radar-prism/token >/dev/null && echo "prism-agent: readable"'
if su -s /bin/sh nobody -c 'cat /etc/radar-prism/token' 2>/dev/null; then fail "another account read the token"; else echo "nobody: refused"; fi

step "the agent collects as the unprivileged account"
su -s /bin/sh prism-agent -c '/usr/local/bin/prism-agent -print' | tail -1 | cut -c1-330

step "the agent starts from the installed settings (no panel is listening for it, so it retries)"
su -s /bin/sh prism-agent -c 'set -a; . /etc/radar-prism/agent.env; set +a; timeout 3 /usr/local/bin/prism-agent' 2>&1 | head -3 || true

step "update: nothing to do while the panel offers what is installed"
: >/tmp/systemctl.log
out="$("$SETUP" update)"
echo "$out"
must "it says so" has "$out" "already at version $NOW"
must "and the service was left alone" test ! -s /tmp/systemctl.log

step "installing again: a token in the environment replaces the stored one; with none given and nobody to ask, the stored one stays"
OTHER="ba9876543210.$(head -c 96 /dev/urandom | base64 | tr -d '/+=\n' | cut -c1-43)"
out="$(PRISM_TOKEN="$OTHER" sh "$D/install.sh" "$PANEL" "$D/install.key")"
must "it says the token is replaced" has "$out" "Replacing the token stored"
must "the token given is the one stored" test "$(cat /etc/radar-prism/token)" = "$OTHER"
out="$(sh "$D/install.sh" "$PANEL" "$D/install.key" </dev/null)"
must "it says the token is kept" has "$out" "Keeping the token already stored"
must "and it is" test "$(cat /etc/radar-prism/token)" = "$OTHER"
# The first token again, for the steps that follow.
PRISM_TOKEN="$TOKEN" sh "$D/install.sh" "$PANEL" "$D/install.key" >/dev/null
must "the first token is back" test "$(cat /etc/radar-prism/token)" = "$TOKEN"

step "update: a newer installer signed with the trusted key is run, and keeps the token, a hand-set PRISM_PING and a hand-set PRISM_INTERVAL"
must "the interval is offered, commented out" grep -q '^#PRISM_INTERVAL=2s' /etc/radar-prism/agent.env
if grep -q PRISM_PING /etc/radar-prism/agent.env; then fail "the settings file offers latency targets, which this version's panel does not show"; fi
sed -i 's/^#PRISM_INTERVAL=.*/PRISM_INTERVAL=5s/' /etc/radar-prism/agent.env
echo 'PRISM_PING=self=127.0.0.1:8000' >> /etc/radar-prism/agent.env
offer a
out="$("$SETUP" update)"
echo "$out"
must "it went from $NOW to $A" has "$out" "Going from $NOW to $A"
must "prism-agent-setup is now the $A installer" grep -q "^VERSION='$A'\$" "$SETUP"
must "the latency target was kept, once" test "$(grep -c PRISM_PING /etc/radar-prism/agent.env)" = 1
must "the interval was kept, once" test "$(grep -c PRISM_INTERVAL /etc/radar-prism/agent.env)$(grep '^PRISM_INTERVAL=5s' /etc/radar-prism/agent.env)" = "1PRISM_INTERVAL=5s"
su -s /bin/sh prism-agent -c 'set -a; . /etc/radar-prism/agent.env; set +a; timeout 3 /usr/local/bin/prism-agent' 2>&1 | grep -q 'every 5s' && echo "the agent reports every 5s: ok" || fail "the agent does not report every 5s"
if su -s /bin/sh prism-agent -c 'set -a; . /etc/radar-prism/agent.env; set +a; PRISM_INTERVAL=5 timeout 3 /usr/local/bin/prism-agent' 2>/dev/null; then fail "an interval without a unit was accepted"; else echo "an interval without a unit is refused: ok"; fi
must "token unchanged" test "$(cat /etc/radar-prism/token)" = "$TOKEN"
must "the release key unchanged" test "$(cat /etc/radar-prism/release.pub)" = "$KEY"
su -s /bin/sh prism-agent -c 'set -a; . /etc/radar-prism/agent.env; set +a; /usr/local/bin/prism-agent -print' | tail -1 | grep -o '"ping".*'

step "update: an installer signed with another key is refused, and nothing changes"
before="$(state)"
offer other
if "$SETUP" update 2>/tmp/update.err; then fail "took an installer signed with another key"; fi
cat /tmp/update.err
must "it says whose signature is missing" grep -q 'not signed by the release key this machine has trusted' /tmp/update.err
must "nothing changed" test "$before" = "$(state)"

step "update: an installer changed after it was signed is refused"
offer tampered
if "$SETUP" update 2>/dev/null; then fail "took an installer that was changed after signing"; fi
must "nothing changed" test "$before" = "$(state)"

step "update: versions are compared as numbers ($B is newer than $A, though it sorts before it as text)"
offer b
out="$("$SETUP" update)"
must "it went from $A to $B" has "$out" "Going from $A to $B"

step "update: an older version is refused, unless asked for"
before="$(state)"
offer a
if "$SETUP" update 2>/tmp/update.err; then fail "went back to an older version without being asked"; fi
cat /tmp/update.err
must "it says the offer is older" grep -q "offers version $A, which is older than the $B" /tmp/update.err
must "nothing changed" test "$before" = "$(state)"
out="$("$SETUP" update --downgrade)"
must "asked to, it went back from $B to $A" has "$out" "Going from $B to $A"
if "$SETUP" update --sideways 2>/dev/null; then fail "took an option it does not have"; fi

step "update: an agent that is not the one the installer names is refused"
before="$(state)"
offer badagent
if "$SETUP" update 2>/tmp/update.err; then fail "installed an agent the installer was not signed for"; fi
cat /tmp/update.err
must "it says so" grep -q 'not the one this installer was signed for' /tmp/update.err
must "nothing changed" test "$before" = "$(state)"

step "update: a panel built without the agent"
offer empty
if "$SETUP" update 2>/dev/null; then fail "updated from a panel that offers no installer"; fi
must "nothing changed" test "$before" = "$(state)"
offer now

step "uninstall says so when something could not be removed"
mkdir -p /tmp/stuck && for tool in userdel deluser; do printf '#!/bin/sh\nexit 1\n' > /tmp/stuck/$tool; chmod +x /tmp/stuck/$tool; done
cp -a /etc/radar-prism /tmp/kept-settings && cp /usr/local/bin/prism-agent /tmp/kept-agent && cp /etc/systemd/system/prism-agent.service /tmp/kept-unit && cp "$SETUP" /tmp/kept-setup
if PATH="/tmp/stuck:$PATH" "$SETUP" uninstall 2>/tmp/uninstall.err; then fail "reported a clean removal with the account still there"; fi
cat /tmp/uninstall.err
must "named what is left" grep -q 'could not remove: account:prism-agent' /tmp/uninstall.err

step "uninstall, with nothing asked of the panel"
# Put back what the refused removal took, and add what an admin or a broken update may leave behind.
cp -a /tmp/kept-settings /etc/radar-prism && cp /tmp/kept-agent /usr/local/bin/prism-agent && cp /tmp/kept-unit /etc/systemd/system/prism-agent.service && cp /tmp/kept-setup "$SETUP"
mkdir -p /etc/systemd/system/prism-agent.service.d /etc/systemd/system/multi-user.target.wants
echo '[Service]' > /etc/systemd/system/prism-agent.service.d/override.conf
ln -sf /etc/systemd/system/prism-agent.service /etc/systemd/system/multi-user.target.wants/prism-agent.service
echo x > /usr/local/bin/prism-agent.new
echo x > "$SETUP.new"
: >/tmp/systemctl.log
# The panel has nothing to offer while it runs: removing must not need it.
offer nowhere
"$SETUP" uninstall
offer now
for f in /etc/radar-prism /usr/local/bin/prism-agent /usr/local/bin/prism-agent.new "$SETUP" "$SETUP.new" /etc/systemd/system/prism-agent.service /etc/systemd/system/prism-agent.service.d; do
  if [ -e "$f" ]; then fail "still there: $f"; else echo "gone: $f"; fi
done
if [ -L /etc/systemd/system/multi-user.target.wants/prism-agent.service ]; then fail "the start-at-boot link is still there"; else echo "gone: start-at-boot link"; fi
if id prism-agent >/dev/null 2>&1; then fail "account still there"; else echo "gone: account"; fi
if grep -q '^prism-agent:' /etc/group; then fail "group still there"; else echo "gone: group"; fi
echo "--- systemctl calls"; cat /tmp/systemctl.log
must "systemd was told to forget the service" grep -q 'reset-failed prism-agent.service' /tmp/systemctl.log

step "uninstall again, with nothing left to remove"
sh "$D/install.sh" uninstall
if "$SETUP" update 2>/dev/null; then fail "prism-agent-setup is still there"; else echo "update has nothing to run: ok"; fi

step "an agent that 0.2.7 installed is brought up by the pasted command, and keeps its token and settings"
if [ -f /sites/old/install.sh ]; then
  serve 8003 /sites/old
  # As it was installed then: by that release's own installer, from a panel at another address.
  PRISM_TOKEN="$TOKEN" sh /sites/old/install.sh http://127.0.0.1:8003 >/dev/null
  from_before() { [ -x /usr/local/bin/prism-agent ] && [ ! -e /etc/radar-prism/release.pub ] && [ ! -e "$SETUP" ] && grep -q '^PRISM_SERVER=http://127.0.0.1:8003$' /etc/radar-prism/agent.env; }
  must "it is there as 0.2.7 left it: no release key, no prism-agent-setup" from_before
  sed -i 's/^#PRISM_INTERVAL=.*/PRISM_INTERVAL=5s/' /etc/radar-prism/agent.env
  # No token is given and there is no terminal: the one on the machine has to do.
  . /sites/paste.sh
  must "the token is the one it had" test "$(cat /etc/radar-prism/token)" = "$TOKEN"
  must "the interval set by hand is kept" grep -q '^PRISM_INTERVAL=5s$' /etc/radar-prism/agent.env
  must "the release key is on the machine now" test "$(cat /etc/radar-prism/release.pub)" = "$KEY"
  must "and so is prism-agent-setup, at this version" grep -q "^VERSION='$NOW'\$" "$SETUP"
  must "its settings name the panel it was installed from this time" grep -q '^PRISM_SERVER=http://127.0.0.1:8000$' /etc/radar-prism/agent.env
  out="$("$SETUP" update)"
  must "from here on an update is the one command on the machine" has "$out" "already at version $NOW"
  "$SETUP" uninstall >/dev/null
  must "and it is removed the same way" nothing_installed
else
  echo "SKIPPED: the installer of 0.2.7 is not here to install with"
fi

step "hidden prompt on a terminal (needs the 'script' tool; skipped when it cannot be installed)"
if apk add --no-cache util-linux-misc >/dev/null 2>&1 && command -v script >/dev/null 2>&1; then
  (sleep 2; printf '%s\n' "$TOKEN") | script -qec "sh $D/install.sh $PANEL $D/install.key" /dev/null | tr -d '\r' | head -8
  must "the token typed at the prompt was stored" test "$(cat /etc/radar-prism/token)" = "$TOKEN"
  ls -la /etc/radar-prism | sed -n 2,6p
  getent group prism-agent

  step "on a terminal, a machine that has a token is asked all the same, and Enter keeps it"
  out="$( (sleep 2; printf '\n') | script -qec "sh $D/install.sh $PANEL $D/install.key" /dev/null | tr -d '\r')"
  must "it asked, and said what Enter does" has "$out" "already has an agent token. Press Enter to keep it"
  must "it says the token is kept" has "$out" "Keeping the token already stored"
  must "and it is" test "$(cat /etc/radar-prism/token)" = "$TOKEN"

  step "on a terminal, a new token pasted at the prompt replaces the stored one"
  out="$( (sleep 2; printf '%s\n' "$OTHER") | script -qec "sh $D/install.sh $PANEL $D/install.key" /dev/null | tr -d '\r')"
  must "it says the token is replaced" has "$out" "Replacing the token stored"
  must "the token pasted is the one stored" test "$(cat /etc/radar-prism/token)" = "$OTHER"
  if has "$out" "$OTHER"; then fail "the token pasted was shown on the terminal"; else echo "the token pasted was not shown: ok"; fi

  step "on a terminal, an update asks for nothing and keeps the token"
  offer a
  out="$( (sleep 6) | script -qec "$SETUP update" /dev/null | tr -d '\r')"
  must "it went from $NOW to $A" has "$out" "Going from $NOW to $A"
  if has "$out" "Paste the agent token"; then fail "an update asked for a token"; else echo "it asked for nothing: ok"; fi
  must "the token is still the one stored" test "$(cat /etc/radar-prism/token)" = "$OTHER"
  offer now
else
  echo "SKIPPED: could not install 'script' in this container"
fi
echo; echo "ALL STEPS PASSED"
