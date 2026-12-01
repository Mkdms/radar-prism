import { dict } from './i18n.ts';

const UNITS = ['B', 'KB', 'MB', 'GB', 'TB', 'PB'];

export interface Figure {
  value: string;
  unit: string;
}

/** A byte count as a figure and its unit, in powers of 1024. */
export function bytes(n: number, decimals?: number): Figure {
  let v = Math.max(0, n);
  let i = 0;
  while (v >= 1024 && i < UNITS.length - 1) {
    v /= 1024;
    i++;
  }
  const digits = decimals ?? (i === 0 ? 0 : v >= 100 ? 0 : v >= 10 ? 1 : 2);
  return { value: v.toFixed(i === 0 ? 0 : digits), unit: UNITS[i]! };
}

/** Bytes per second. One decimal always, so a rolling figure keeps its shape. */
export function rate(n: number): Figure {
  const f = bytes(n, 1);
  return { value: f.value, unit: f.unit + '/s' };
}

export const rateText = (n: number): string => {
  const f = rate(n);
  return `${f.value} ${f.unit}`;
};

/** How many of something in a second, kept short: 0.4, 12, 1.2k, 3.4M. */
export const countText = (n: number): string =>
  n < 10 ? String(Number(n.toFixed(1))) : n < 1000 ? String(Math.round(n)) : n < 1e6 ? `${Number((n / 1e3).toFixed(1))}k` : `${Number((n / 1e6).toFixed(1))}M`;

export const bytesText = (n: number, decimals?: number): string => {
  const f = bytes(n, decimals);
  return `${f.value} ${f.unit}`;
};

export function percent(used: number, total: number): number {
  return total > 0 ? Math.min(100, (used / total) * 100) : 0;
}

/** How long something has lasted, in its two largest units. */
export function duration(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  const t = dict().dur;
  if (d > 0) return h > 0 ? t.dh(d, h) : t.d(d);
  if (h > 0) return m > 0 ? t.hm(h, m) : t.h(h);
  if (m > 0) return t.m(m);
  return t.s(s);
}

export function ago(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const t = dict().ago;
  if (s < 10) return t.now;
  if (s < 60) return t.s(s);
  if (s < 3600) return t.m(Math.floor(s / 60));
  if (s < 86400) return t.h(Math.floor(s / 3600));
  return t.d(Math.floor(s / 86400));
}

// What a server runs on. Agents name it the way systemd-detect-virt does; "vbox" and "hyperv" are how
// agents before 0.2.2 named two of them.
const VIRT: Record<string, string> = {
  kvm: 'KVM',
  qemu: 'QEMU',
  xen: 'Xen',
  vmware: 'VMware',
  microsoft: 'Hyper-V',
  hyperv: 'Hyper-V',
  oracle: 'VirtualBox',
  vbox: 'VirtualBox',
  virtualbox: 'VirtualBox',
  amazon: 'Amazon EC2',
  google: 'Google Compute Engine',
  parallels: 'Parallels',
  bhyve: 'bhyve',
  bochs: 'Bochs',
  apple: 'Apple Virtualization',
  lxc: 'LXC',
  'lxc-libvirt': 'LXC',
  openvz: 'OpenVZ',
  docker: 'Docker',
  podman: 'Podman',
  'systemd-nspawn': 'systemd-nspawn',
  wsl: 'WSL',
};

/** Agents report names in lower case ("kvm", "debian 12.8"); show them the way people write them. */
export function virtName(v: string): string {
  const key = v.toLowerCase();
  if (key === 'none') return dict().virtNone;
  if (key === 'vm') return dict().virtVm;
  if (key === 'container-other' || key === 'oci') return dict().virtContainer;
  return VIRT[key] ?? v;
}
export const platformName = (p: string): string => p.replace(/^[a-z]/, (c) => c.toUpperCase());

const pad = (n: number): string => String(n).padStart(2, '0');

export function clock(unixSeconds: number, withSeconds = false): string {
  const d = new Date(unixSeconds * 1000);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}${withSeconds ? ':' + pad(d.getSeconds()) : ''}`;
}

export function monthDay(unixSeconds: number): string {
  const d = new Date(unixSeconds * 1000);
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** A day as a date with its year, for charts that look back far enough for the year to matter. */
export function dayText(unixSeconds: number): string {
  const d = new Date(unixSeconds * 1000);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export function cx(...parts: (string | false | null | undefined)[]): string {
  return parts.filter(Boolean).join(' ');
}
