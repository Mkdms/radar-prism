import { Server as Generic } from 'lucide-react';
import type { Host } from '../lib/api.ts';
import { platformName } from '../lib/format.ts';
import { OS_MARKS, type OsMark } from './os-marks.ts';

// An agent names its system the way the system names itself, in front of the
// version: "ubuntu 24.04", "opensuse-leap 15.6", "Microsoft Windows 11 Pro".
const BY_NAME: [RegExp, OsMark][] = [
  [/^(ubuntu|kubuntu|xubuntu|lubuntu)/, 'ubuntu'],
  [/^debian/, 'debian'],
  [/^raspbian/, 'raspberrypi'],
  [/^alpine/, 'alpinelinux'],
  [/^centos/, 'centos'],
  [/^rocky/, 'rockylinux'],
  [/^alma/, 'almalinux'],
  [/^fedora/, 'fedora'],
  [/^(redhat|red hat|rhel)/, 'redhat'],
  [/^manjaro/, 'manjaro'],
  [/^arch/, 'archlinux'],
  [/^opensuse/, 'opensuse'],
  [/^(sles|sled|suse)/, 'suse'],
  [/^gentoo/, 'gentoo'],
  [/^nixos/, 'nixos'],
  [/^void/, 'voidlinux'],
  [/^(linuxmint|mint)/, 'linuxmint'],
  [/^kali/, 'kalilinux'],
  [/^pop/, 'popos'],
  [/^(deepin|uos)/, 'deepin'],
  [/^(openwrt|immortalwrt|lede)/, 'openwrt'],
  [/^freebsd/, 'freebsd'],
  [/^(darwin|macos|mac os)/, 'apple'],
  [/windows/, 'windows'],
];

// A system the list above does not know still says which kernel it runs.
const BY_KERNEL: Record<string, OsMark> = { linux: 'linux', windows: 'windows', darwin: 'apple', freebsd: 'freebsd' };

/** Which mark stands for the system a server reported, or null when nothing tells. */
export function osMark(host: Pick<Host, 'os' | 'platform'> | null): OsMark | null {
  if (!host) return null;
  const name = host.platform.trim().toLowerCase();
  if (name) for (const [pattern, mark] of BY_NAME) if (pattern.test(name)) return mark;
  return BY_KERNEL[host.os.toLowerCase()] ?? null;
}

/**
 * The mark of a server's operating system, worked out from what its agent
 * reported. One flat colour, taken from the text around it, like every other
 * icon here: a logo's own red or orange would read as an alert. A server that
 * has reported nothing yet, or a system with no mark, gets a plain machine.
 */
export function OsIcon({ host, className }: { host: Host | null; className?: string }) {
  const mark = osMark(host);
  if (!host || !mark) return <Generic strokeWidth={1.5} className={className} aria-hidden="true" />;
  const label = platformName(host.platform) || host.os;
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" className={className} role="img" aria-label={label}>
      <title>{label}</title>
      <path d={OS_MARKS[mark]} />
    </svg>
  );
}
