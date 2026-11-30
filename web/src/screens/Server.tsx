import { ArrowLeft, KeyRound, Pencil, Trash2 } from 'lucide-react';
import { type FormEvent, type ReactNode, useCallback, useMemo, useState } from 'react';
import type uPlot from 'uplot';
import { ApiError, type Plan, type Range, type Sample, type Server, api, counted } from '../lib/api.ts';
import { latencyChart, latencyStrokes, netChart, percentChart } from '../lib/charts.ts';
import { LATENCY } from '../lib/features.ts';
import { bytesText, clock, cx, duration, monthDay, percent, platformName, rate, rateText, virtName } from '../lib/format.ts';
import { type Series, seriesFor, useHistory, useTraffic } from '../lib/history.ts';
import { type Dict, dict, regionName, useT } from '../lib/i18n.ts';
import { getLatest, getPingRing, getRing, getServers, getStatus, useLive } from '../lib/live.ts';
import { groupLabel, sameGroup } from '../lib/groups.ts';
import { findRegion, placeLabel, serverTitle } from '../lib/places.ts';
import { navigate } from '../lib/router.ts';
import { ALERT_AT, C } from '../lib/theme.ts';
import { isVisitor, shows } from '../lib/viewer.ts';
import { CopyButton } from '../ui/CopyButton.tsx';
import { Dialog } from '../ui/Dialog.tsx';
import { type Build, Plot } from '../ui/Plot.tsx';
import { Reading } from '../ui/Reel.tsx';
import { SampleLine } from '../ui/SampleLine.tsx';
import { WorldMap } from '../ui/WorldMap.tsx';
import { Button, FormError, Link, Tab } from '../ui/controls.tsx';
import { CODE, ServerFields, TokenReveal } from './AddServer.tsx';
import { PlanSection, draftOf, planOf } from './PlanFields.tsx';
import { Legend, daysUntil, describeServer, mapNodes, useTick } from './shared.tsx';

const ICON = { size: 18, strokeWidth: 1.5 } as const;

type View = 'live' | Range;
const views = (t: Dict): { key: View; label: string }[] => [
  { key: 'live', label: t.live },
  { key: '1h', label: t.hours(1) },
  { key: '6h', label: t.hours(6) },
  { key: '24h', label: t.hours(24) },
  { key: '7d', label: t.days(7) },
  { key: '30d', label: t.days(30) },
];

const NET_LIVE = netChart({ live: true });
const NET_STORED = netChart();
const SHARE_LIVE = percentChart({ live: true });
const SHARE_STORED = percentChart();
const CPU_STORED = percentChart({ peak: true });

export function ServerScreen({ id }: { id: string }) {
  const server = useLive(() => getServers().find((s) => s.id === id));
  const sample = useLive(() => getLatest()[id]);
  const status = useLive(getStatus);
  const now = useTick(10_000);
  const t = useT();
  const [view, setView] = useState<View>('live');
  const [dialog, setDialog] = useState<'rename' | 'plan' | 'token' | 'delete' | 'update' | null>(null);

  const stored = useHistory(view === 'live' ? null : view);
  // What a visitor is not shown is left out below: the page was not sent it, and a label over nothing says nothing.
  const visitor = isVisitor();
  const trafficShown = shows('traffic');
  const traffic = useTraffic(trafficShown || shows('plan'));
  const memTotal = sample?.memTotal ?? 0;
  const series = useMemo(
    () => (view !== 'live' && stored ? seriesFor(stored, id, view, memTotal) : null),
    [view, stored, id, memTotal],
  );
  const totals = (pair: [number, number] | undefined) => (traffic ? { rxBytes: pair?.[0] ?? 0, txBytes: pair?.[1] ?? 0 } : null);

  if (!server) {
    return (
      <div className="mx-auto max-w-[1520px] px-6 pt-40 sm:px-8">
        <h1 className="text-[32px] leading-10 font-medium">{status === 'connecting' ? t.connecting : t.noSuchServer}</h1>
        {status !== 'connecting' && (
          <Link to="/" className="mt-4 inline-block text-mid transition-colors duration-150 ease-stack hover:text-hi">
            {t.backToAll}
          </Link>
        )}
      </div>
    );
  }

  const state = describeServer(server, now);
  const live = server.online ? sample : undefined;
  const cpuCaption = server.host?.cores ? t.cpuCaption(server.host.cores, live ? live.load[0].toFixed(2) : '—') : '';
  // The list carries the cycle's figures from when it was last sent; the traffic totals are refreshed every few minutes.
  const fresher = traffic?.cycle[id];
  const cycle =
    server.usage && fresher && fresher.since === server.usage.since && fresher.rx + fresher.tx > server.usage.rx + server.usage.tx
      ? fresher
      : server.usage;

  return (
    <div className="mx-auto max-w-[1520px] px-6 pt-24 pb-24 sm:px-8">
      <Link to="/" className="inline-flex h-9 items-center gap-2 text-[14px] text-mid transition-colors duration-150 ease-stack hover:text-hi">
        <ArrowLeft {...ICON} />
        {t.allServers}
        {server.group && <span className="text-low">/ {groupLabel(server.group)}</span>}
      </Link>

      <header className="rise mt-6 flex flex-wrap items-end justify-between gap-x-8 gap-y-4">
        <div className="flex min-w-0 items-stretch gap-5">
          <SampleLine stamp={live?.t} online={!state.alert} className="shrink-0" />
          <div className="min-w-0">
            <h1 className="truncate text-[40px] leading-[1.15] font-medium tracking-[-0.02em]">{serverTitle(server)}</h1>
            <p className={cx('mt-2 text-[15px] leading-5', state.alert ? 'text-alert' : 'text-mid')}>
              {state.text}
              {live && ` · ${t.upFor(duration(now / 1000 - live.boot))}`}
            </p>
          </div>
        </div>
        {!visitor && (
          <div className="-mx-3.5 flex">
            <Button variant="ghost" size="sm" onClick={() => setDialog('rename')}>
              <Pencil {...ICON} />
              {t.edit}
            </Button>
            <Button variant="ghost" size="sm" onClick={() => setDialog('token')}>
              <KeyRound {...ICON} />
              {t.rotateToken}
            </Button>
            <Button variant="ghost" size="sm" onClick={() => setDialog('delete')}>
              <Trash2 {...ICON} />
              {t.delete}
            </Button>
          </div>
        )}
      </header>

      <section className="mt-12 grid grid-cols-2 gap-y-10 md:grid-cols-5">
        <Figure label="CPU" share={live?.cpu} caption={cpuCaption} />
        <Figure
          label={t.memory}
          share={live ? percent(live.memUsed, live.memTotal) : undefined}
          caption={live && shows('sizes') ? `${bytesText(live.memUsed)} / ${bytesText(live.memTotal)}` : ''}
        />
        <Figure
          label={t.disk}
          share={live ? percent(live.diskUsed, live.diskTotal) : undefined}
          caption={live && shows('sizes') ? `${bytesText(live.diskUsed)} / ${bytesText(live.diskTotal)}` : ''}
        />
        <Figure label={t.down} rate={live?.rxRate} caption={live && trafficShown ? t.sinceBootValue(bytesText(live.rxTotal)) : ''} />
        <Figure label={t.up} rate={live?.txRate} caption={live && trafficShown ? t.sinceBootValue(bytesText(live.txTotal)) : ''} />
      </section>

      {/* The smaller live figures, on the same five columns as the large ones above. */}
      <dl className="mt-10 grid grid-cols-2 gap-y-6 border-t border-hair pt-6 md:grid-cols-5">
        <Fact label={t.load} value={live ? live.load.map((v) => v.toFixed(2)).join('  ') : '—'} />
        {shows('system') && (
          <>
            <Fact label={t.processes} value={live ? String(live.procs) : '—'} />
            <Fact label={t.tcp} value={live ? String(live.tcp) : '—'} />
            <Fact label={t.udp} value={live ? String(live.udp) : '—'} />
          </>
        )}
        <Fact
          label="Swap"
          value={
            !live
              ? '—'
              : live.swapTotal <= 0
                ? t.swapOff
                : shows('sizes')
                  ? `${bytesText(live.swapUsed)} / ${bytesText(live.swapTotal)}`
                  : `${percent(live.swapUsed, live.swapTotal).toFixed(1)}%`
          }
        />
      </dl>

      <section className="mt-16">
        <div className="mb-2 flex flex-wrap items-center justify-between gap-4">
          <h2 className="text-[20px] leading-7 font-medium">{t.bandwidth}</h2>
          <div className="-mx-3 flex flex-wrap gap-1 sm:mx-0" role="tablist" aria-label={t.timeRange}>
            {views(t).map((v) => (
              <Tab key={v.key} selected={view === v.key} onClick={() => setView(v.key)}>
                {v.label}
              </Tab>
            ))}
          </div>
        </div>
        <NetPanel id={id} series={series} live={view === 'live'} />
      </section>

      <section className="mt-12 grid gap-x-12 gap-y-12 lg:grid-cols-2">
        <SharePanel title="CPU" id={id} field="cpu" series={series} live={view === 'live'} />
        <SharePanel title={t.memory} id={id} field="mem" series={series} live={view === 'live'} />
      </section>

      {LATENCY && <LatencyPanel id={id} series={series} live={view === 'live'} sample={live} />}

      <section className="mt-16 grid gap-x-12 gap-y-12 lg:grid-cols-3">
        {(trafficShown || shows('plan')) && (
        <div>
          <div className="mb-1 flex min-h-9 items-center justify-between">
            <h2 className="text-[20px] leading-7 font-medium">{t.traffic}</h2>
            {!visitor && (
              <Button variant="ghost" size="sm" className="-mr-3.5" onClick={() => setDialog('plan')}>
                <Pencil {...ICON} />
                {t.plan}
              </Button>
            )}
          </div>
          <table className="w-full border-collapse text-[15px]">
            <thead>
              <tr className="text-[13px] leading-5 text-low">
                <th scope="col" className="pb-3 text-left font-normal">
                  {t.period}
                </th>
                <th scope="col" className="pb-3 text-right font-normal">
                  {t.down}
                </th>
                <th scope="col" className="pb-3 text-right font-normal">
                  {t.up}
                </th>
              </tr>
            </thead>
            <tbody className="tabular-nums">
              {cycle && <TrafficRow label={t.thisCycle(monthDay(cycle.since))} totals={{ rxBytes: cycle.rx, txBytes: cycle.tx }} />}
              {trafficShown && (
                <>
                  <TrafficRow label={t.last24h} totals={totals(traffic?.day[id])} />
                  <TrafficRow label={t.last30d} totals={totals(traffic?.month[id])} />
                  <tr className="border-t border-hair">
                    <td className="py-3 text-mid">{t.sinceBoot}</td>
                    <td className="py-3 text-right">{sample ? bytesText(sample.rxTotal) : '—'}</td>
                    <td className="py-3 text-right">{sample ? bytesText(sample.txTotal) : '—'}</td>
                  </tr>
                </>
              )}
            </tbody>
          </table>
          <PlanSummary plan={server.plan} cycle={cycle} now={now} />
        </div>
        )}
        <div>
          <h2 className="mb-3 text-[20px] leading-7 font-medium">{t.system}</h2>
          <SystemList server={server} onUpdate={() => setDialog('update')} />
        </div>
        <div>
          <h2 className="mb-3 text-[20px] leading-7 font-medium">{t.location}</h2>
          <Whereabouts server={server} sample={live} />
        </div>
      </section>

      {!visitor && (
        <>
          <EditDialog open={dialog === 'rename' || dialog === 'plan'} atPlan={dialog === 'plan'} server={server} onClose={() => setDialog(null)} />
          <TokenDialog open={dialog === 'token'} server={server} onClose={() => setDialog(null)} />
          <DeleteDialog open={dialog === 'delete'} server={server} onClose={() => setDialog(null)} />
          <UpdateDialog open={dialog === 'update'} server={server} onClose={() => setDialog(null)} />
        </>
      )}
    </div>
  );
}

/** One large rolling figure with its label above and a line of detail below. */
function Figure({ label, share, rate: bytesPerSecond, caption }: { label: string; share?: number; rate?: number; caption: string }) {
  let value = '—';
  let unit = '';
  let alert = false;
  if (share !== undefined) {
    value = share.toFixed(1);
    unit = '%';
    alert = share >= ALERT_AT;
  } else if (bytesPerSecond !== undefined) {
    ({ value, unit } = rate(bytesPerSecond));
  }
  return (
    <div className="border-hair md:border-l md:pl-6 md:first:border-l-0 md:first:pl-0">
      <p className="text-[13px] leading-5 text-mid">{label}</p>
      <p className="mt-3 text-[44px] leading-none font-light">
        {value === '—' ? <span className="text-low">—</span> : <Reading value={value} unit={unit} alert={alert} unitClassName={alert ? '' : 'text-mid'} />}
      </p>
      <p className="mt-3 min-h-5 text-[13px] leading-5 text-low">{caption}</p>
    </div>
  );
}

const stamp = (t: number, span: number): string => (span > 2 * 86400 ? `${monthDay(t)} ${clock(t)}` : clock(t, span <= 600));

function NetPanel({ id, series, live }: { id: string; series: Series | null; live: boolean }) {
  const [hover, setHover] = useState<number | null>(null);
  const labels = useT();
  const source = useCallback((): uPlot.AlignedData => {
    const ring = getRing(id);
    return [ring.t, ring.rx, ring.tx.map((v) => -v)];
  }, [id]);
  const data = useMemo<uPlot.AlignedData | undefined>(
    () => (series ? [series.t, series.rx, series.tx.map((v) => (v === null ? null : -v))] : undefined),
    [series],
  );

  const t = live ? getRing(id).t : (series?.t ?? []);
  const rx = live ? getRing(id).rx : (series?.rx ?? []);
  const tx = live ? getRing(id).tx : (series?.tx ?? []);
  const at = hover !== null && t[hover] !== undefined ? hover : null;
  const span = t.length ? t[t.length - 1]! - t[0]! : 0;

  return (
    <div>
      <p className="flex h-6 items-center gap-6 text-[13px] text-mid tabular-nums">
        <Legend color={C.accent}>{labels.down}{at !== null && rx[at] != null && ` ${rateText(rx[at]!)}`}</Legend>
        <Legend color={C.up}>{labels.up}{at !== null && tx[at] != null && ` ${rateText(tx[at]!)}`}</Legend>
        {at !== null && <span className="text-low">{stamp(t[at]!, span)}</span>}
      </p>
      <ChartFrame className="h-[340px]" empty={!live && !series}>
        <Plot build={live ? NET_LIVE : NET_STORED} live={live ? source : undefined} data={data} onHover={setHover} className="size-full" />
      </ChartFrame>
    </div>
  );
}

function SharePanel({ title, id, field, series, live }: { title: string; id: string; field: 'cpu' | 'mem'; series: Series | null; live: boolean }) {
  const [hover, setHover] = useState<number | null>(null);
  const peakText = useT().peak;
  const source = useCallback((): uPlot.AlignedData => {
    const ring = getRing(id);
    return [ring.t, ring[field]];
  }, [id, field]);
  const withPeak = field === 'cpu';
  const data = useMemo<uPlot.AlignedData | undefined>(
    () => (series ? (withPeak ? [series.t, series.cpu, series.peak] : [series.t, series.mem]) : undefined),
    [series, withPeak],
  );
  const build: Build = live ? SHARE_LIVE : withPeak ? CPU_STORED : SHARE_STORED;

  const t = live ? getRing(id).t : (series?.t ?? []);
  const values = live ? getRing(id)[field] : ((field === 'cpu' ? series?.cpu : series?.mem) ?? []);
  const at = hover !== null && t[hover] !== undefined ? hover : null;
  const span = t.length ? t[t.length - 1]! - t[0]! : 0;

  return (
    <div>
      <div className="mb-2 flex items-baseline justify-between">
        <h2 className="text-[20px] leading-7 font-medium">{title}</h2>
        <p className="text-[13px] text-mid tabular-nums">
          {at !== null && values[at] != null && (
            <>
              {values[at]!.toFixed(1)}%
              {!live && withPeak && series?.peak[at] != null && peakText(series.peak[at]!.toFixed(1))}
              <span className="ml-4 text-low">{stamp(t[at]!, span)}</span>
            </>
          )}
        </p>
      </div>
      <ChartFrame className="h-[220px]" empty={!live && !series}>
        <Plot build={build} live={live ? source : undefined} data={data} onHover={setHover} className="size-full" />
      </ChartFrame>
    </div>
  );
}

/** Latency to the targets set on the agent. Shown only for servers that report any. */
function LatencyPanel({ id, series, live, sample }: { id: string; series: Series | null; live: boolean; sample: Sample | undefined }) {
  const t = useT();
  const [hover, setHover] = useState<number | null>(null);
  const liveNames = useLive(() => getPingRing(id).names);
  const stored = series?.ping ?? [];
  const names = !live && stored.length > 0 ? stored.map((p) => p.name) : liveNames;
  const count = names.length;

  const source = useCallback((): uPlot.AlignedData => {
    const ring = getPingRing(id);
    return [ring.t, ...Array.from({ length: count }, (_, i) => ring.ms[i] ?? ring.t.map(() => null))];
  }, [id, count]);
  const data = useMemo<uPlot.AlignedData | undefined>(
    () => (!live && series ? [series.t, ...Array.from({ length: count }, (_, i) => series.ping[i]?.ms ?? series.t.map(() => null))] : undefined),
    [live, series, count],
  );
  if (count === 0) return null;

  const times = live ? getPingRing(id).t : (series?.t ?? []);
  const at = hover !== null && times[hover] !== undefined ? hover : null;
  const span = times.length ? times[times.length - 1]! - times[0]! : 0;

  return (
    <section className="mt-12">
      <div className="mb-2 flex flex-wrap items-baseline justify-between gap-x-8 gap-y-2">
        <div className="flex flex-wrap items-baseline gap-x-4">
          <h2 className="text-[20px] leading-7 font-medium">{t.latency}</h2>
          <p className="text-[13px] leading-5 text-low">{t.latencyCaption}</p>
        </div>
        <p className="flex flex-wrap items-center gap-x-6 gap-y-1 text-[13px] text-mid tabular-nums">
          {names.map((name, i) => {
            // Under the cursor: that moment. Otherwise: the newest probe.
            const now = sample?.ping?.find((p) => p[0] === name)?.[1];
            const ms = at !== null ? (live ? getPingRing(id).ms[i]?.[at] : series?.ping[i]?.ms[at]) : now === undefined ? undefined : now < 0 ? null : now;
            const lost = ms === null && (live || at === null);
            return (
              <Legend key={name} color={latencyStrokes()[i]!.stroke}>
                {name}
                {lost ? <span className="text-alert">{t.timedOut}</span> : ms != null && <span className="text-hi">{ms.toFixed(1)} ms</span>}
              </Legend>
            );
          })}
          {at !== null && <span className="text-low">{stamp(times[at]!, span)}</span>}
        </p>
      </div>
      <ChartFrame className="h-[220px]" empty={!live && !series}>
        <Plot build={latencyChart(count, live)} live={live ? source : undefined} data={data} onHover={setHover} className="size-full" />
      </ChartFrame>
    </section>
  );
}

/** Under the traffic table: how much of the allowance is used, when the server is due, and the note. */
function PlanSummary({ plan, cycle, now }: { plan: Plan | null; cycle: Server['usage']; now: number }) {
  const t = useT();
  if (!plan) return null;
  const used = cycle ? counted(plan.mode, cycle.rx, cycle.tx) : 0;
  const share = plan.quota > 0 && cycle ? (used / plan.quota) * 100 : null;
  const days = plan.expires ? daysUntil(plan.expires, now) : null;
  if (share === null && days === null && !plan.note) return null;
  const mode = { sum: t.modeSum, max: t.modeMax, down: t.modeDown, up: t.modeUp }[plan.mode];
  return (
    <div className="mt-5 space-y-3 text-[13px] leading-5">
      {share !== null && (
        <div>
          <p className={cx('text-[15px] leading-6', share >= ALERT_AT ? 'text-alert' : 'text-hi')}>
            {/* Two decimals: next to a large allowance, a day's traffic would otherwise round away. */}
            {used <= plan.quota ? t.leftOf(bytesText(plan.quota - used, 2)) : t.overBy(bytesText(used - plan.quota, 2))}
          </p>
          <p className="mt-1 text-mid">
            {t.usedOf(bytesText(used), bytesText(plan.quota), Math.floor(share))}
            <span className="text-low"> · {mode}</span>
          </p>
          <span className="mt-2 block h-0.5 overflow-hidden bg-hair">
            <span
              className={cx('block h-full origin-left transition-transform duration-500 ease-stack', share >= ALERT_AT ? 'bg-alert' : 'bg-mid')}
              style={{ transform: `scaleX(${Math.min(1, share / 100)})` }}
            />
          </span>
        </div>
      )}
      {days !== null && (
        <p className={days <= 0 ? 'text-alert' : 'text-mid'}>
          {days > 0 ? t.expiresIn(days, plan.expires) : days === 0 ? t.expiresToday(plan.expires) : t.expiredAgo(-days, plan.expires)}
        </p>
      )}
      {plan.note && <p className="text-low">{plan.note}</p>}
    </div>
  );
}

function ChartFrame({ className, empty, children }: { className: string; empty: boolean; children: ReactNode }) {
  return (
    <div className={cx('relative', className)}>
      {children}
      {empty && <p className="absolute inset-0 grid place-items-center text-[14px] text-low">{dict().loadingHistory}</p>}
    </div>
  );
}

function TrafficRow({ label, totals }: { label: string; totals: { rxBytes: number; txBytes: number } | null }) {
  return (
    <tr className="border-t border-hair">
      <td className="py-3 text-mid">{label}</td>
      <td className="py-3 text-right">{totals ? bytesText(totals.rxBytes) : '—'}</td>
      <td className="py-3 text-right">{totals ? bytesText(totals.txBytes) : '—'}</td>
    </tr>
  );
}

/** A small live figure: a label over its value. */
function Fact({ label, value }: { label: string; value: string }) {
  return (
    <div className="min-w-0 md:pl-6 md:first:pl-0">
      <dt className="text-[13px] leading-5 text-low">{label}</dt>
      <dd className="mt-1 truncate text-[15px] leading-5 tabular-nums" title={value}>
        {value}
      </dd>
    </div>
  );
}

/** Whether an agent's version is behind the one this panel was built with. Unnumbered builds are left alone. */
function olderThan(have: string, want: string): boolean {
  const parse = (v: string) => (/^\d+\.\d+\.\d+$/.test(v) ? v.split('.').map(Number) : null);
  const a = parse(have);
  const b = parse(want);
  if (!a || !b) return false;
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i]! < b[i]!;
  return false;
}

/** What the machine is: facts that stay the same from one reading to the next. */
function SystemList({ server, onUpdate }: { server: Server; onUpdate: () => void }) {
  const t = useT();
  const h = server.host;
  const agent = h?.agent ? (
    olderThan(h.agent, __AGENT_VERSION__) ? (
      <>
        {h.agent}
        {/* Saying a newer agent exists is no use without saying how to get it: this opens the command. */}
        <button
          type="button"
          onClick={onUpdate}
          className="ml-3 text-[13px] text-mid underline decoration-hair-2 underline-offset-4 transition-colors duration-150 ease-stack hover:text-hi"
        >
          {t.agentOutdated(__AGENT_VERSION__)}
        </button>
      </>
    ) : (
      h.agent
    )
  ) : (
    '—'
  );
  const os: [string, ReactNode] = [t.os, h ? [platformName(h.platform), h.arch].filter(Boolean).join(t.listJoin) : '—'];
  // A visitor is given the system's name. The rest is there when the admin shows it, and the agent's version never is.
  const rows: [string, ReactNode][] = shows('system')
    ? [os, [t.kernel, h?.kernel || '—'], [t.virt, h?.virt ? virtName(h.virt) : '—'], [t.processor, h ? [h.cpu || t.unknown, h.cores ? t.cores(h.cores) : ''].filter(Boolean).join(t.listJoin) : '—']]
    : h?.cores
      ? [os, [t.processor, t.cores(h.cores)]]
      : [os];
  if (!isVisitor()) rows.push(['Agent', agent]);
  return (
    <dl className="text-[15px]">
      {rows.map(([k, v]) => (
        <div key={k} className="flex justify-between gap-6 border-t border-hair py-3">
          <dt className="shrink-0 text-mid">{k}</dt>
          <dd className="min-w-0 text-right">{v}</dd>
        </div>
      ))}
    </dl>
  );
}

/** Where the server is: its marker on a small map, and the place in words. */
function Whereabouts({ server, sample }: { server: Server; sample: Sample | undefined }) {
  const t = useT();
  const geo = server.geo;
  const place = geo ? placeLabel(geo) || `${geo.lat}, ${geo.lon}` : t.unknownPlace;
  return (
    <div className="border-t border-hair pt-4">
      <WorldMap nodes={mapNodes([server], sample ? { [server.id]: sample } : {}, () => true)} className="aspect-[144/54] w-full" />
      <p className="mt-4 text-[15px] leading-5">{place}</p>
      {/* How the place came to be known is the admin's business. */}
      {!isVisitor() && <p className="mt-1 text-[13px] leading-5 text-low">{geo ? (geo.manual ? t.locationManual : t.locationAuto) : t.locationPending}</p>}
    </div>
  );
}

function useAction(onDone: () => void) {
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  async function run(task: () => Promise<void>) {
    setBusy(true);
    setError('');
    try {
      await task();
      onDone();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : dict().genericError);
    } finally {
      setBusy(false);
    }
  }
  return { error, busy, run };
}

type DialogProps = { open: boolean; server: Server; onClose: () => void };

/**
 * Everything the admin sets about a server, in one form: where it is, what it is called, how it is
 * filed, who it is rented from, and the traffic allowance and renewal date. The traffic section of
 * the page opens the same form at its plan fields.
 */
function EditDialog({ open, server, onClose, atPlan }: DialogProps & { atPlan: boolean }) {
  const t = useT();
  // The form lives inside the dialog, which draws it only while open: every opening starts from the server as it is now.
  return (
    <Dialog open={open} onClose={onClose} title={t.editServer}>
      <EditForm server={server} onClose={onClose} atPlan={atPlan} />
    </Dialog>
  );
}

function EditForm({ server, onClose, atPlan }: { server: Server; onClose: () => void; atPlan: boolean }) {
  const [name, setName] = useState(server.name);
  // A built-in category is shown, and offered, in the reader's language.
  const [group, setGroup] = useState(groupLabel(server.group));
  // A server placed by hand is filed by its country; the point it was given stays unless the country is changed.
  const current = server.geo?.manual && server.geo.country ? regionName(server.geo.country) : '';
  const [place, setPlace] = useState(current);
  // The plan as the fields hold it. It is sent only if a field was touched, so a look at it changes nothing.
  const [before] = useState(() => draftOf(server.plan));
  const [draft, setDraft] = useState(before);
  const [more, setMore] = useState(atPlan);
  const [invalid, setInvalid] = useState('');
  const t = useT();
  const { error, busy, run } = useAction(onClose);
  return (
    <form
      onSubmit={(e: FormEvent) => {
        e.preventDefault();
        setInvalid('');
        // An empty region goes back to the automatic lookup; anything else must be a country from the list.
        const typed = place.trim();
        const found = findRegion(typed);
        if (typed && typed !== current && !found) return setInvalid(t.placeUnknown);
        const change = typed === current ? {} : { place: found ? { ...found, city: '' } : null };
        // The same category under another language's name is not a change, so the stored text stays.
        const filed = sameGroup(group, server.group) ? server.group : group;
        const planned = JSON.stringify(draft) === JSON.stringify(before) ? {} : { plan: planOf(draft) };
        void run(async () => void (await api('PATCH', `/api/servers/${server.id}`, { name, group: filed, ...change, ...planned })));
      }}
    >
      <ServerFields
        startAt={atPlan ? 'none' : 'name'}
        name={name}
        onName={setName}
        place={place}
        onPlace={setPlace}
        group={group}
        onGroup={setGroup}
        geo={server.geo}
      />
      <PlanSection draft={draft} onChange={setDraft} open={more} onToggle={() => setMore(!more)} autoFocus={atPlan} />
      <div className="mt-2">
        <FormError>{invalid || error}</FormError>
      </div>
      <div className="mt-3 flex justify-end gap-2">
        <Button variant="ghost" size="sm" onClick={onClose}>
          {t.cancel}
        </Button>
        <Button type="submit" size="sm" disabled={busy || !name.trim()}>
          {t.save}
        </Button>
      </div>
    </form>
  );
}

function TokenDialog({ open, server, onClose }: DialogProps) {
  const [token, setToken] = useState('');
  const t = useT();
  const { error, busy, run } = useAction(() => {});
  const close = () => {
    setToken('');
    onClose();
  };
  return (
    <Dialog open={open} onClose={close} title={token ? t.newToken : t.rotateToken}>
      {token ? (
        <TokenReveal token={token} onDone={close} />
      ) : (
        <>
          <p className="text-[15px] leading-6 text-mid">
            {t.rotateWarn(serverTitle(server))}
          </p>
          <FormError>{error}</FormError>
          <div className="mt-3 flex justify-end gap-2">
            <Button variant="ghost" size="sm" onClick={close}>
              {t.cancel}
            </Button>
            <Button
              size="sm"
              disabled={busy}
              onClick={() => run(async () => setToken((await api<{ token: string }>('POST', `/api/servers/${server.id}/token`)).token))}
            >
              {t.rotate}
            </Button>
          </div>
        </>
      )}
    </Dialog>
  );
}

/**
 * How to bring a server's agent up to date: the install command again. The panel has no way to do it
 * for the server, on purpose, so the page has to say what the admin runs.
 */
function UpdateDialog({ open, server, onClose }: DialogProps) {
  const t = useT();
  const install = `curl -fsSL ${location.origin}/install.sh | sudo sh -s -- ${location.origin}`;
  return (
    <Dialog open={open} onClose={onClose} title={t.updateTitle(serverTitle(server), __AGENT_VERSION__)}>
      <p className="text-[15px] leading-6 text-mid">{t.updateHelp}</p>
      <pre className={`mt-4 ${CODE}`}>{install}</pre>
      <div className="mt-1 flex items-center justify-between">
        <CopyButton text={install} label={t.copyCommand} />
        <Button size="sm" onClick={onClose}>
          {t.done}
        </Button>
      </div>
    </Dialog>
  );
}

function DeleteDialog({ open, server, onClose }: DialogProps) {
  const t = useT();
  const { error, busy, run } = useAction(() => navigate('/'));
  // The installer takes away what it put there. It is fetched from this panel, as the install command was.
  const uninstall = `curl -fsSL ${location.origin}/install.sh | sudo sh -s -- uninstall`;
  return (
    <Dialog open={open} onClose={onClose} title={t.deleteTitle(serverTitle(server))}>
      <p className="text-[15px] leading-6 text-mid">{t.deleteWarn}</p>
      <p className="mt-4 text-[15px] leading-6 text-mid">{t.uninstallHelp}</p>
      <pre className={`mt-3 ${CODE}`}>{uninstall}</pre>
      <div className="mt-1">
        <CopyButton text={uninstall} label={t.copyCommand} />
      </div>
      <FormError>{error}</FormError>
      <div className="mt-3 flex justify-end gap-2">
        <Button variant="ghost" size="sm" onClick={onClose}>
          {t.cancel}
        </Button>
        <Button variant="danger" size="sm" disabled={busy} onClick={() => run(async () => void (await api('DELETE', `/api/servers/${server.id}`)))}>
          {t.delete}
        </Button>
      </div>
    </Dialog>
  );
}
