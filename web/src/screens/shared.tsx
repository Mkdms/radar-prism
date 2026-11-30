import { type ReactNode, useEffect, useState } from 'react';
import { type Sample, type Server, counted } from '../lib/api.ts';
import { ago, bytesText, percent, platformName, virtName } from '../lib/format.ts';
import type { Traffic } from '../lib/history.ts';
import { dict, useT } from '../lib/i18n.ts';
import { serverTitle } from '../lib/places.ts';
import { hubNow } from '../lib/live.ts';
import { ALERT_AT } from '../lib/theme.ts';
import { shows } from '../lib/viewer.ts';
import { type MapNode, cellKey } from '../ui/WorldMap.tsx';

// Small pieces that more than one screen uses.

/** Re-renders the caller every `ms`, for text like "3 minutes ago". Returns the hub's time. */
export function useTick(ms: number): number {
  const [, set] = useState(0);
  useEffect(() => {
    const timer = window.setInterval(() => set((n) => n + 1), ms);
    return () => window.clearInterval(timer);
  }, [ms]);
  return hubNow();
}

/** Traffic a server has used: this calendar month, or since its billing cycle began when its plan has a reset day. */
export interface MonthUse {
  cycle: boolean;
  /** Counted the way the plan counts, or down plus up without one. */
  used: number;
  /** The allowance for the cycle, 0 when there is none. */
  quota: number;
  down: number;
  up: number;
}

export function monthUse(server: Server, traffic: Traffic | null): MonthUse | null {
  const mode = server.plan?.mode ?? 'sum';
  // The totals are fetched every few minutes. Until they know a server that was just added or put on a plan,
  // the list's own copy of its cycle stands in.
  const cycle = traffic?.cycle[server.id] ?? server.usage;
  if (cycle) return { cycle: true, used: counted(mode, cycle.rx, cycle.tx), quota: server.plan?.quota ?? 0, down: cycle.rx, up: cycle.tx };
  // Without the totals there is no figure for the month. A visitor shown plans alone sees a dash here, not a zero.
  if (!traffic || !shows('traffic')) return null;
  const [down, up] = traffic.calendar?.[server.id] ?? [0, 0];
  return { cycle: false, used: counted(mode, down, up), quota: 0, down, up };
}

/** That traffic as the lists show it: "This month 16.4 GB", or under an allowance "483.6 GB left / 500 GB", red once it is nearly gone. */
export function Used({ use, label = true }: { use: MonthUse | null; label?: boolean }) {
  const t = useT();
  if (!use) return <span className="text-low">—</span>;
  if (use.quota > 0) {
    // Under an allowance the figure that matters is what is left of it.
    const share = (use.used / use.quota) * 100;
    return (
      <span title={`${t.usedOf(bytesText(use.used), bytesText(use.quota), Math.floor(share))} · ${t.down} ${bytesText(use.down)} · ${t.up} ${bytesText(use.up)}`}>
        <span className={share >= ALERT_AT ? 'text-alert' : undefined}>
          {use.used <= use.quota ? t.leftOf(bytesText(use.quota - use.used)) : t.overBy(bytesText(use.used - use.quota))}
        </span>
        <span className="text-low"> / {bytesText(use.quota)}</span>
      </span>
    );
  }
  return (
    <span title={`${t.down} ${bytesText(use.down)} · ${t.up} ${bytesText(use.up)}`}>
      {label && <span className="text-low">{use.cycle ? t.cycleNow : t.monthNow} </span>}
      <span>{bytesText(use.used)}</span>
    </span>
  );
}

/** Whole days from today, in this device's time zone, until a YYYY-MM-DD date. */
export function daysUntil(date: string, nowMs: number): number {
  const [y = 0, m = 1, d = 1] = date.split('-').map(Number);
  const today = new Date(nowMs);
  return Math.round((Date.UTC(y, m - 1, d) - Date.UTC(today.getFullYear(), today.getMonth(), today.getDate())) / 86_400_000);
}

/** Days before a renewal date from which it is pressing. The same as the alert's default. */
export const DUE_SOON = 7;

/** When a server is due, as the lists show it: the date, and in red how close once it is close, today or past. */
export function Due({ date, now }: { date: string; now: number }) {
  const t = useT();
  const days = daysUntil(date, now);
  if (days > DUE_SOON) return <span title={t.expiresIn(days, date)}>{t.expiresOn(date)}</span>;
  return <span className="text-alert">{days > 0 ? t.expiresIn(days, date) : days === 0 ? t.expiresToday(date) : t.expiredAgo(-days, date)}</span>;
}

/** What a server is doing right now, in one short line. */
export function describeServer(server: Server, nowMs: number): { text: string; alert: boolean } {
  const t = dict();
  if (server.online) {
    const h = server.host;
    const parts = h ? [platformName(h.platform), virtName(h.virt), h.cores ? t.cores(h.cores) : ''].filter(Boolean) : [];
    return { text: parts.join(' · ') || t.online, alert: false };
  }
  if (server.lastSeen === null) return { text: t.waiting, alert: false };
  return { text: t.offlineFor(ago(nowMs / 1000 - server.lastSeen)), alert: true };
}

export function Legend({ color, children }: { color: string; children: ReactNode }) {
  return (
    <span className="inline-flex items-center gap-2">
      <span className="size-2 rounded-full" style={{ background: color }} />
      {children}
    </span>
  );
}

/** How a server is doing, for its marker: alert when it is offline or near a limit, idle when it has never reported. */
export function serverTone(server: Server, sample: Sample | undefined): MapNode['tone'] {
  if (!server.online) return server.lastSeen === null ? 'idle' : 'alert';
  const strained =
    sample !== undefined &&
    (sample.cpu >= ALERT_AT ||
      percent(sample.memUsed, sample.memTotal) >= ALERT_AT ||
      percent(sample.diskUsed, sample.diskTotal) >= ALERT_AT);
  return strained ? 'alert' : 'ok';
}

/** One map marker per cell, for every server whose place is known. */
export function mapNodes(servers: Server[], latest: Record<string, Sample>, isActive: (s: Server) => boolean): MapNode[] {
  const cells = new Map<string, MapNode>();
  for (const s of servers) {
    if (!s.geo) continue;
    const sample = s.online ? latest[s.id] : undefined;
    const tone = serverTone(s, sample);
    const key = cellKey(s.geo.lat, s.geo.lon);
    const node = cells.get(key);
    if (!node) {
      cells.set(key, { key, ids: [s.id], lat: s.geo.lat, lon: s.geo.lon, tone, label: serverTitle(s), active: isActive(s), stamp: sample?.t });
      continue;
    }
    node.ids.push(s.id);
    node.label += '\n' + serverTitle(s);
    if (tone === 'alert' || (tone === 'ok' && node.tone === 'idle')) node.tone = tone;
    node.active ||= isActive(s);
    if (sample && (node.stamp === undefined || sample.t > node.stamp)) node.stamp = sample.t;
  }
  return [...cells.values()];
}
