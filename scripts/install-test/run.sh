#!/bin/sh
# Checks web/public/install.sh from start to finish inside a throwaway Alpine container.
# systemctl is a stub that records its calls, so this covers everything except systemd itself.
#   pnpm build:agent && pnpm test:install        (needs Docker)
set -eu
step() { printf '\n== %s\n' "$*"; }
mkdir -p /etc/systemd/system /usr/local/bin
printf '#!/bin/sh\necho "systemctl $*" >> /tmp/systemctl.log\n' > /usr/local/bin/systemctl
chmod +x /usr/local/bin/systemctl
serve() { ROOT="$2" nc -lk -s 127.0.0.1 -p "$1" -e /usr/local/bin/serve.sh & }
serve 8000 /srv
TOKEN="0123456789ab.$(head -c 96 /dev/urandom | base64 | tr -d '/+=\n' | cut -c1-43)"

step "refuses a plain http panel"
if sh /srv/install.sh http://example.com; then echo FAIL; exit 1; fi
step "refuses to download with a wget that is not GNU's (this container has only BusyBox's, which does not check certificates)"
if command -v curl >/dev/null 2>&1; then echo "FAIL: curl is already here, so this step shows nothing"; exit 1; fi
if PRISM_TOKEN="$TOKEN" sh /srv/install.sh http://127.0.0.1:8000; then echo FAIL; exit 1; fi
[ ! -e /usr/local/bin/prism-agent ] && echo "nothing installed: ok"
step "downloads with GNU wget when there is no curl"
apk add --no-cache wget >/dev/null 2>&1 || { echo "FAIL: GNU wget could not be installed in this container (no network?)"; exit 1; }
wget --version | head -n 1
PRISM_TOKEN="$TOKEN" sh /srv/install.sh http://127.0.0.1:8000
[ -x /usr/local/bin/prism-agent ] && echo "installed with wget: ok"
sh /srv/install.sh uninstall
: >/tmp/systemctl.log
apk add --no-cache curl >/dev/null 2>&1 || { echo "FAIL: curl could not be installed in this container (no network?), and the rest needs it"; exit 1; }
step "refuses something that is not a token"
if PRISM_TOKEN=nope sh /srv/install.sh http://127.0.0.1:8000; then echo FAIL; exit 1; fi
[ ! -e /usr/local/bin/prism-agent ] && echo "nothing installed yet: ok"
step "no terminal and no token"
if sh /srv/install.sh http://127.0.0.1:8000 </dev/null; then echo FAIL; exit 1; fi

step "install"
PRISM_TOKEN="$TOKEN" sh /srv/install.sh http://127.0.0.1:8000
ls -la /etc/radar-prism /usr/local/bin/prism-agent
id prism-agent
grep prism-agent /etc/passwd
echo "--- agent.env"; cat /etc/radar-prism/agent.env
echo "--- systemctl calls"; cat /tmp/systemctl.log
echo "--- unit"; cat /etc/systemd/system/prism-agent.service

step "the account can read the token, others cannot"
su -s /bin/sh prism-agent -c 'cat /etc/radar-prism/token >/dev/null && echo "prism-agent: readable"'
if su -s /bin/sh nobody -c 'cat /etc/radar-prism/token' 2>/dev/null; then echo FAIL; exit 1; else echo "nobody: refused"; fi

step "the agent collects as the unprivileged account"
su -s /bin/sh prism-agent -c '/usr/local/bin/prism-agent -print' | tail -1 | cut -c1-330

step "the agent starts from the installed settings (no panel is listening, so it retries)"
su -s /bin/sh prism-agent -c 'set -a; . /etc/radar-prism/agent.env; set +a; timeout 3 /usr/local/bin/prism-agent' 2>&1 | head -3 || true

step "running it again keeps the token, a hand-set PRISM_PING and a hand-set PRISM_INTERVAL"
grep -q '^#PRISM_INTERVAL=2s' /etc/radar-prism/agent.env && echo "the interval is offered, commented out: ok"
if grep -q PRISM_PING /etc/radar-prism/agent.env; then echo "FAIL: the settings file offers latency targets, which this version's panel does not show"; exit 1; fi
sed -i 's/^#PRISM_INTERVAL=.*/PRISM_INTERVAL=5s/' /etc/radar-prism/agent.env
echo 'PRISM_PING=self=127.0.0.1:8000' >> /etc/radar-prism/agent.env
sh /srv/install.sh http://127.0.0.1:8000
grep -c PRISM_PING /etc/radar-prism/agent.env; grep '^PRISM_PING' /etc/radar-prism/agent.env
[ "$(grep -c PRISM_INTERVAL /etc/radar-prism/agent.env)" = 1 ] && grep '^PRISM_INTERVAL=5s' /etc/radar-prism/agent.env
su -s /bin/sh prism-agent -c 'set -a; . /etc/radar-prism/agent.env; set +a; timeout 3 /usr/local/bin/prism-agent' 2>&1 | grep -q 'every 5s' && echo "the agent reports every 5s: ok"
if su -s /bin/sh prism-agent -c 'set -a; . /etc/radar-prism/agent.env; set +a; PRISM_INTERVAL=5 timeout 3 /usr/local/bin/prism-agent' 2>/dev/null; then echo "FAIL: an interval without a unit was accepted"; exit 1; else echo "an interval without a unit is refused: ok"; fi
[ "$(cat /etc/radar-prism/token)" = "$TOKEN" ] && echo "token unchanged: ok"
su -s /bin/sh prism-agent -c 'set -a; . /etc/radar-prism/agent.env; set +a; /usr/local/bin/prism-agent -print' | tail -1 | grep -o '"ping".*'

step "a damaged download is refused"
mkdir -p /bad/agent && cp /srv/agent/SHA256SUMS /bad/agent/ && cp /srv/agent/prism-agent-linux-amd64 /bad/agent/ && echo x >> /bad/agent/prism-agent-linux-amd64
serve 8001 /bad
before="$(sha256sum /usr/local/bin/prism-agent)"
if sh /srv/install.sh http://127.0.0.1:8001; then echo FAIL; exit 1; fi
[ "$before" = "$(sha256sum /usr/local/bin/prism-agent)" ] && echo "installed agent untouched: ok"

step "a panel built without the agent"
mkdir -p /empty/agent && echo '<html>' > /empty/agent/SHA256SUMS && echo '<html>' > /empty/agent/prism-agent-linux-amd64
serve 8002 /empty
if sh /srv/install.sh http://127.0.0.1:8002; then echo FAIL; exit 1; fi

step "uninstall says so when something could not be removed"
mkdir -p /tmp/stuck && for tool in userdel deluser; do printf '#!/bin/sh\nexit 1\n' > /tmp/stuck/$tool; chmod +x /tmp/stuck/$tool; done
cp -a /etc/radar-prism /tmp/kept-settings && cp /usr/local/bin/prism-agent /tmp/kept-agent && cp /etc/systemd/system/prism-agent.service /tmp/kept-unit
if PATH="/tmp/stuck:$PATH" sh /srv/install.sh uninstall 2>/tmp/uninstall.err; then echo "FAIL: reported a clean removal with the account still there"; exit 1; fi
cat /tmp/uninstall.err; grep -q 'could not remove: account:prism-agent' /tmp/uninstall.err && echo "named what is left: ok"

step "uninstall"
# Put back what the refused removal took, and add what an admin or a broken update may leave behind.
cp -a /tmp/kept-settings /etc/radar-prism && cp /tmp/kept-agent /usr/local/bin/prism-agent && cp /tmp/kept-unit /etc/systemd/system/prism-agent.service
mkdir -p /etc/systemd/system/prism-agent.service.d /etc/systemd/system/multi-user.target.wants
echo '[Service]' > /etc/systemd/system/prism-agent.service.d/override.conf
ln -sf /etc/systemd/system/prism-agent.service /etc/systemd/system/multi-user.target.wants/prism-agent.service
echo x > /usr/local/bin/prism-agent.new
: >/tmp/systemctl.log
sh /srv/install.sh uninstall
for f in /etc/radar-prism /usr/local/bin/prism-agent /usr/local/bin/prism-agent.new /etc/systemd/system/prism-agent.service /etc/systemd/system/prism-agent.service.d; do
  if [ -e "$f" ]; then echo "FAIL: still there: $f"; exit 1; else echo "gone: $f"; fi
done
if [ -L /etc/systemd/system/multi-user.target.wants/prism-agent.service ]; then echo "FAIL: the start-at-boot link is still there"; exit 1; else echo "gone: start-at-boot link"; fi
if id prism-agent >/dev/null 2>&1; then echo "FAIL: account still there"; exit 1; else echo "gone: account"; fi
if grep -q '^prism-agent:' /etc/group; then echo "FAIL: group still there"; exit 1; else echo "gone: group"; fi
echo "--- systemctl calls"; cat /tmp/systemctl.log
grep -q 'reset-failed prism-agent.service' /tmp/systemctl.log && echo "systemd was told to forget the service: ok"

step "uninstall again, with nothing left to remove"
sh /srv/install.sh uninstall

step "hidden prompt on a terminal (needs the 'script' tool; skipped when it cannot be installed)"
if apk add --no-cache util-linux-misc >/dev/null 2>&1 && command -v script >/dev/null 2>&1; then
  (sleep 2; printf '%s\n' "$TOKEN") | script -qec "sh /srv/install.sh http://127.0.0.1:8000" /dev/null | tr -d '\r' | head -8
  [ "$(cat /etc/radar-prism/token)" = "$TOKEN" ] && echo "token typed at the prompt was stored: ok"
  ls -la /etc/radar-prism | sed -n 2,5p
  getent group prism-agent
else
  echo "SKIPPED: could not install 'script' in this container"
fi
echo; echo "ALL STEPS PASSED"
