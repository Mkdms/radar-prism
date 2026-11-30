#!/bin/sh
# Runs inside the "prism-test:vm" container: boots one cloud image as a whole
# machine under QEMU and waits until it answers over ssh as root.
#
#   vm-boot.sh <image name in /cache> <panel port on the Docker host>
#
# There is no hardware virtualisation inside Docker Desktop, so the machine is
# emulated in software. It takes a minute or two to boot. On CentOS 7 every new
# ssh session then takes 20 to 30 seconds to start, for a reason not found (the
# network, the shell and the clock are quick), so a full run there is slow.
# Afterwards:  ssh -F /vm/ssh.conf vm '<command>'
# and the machine's own 127.0.0.1:8787 leads to the panel on the Docker host.
set -eu
IMAGE="$1"
PANEL_PORT="$2"

mkdir -p /vm && cd /vm
ssh-keygen -q -t ed25519 -N '' -f key
# The downloaded image stays as it is; the machine writes to a layer on top of it.
qemu-img create -q -f qcow2 -F qcow2 -b "/cache/$IMAGE.qcow2" disk.qcow2 20G

# First-boot settings, read by cloud-init from a small second disk: let root in with this key only.
cat >user-data <<EOF
#cloud-config
disable_root: false
ssh_pwauth: false
ssh_authorized_keys:
  - $(cat key.pub)
EOF
printf 'instance-id: prism-test\nlocal-hostname: prism-test\n' >meta-data
cloud-localds seed.iso user-data meta-data

qemu-system-x86_64 -machine q35,accel=tcg -cpu max -smp 4 -m 2048 -display none \
  -serial file:/vm/console.log -pidfile /vm/qemu.pid -daemonize \
  -drive file=disk.qcow2,if=virtio -drive file=seed.iso,format=raw,if=virtio,readonly=on \
  -device virtio-rng-pci \
  -netdev user,id=n0,hostfwd=tcp:127.0.0.1:2222-:22 -device virtio-net-pci,netdev=n0

cat >ssh.conf <<EOF
Host vm
  HostName 127.0.0.1
  Port 2222
  User root
  IdentityFile /vm/key
  StrictHostKeyChecking no
  UserKnownHostsFile /dev/null
  LogLevel ERROR
  BatchMode yes
  ConnectTimeout 20
  ControlMaster auto
  ControlPath /vm/ssh.sock
  ControlPersist 3600
  ServerAliveInterval 30
EOF

began="$(date +%s)"
tries=0
until ssh -F ssh.conf -o ControlMaster=no -o ControlPath=none vm true 2>/dev/null; do
  tries=$((tries + 1))
  if [ "$tries" -ge 240 ]; then
    echo "the machine did not answer over ssh; the end of its console:" >&2
    tail -n 25 console.log >&2
    exit 1
  fi
  kill -0 "$(cat qemu.pid)" 2>/dev/null || { echo "QEMU stopped; the end of the console:" >&2; tail -n 25 console.log >&2; exit 1; }
  sleep 5
done

# Two lasting connections. The first only carries the way to the panel: port 8787 on the machine's
# own loopback, because the agent refuses plain http anywhere else. The second is shared by the
# commands that follow. Kept apart, so that a command that is slow to start cannot hold up the agent's link.
ssh -F ssh.conf -o ControlMaster=no -o ControlPath=none -o ExitOnForwardFailure=yes -f -N -R "127.0.0.1:8787:host.docker.internal:$PANEL_PORT" vm
ssh -F ssh.conf -f -N vm
echo "answered over ssh $(($(date +%s) - began)) seconds after it was switched on"
