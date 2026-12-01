import { type ReactNode, useEffect, useRef, useState } from 'react';
import { ApiError, type Sample, type Server, api, counted } from '../lib/api.ts';
import { ago, bytesText, percent, platformName, virtName } from '../lib/format.ts';
import type { Traffic } from '../lib/history.ts';
import { dict, useT } from '../lib/i18n.ts';
import { serverTitle } from '../lib/places.ts';
import { hubNow } from '../lib/live.ts';
import { ALERT_AT } from '../lib/theme.ts';
import { shows } from '../lib/viewer.ts';
import { Dialog } from '../ui/Dialog.tsx';
import { type MapNode, cellKey } from '../ui/WorldMap.tsx';
import { Button, FormError, Tab } from '../ui/controls.tsx';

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

/** A plan's term in words: "every year". */
export const renewTerm = (months: number): string => dict().renewEvery(months);

/**
 * The date a plan is due next once it has been renewed: the same day of the
 * month, that many months on, or the last day of a month that is too short.
 * The panel works it out the same way (billing.ts), and its answer is the one kept.
 */
export function renewedDate(expires: string, months: number): string {
  const [y = 0, m = 1, d = 1] = expires.split('-').map(Number);
  const first = new Date(Date.UTC(y, m - 1 + months, 1));
  const days = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
  const two = (n: number): string => String(n).padStart(2, '0');
  return `${first.getUTCFullYear()}-${two(first.getUTCMonth() + 1)}-${two(Math.min(d, days))}`;
}

/** The terms servers are mostly rented on, in months. Any other is typed in. */
export const RENEW_TERMS = [1, 3, 6, 12, 24, 36];
const RENEW_MAX = 120;

/**
 * Asks, before a server is marked as paid for, how long it was paid for, and
 * says what its date will become. The same server is not always renewed for
 * the same time, so the term is chosen here, starting from the one chosen
 * last. Nothing changes until the choice is confirmed: a press by mistake
 * would have to be typed back. The list of servers the panel sends back
 * carries the new date.
 */
export function RenewDialog({ open, onClose, id, title, expires, term }: { open: boolean; onClose: () => void; id: string; title: string; expires: string; term: number }) {
  const t = useT();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  // What was asked about stays what is shown: the new date can arrive from the panel before the answer to the press does.
  const asked = useRef({ expires, term });
  if (!open) asked.current = { expires, term };
  const from = asked.current.expires;
  // A term from the list, or a number of months typed in, which wins while there is one.
  const [picked, setPicked] = useState(term);
  const [typed, setTyped] = useState('');
  useEffect(() => {
    if (!open) return;
    const last = asked.current.term;
    setError('');
    setPicked(RENEW_TERMS.includes(last) ? last : 0);
    setTyped(last && !RENEW_TERMS.includes(last) ? String(last) : '');
  }, [open]);
  const months = typed ? Number(typed) : picked;
  const valid = Number.isInteger(months) && months >= 1 && months <= RENEW_MAX;

  const confirm = (): void => {
    setBusy(true);
    setError('');
    api('POST', `/api/servers/${id}/renew`, { months })
      .then(onClose, (e: unknown) => setError(e instanceof ApiError ? e.message : t.genericError))
      .finally(() => setBusy(false));
  };
  return (
    <Dialog open={open} onClose={onClose} title={t.renewTitle(title)}>
      <p id={id + '-term'} className="text-[13px] leading-5 text-mid">
        {t.renewHowLong}
      </p>
      <div role="radiogroup" aria-labelledby={id + '-term'} className="-mx-1 mt-2 flex flex-wrap gap-1">
        {RENEW_TERMS.map((m) => {
          const on = !typed && picked === m;
          return (
            <Tab
              key={m}
              role="radio"
              aria-selected={undefined}
              aria-checked={on}
              selected={on}
              onClick={() => {
                setTyped('');
                setPicked(m);
              }}
            >
              {t.termLength(m)}
            </Tab>
          );
        })}
      </div>
      <label className="mt-2 flex w-fit items-center gap-2 text-[14px] text-mid">
        {t.renewOther}
        <input
          inputMode="numeric"
          maxLength={3}
          value={typed}
          onChange={(e) => setTyped(e.target.value.replace(/\D/g, ''))}
          className="h-8 w-14 rounded-lg border border-hair bg-raised px-2.5 text-center text-[14px] text-hi tabular-nums transition-[border-color] duration-150 ease-stack hover:border-hair-2 focus:border-accent focus:outline-none"
        />
        {t.renewMonths}
      </label>
      <dl className="mt-6 grid grid-cols-[auto_1fr] gap-x-6 gap-y-2 border-t border-hair pt-4 text-[15px] leading-6 tabular-nums">
        <dt className="text-mid">{t.renewFrom}</dt>
        <dd>{from}</dd>
        <dt className="text-mid">{t.renewTo}</dt>
        <dd>{valid ? renewedDate(from, months) : <span className="text-low">—</span>}</dd>
      </dl>
      <p className="mt-4 text-[13px] leading-5 text-low">{t.renewUndo}</p>
      <FormError>{error}</FormError>
      <div className="mt-3 flex justify-end gap-2">
        <Button variant="ghost" size="sm" onClick={onClose}>
          {t.cancel}
        </Button>
        <Button size="sm" disabled={busy || !valid} onClick={confirm}>
          {t.confirm}
        </Button>
      </div>
    </Dialog>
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
