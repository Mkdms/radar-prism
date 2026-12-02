import { ArrowLeft, KeyRound, Pencil, Trash2 } from 'lucide-react';
import { type FormEvent, type ReactNode, useCallback, useMemo, useState } from 'react';
import type uPlot from 'uplot';
import { ApiError, type Plan, type Range, type Sample, type Server, api, counted } from '../lib/api.ts';
import { flowChart, latencyChart, latencyStrokes, netChart, percentChart } from '../lib/charts.ts';
import { LATENCY } from '../lib/features.ts';
import { bytesText, clock, countText, cx, dayText, duration, monthDay, percent, platformName, rate, rateText, virtName } from '../lib/format.ts';
import { type Series, type Spread, seriesFor, spreadOf, useHistory, useTraffic } from '../lib/history.ts';
import { type Dict, dict, regionName, useT } from '../lib/i18n.ts';
import { hasSetup, olderThan, uninstallLine, updateLine } from '../lib/install.ts';
import { MORE, getLatest, getPingRing, getRing, getServers, getStatus, liveFrom, useLive } from '../lib/live.ts';
import { groupLabel, sameGroup } from '../lib/groups.ts';
import { findRegion, placeLabel, serverTitle } from '../lib/places.ts';
import { navigate } from '../lib/router.ts';
import { ALERT_AT, C } from '../lib/theme.ts';
import { isVisitor, shows } from '../lib/viewer.ts';
import { CommandBox } from '../ui/CommandBox.tsx';
import { Dialog } from '../ui/Dialog.tsx';
import { type Build, Plot } from '../ui/Plot.tsx';
import { Reading } from '../ui/Reel.tsx';
import { SampleLine } from '../ui/SampleLine.tsx';
import { WorldMap } from '../ui/WorldMap.tsx';
import { Button, FormError, Link, Tab } from '../ui/controls.tsx';
import { ServerFields, Step, TokenReveal, VerifiedCommand } from './AddServer.tsx';
import { PlanSection, draftOf, planOf } from './PlanFields.tsx';
import { Legend, RenewDialog, daysUntil, describeServer, mapNodes, renewTerm, useTick } from './shared.tsx';

const ICON = { size: 18, strokeWidth: 1.5 } as const;

type View = 'live' | Range;
const views = (t: Dict): { key: View; label: string }[] => [
  { key: 'live', label: t.live },
  { key: '1h', label: t.hours(1) },
  { key: '6h', label: t.hours(6) },
  { key: '24h', label: t.hours(24) },
  { key: '7d', label: t.days(7) },
  { key: '30d', label: t.days(30) },
  { key: '90d', label: t.days(90) },
  { key: '1y', label: t.years(1) },
];

const NET_LIVE = netChart({ live: true });
const NET_STORED = netChart();
const SHARE_LIVE = percentChart({ live: true });
const SHARE_STORED = percentChart();
const CPU_STORED = percentChart({ peak: true });
const FLOW_BYTES_LIVE = flowChart({ live: true, unit: 'bytes' });
const FLOW_BYTES_STORED = flowChart({ unit: 'bytes' });
const FLOW_COUNT_LIVE = flowChart({ live: true, unit: 'count' });
const FLOW_COUNT_STORED = flowChart({ unit: 'count' });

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
  // Memory comes as amounts for the admin, and for a visitor only where the admin shows sizes.
  const sized = shows('sizes');
  const series = useMemo(
    () => (view !== 'live' && stored ? seriesFor(stored, id, view, memTotal, sized) : null),
    [view, stored, id, memTotal, sized],
  );
  const totals = (pair: [number, number] | undefined) => (traffic ? { rxBytes: pair?.[0] ?? 0, txBytes: pair?.[1] ?? 0 } : null);
  // The disks' and the packets' charts are for servers that report them: an agent recent enough, and for the disks a machine that has its own.
  const disks = Boolean(sample?.io) || Boolean(series?.stats.more[MORE.diskBytes]);
  const packets = Boolean(sample?.pk) || Boolean(series?.stats.more[MORE.packets]);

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
          <div className="flex flex-wrap items-baseline gap-x-4">
            <h2 className="text-[20px] leading-7 font-medium">{t.bandwidth}</h2>
            <p className="text-[13px] leading-5 text-low">{t.networkCaption}</p>
          </div>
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

      {packets && (
        <section className="mt-12">
          <FlowPanel wide title={t.packets} caption={t.networkCaption} names={[t.down, t.up]} pair={MORE.packets} unit="count" text={(v) => t.packetRate(countText(v))} id={id} series={series} live={view === 'live'} />
        </section>
      )}

      <section className="mt-12 grid gap-x-12 gap-y-12 lg:grid-cols-2">
        <SharePanel title="CPU" id={id} field="cpu" series={series} live={view === 'live'} />
        <SharePanel title={t.memory} id={id} field="mem" series={series} live={view === 'live'} total={sized ? memTotal : 0} />
      </section>

      {disks && (
        <section className="mt-12 grid gap-x-12 gap-y-12 lg:grid-cols-2">
          <FlowPanel title={t.diskIo} names={[t.diskRead, t.diskWrite]} pair={MORE.diskBytes} unit="bytes" text={rateText} id={id} series={series} live={view === 'live'} />
          <FlowPanel title={t.diskOps} names={[t.diskRead, t.diskWrite]} pair={MORE.diskOps} unit="count" text={(v) => t.opsRate(countText(v))} id={id} series={series} live={view === 'live'} />
        </section>
      )}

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
          <PlanSummary id={id} title={serverTitle(server)} plan={server.plan} cycle={cycle} now={now} />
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

// A point of the longest range is a whole day, which has a date and no time of day.
const stamp = (t: number, span: number): string => (span > 100 * 86400 ? dayText(t) : span > 2 * 86400 ? `${monthDay(t)} ${clock(t)}` : clock(t, span <= 600));

/**
 * A chart says its figures in one place. Under the pointer they are those of
 * that moment; otherwise they are the spread of the stretch the chart draws,
 * which for the live view is the last few minutes and moves with it.
 */
function Spreads({ items, mark }: { items: [label: string, value: string, more?: string][]; mark?: string }) {
  return (
    <>
      {items.map(([label, value, more], i) => (
        <span key={label} className="whitespace-nowrap">
          {mark && i === 0 && <Mark color={mark} />}
          <span className="text-low">{label}</span>
          <span className="ml-2">{value}</span>
          {more && <span className="ml-2 text-low">{more}</span>}
        </span>
      ))}
    </>
  );
}

/** The dot that stands for a chart's line, where the line has no name to put in a legend. */
function Mark({ color }: { color: string }) {
  return <span className="mr-2 inline-block size-2 rounded-full align-[1px]" style={{ background: color }} aria-hidden="true" />;
}

/**
 * One direction of a two-way chart: its mark and name, then its rate at the
 * moment under the pointer, or else its fastest moment and its average. The
 * slowest is next to nothing on any server and says nothing.
 */
function Way({ color, name, hover, moment, spread, text }: { color: string; name: string; hover: boolean; moment: number | null | undefined; spread: Spread | null; text: (v: number) => string }) {
  const t = useT();
  return (
    <span className="inline-flex flex-wrap items-center gap-x-4">
      <Legend color={color}>{name}</Legend>
      {hover ? (
        <span className="text-hi">{moment != null ? text(moment) : '—'}</span>
      ) : (
        spread && <Spreads items={[[t.statMax, text(spread.max)], [t.statAvg, text(spread.avg)]]} />
      )}
    </span>
  );
}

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

  const ring = getRing(id);
  const t = live ? ring.t : (series?.t ?? []);
  const rx = live ? ring.rx : (series?.rx ?? []);
  const tx = live ? ring.tx : (series?.tx ?? []);
  const at = hover !== null && t[hover] !== undefined ? hover : null;
  const span = t.length ? t[t.length - 1]! - t[0]! : 0;
  const shown = live ? liveFrom(ring.t) : 0;
  const down = live ? spreadOf(ring.rx.slice(shown)) : (series?.stats.rx ?? null);
  const up = live ? spreadOf(ring.tx.slice(shown)) : (series?.stats.tx ?? null);

  return (
    <div>
      <p className="mb-2 flex min-h-6 flex-wrap items-center gap-x-8 gap-y-1 text-[13px] leading-5 text-mid tabular-nums">
        <Way color={C.accent} name={labels.down} hover={at !== null} moment={at !== null ? rx[at] : null} spread={down} text={rateText} />
        <Way color={C.up} name={labels.up} hover={at !== null} moment={at !== null ? tx[at] : null} spread={up} text={rateText} />
        {at !== null && <span className="text-low">{stamp(t[at]!, span)}</span>}
      </p>
      <ChartFrame className="h-[340px]" empty={!live && !series}>
        <Plot build={live ? NET_LIVE : NET_STORED} live={live ? source : undefined} data={data} onHover={setHover} className="size-full" />
      </ChartFrame>
    </div>
  );
}

/**
 * Two rates that go together, one above the line and one below it: what the
 * disks read and wrote, or the packets in and out. `pair` is where the two
 * are kept among the extra series of a ring and of stored history. `wide`
 * is for one that runs the width of the page, under the bandwidth: its figures
 * then sit on one line, as the bandwidth's do.
 */
function FlowPanel({
  title,
  names,
  pair,
  unit,
  text,
  id,
  series,
  live,
  wide = false,
  caption,
}: {
  title: string;
  /** A few words beside the title on what is counted. */
  caption?: string;
  names: [string, string];
  pair: number;
  unit: 'bytes' | 'count';
  text: (v: number) => string;
  id: string;
  series: Series | null;
  live: boolean;
  wide?: boolean;
}) {
  const [hover, setHover] = useState<number | null>(null);
  const source = useCallback((): uPlot.AlignedData => {
    const ring = getRing(id);
    return [ring.t, ring.more[pair]!, ring.more[pair + 1]!.map((v) => -v)];
  }, [id, pair]);
  const data = useMemo<uPlot.AlignedData | undefined>(
    () => (series ? [series.t, series.more[pair]!, series.more[pair + 1]!.map((v) => (v === null ? null : -v))] : undefined),
    [series, pair],
  );
  const build = unit === 'bytes' ? (live ? FLOW_BYTES_LIVE : FLOW_BYTES_STORED) : live ? FLOW_COUNT_LIVE : FLOW_COUNT_STORED;

  const ring = getRing(id);
  const t = live ? ring.t : (series?.t ?? []);
  const first = live ? ring.more[pair]! : (series?.more[pair] ?? []);
  const second = live ? ring.more[pair + 1]! : (series?.more[pair + 1] ?? []);
  const at = hover !== null && t[hover] !== undefined ? hover : null;
  const span = t.length ? t[t.length - 1]! - t[0]! : 0;
  const shown = live ? liveFrom(ring.t) : 0;
  const spreads = [0, 1].map((i) => (live ? spreadOf(ring.more[pair + i]!.slice(shown)) : (series?.stats.more[pair + i] ?? null)));

  const ways = (
    <>
      <Way color={C.accent} name={names[0]} hover={at !== null} moment={at !== null ? first[at] : null} spread={spreads[0]!} text={text} />
      <Way color={C.up} name={names[1]} hover={at !== null} moment={at !== null ? second[at] : null} spread={spreads[1]!} text={text} />
    </>
  );

  return (
    <div>
      {wide ? (
        <>
          <div className="mb-1 flex flex-wrap items-baseline gap-x-4">
            <h2 className="text-[20px] leading-7 font-medium">{title}</h2>
            {caption && <p className="text-[13px] leading-5 text-low">{caption}</p>}
          </div>
          <p className="mb-2 flex min-h-6 flex-wrap items-center gap-x-8 gap-y-1 text-[13px] leading-5 text-mid tabular-nums">
            {ways}
            {at !== null && <span className="text-low">{stamp(t[at]!, span)}</span>}
          </p>
        </>
      ) : (
        // Half the page wide, it reads as the processor's and the memory's charts beside it do: the title, and its figures on the same line.
        <div className="mb-2 flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1">
          <h2 className="text-[20px] leading-7 font-medium">{title}</h2>
          <p className="flex min-h-5 flex-wrap items-baseline justify-end gap-x-6 text-[13px] leading-5 text-mid tabular-nums">
            {ways}
            {at !== null && <span className="text-low">{stamp(t[at]!, span)}</span>}
          </p>
        </div>
      )}
      <ChartFrame className={wide ? 'h-[200px]' : 'h-[220px]'} empty={!live && !series}>
        <Plot build={build} live={live ? source : undefined} data={data} onHover={setHover} className="size-full" />
      </ChartFrame>
    </div>
  );
}

/** `total` is the memory the server has, as an amount, when the amounts are known: the chart then says them beside the shares. */
function SharePanel({ title, id, field, series, live, total = 0 }: { title: string; id: string; field: 'cpu' | 'mem'; series: Series | null; live: boolean; total?: number }) {
  const [hover, setHover] = useState<number | null>(null);
  const labels = useT();
  const peakText = labels.peak;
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

  const ring = getRing(id);
  const t = live ? ring.t : (series?.t ?? []);
  const values = live ? ring[field] : ((field === 'cpu' ? series?.cpu : series?.mem) ?? []);
  const at = hover !== null && t[hover] !== undefined ? hover : null;
  const span = t.length ? t[t.length - 1]! - t[0]! : 0;
  const shown = live ? liveFrom(ring.t) : 0;

  // Memory in use as an amount at each moment, where the amounts are known.
  const amounts = field === 'mem' && total > 0 ? (live ? ring.used : (series?.used ?? [])) : null;
  const amountAt = at !== null && amounts ? amounts[at] : null;
  const shares: Spread | null = live ? spreadOf(ring[field].slice(shown)) : ((field === 'cpu' ? series?.stats.cpu : series?.stats.mem) ?? null);
  const sizes: Spread | null = !amounts ? null : live ? spreadOf(ring.used.slice(shown).filter((v) => v > 0)) : (series?.stats.used ?? null);
  const figure = (label: string, key: keyof Spread): [string, string, string?] => [label, `${shares![key].toFixed(1)}%`, sizes ? bytesText(sizes[key], 2) : undefined];

  return (
    <div>
      <div className="mb-2 flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1">
        <h2 className="text-[20px] leading-7 font-medium">{title}</h2>
        <p className="flex min-h-5 flex-wrap items-baseline justify-end gap-x-5 text-[13px] leading-5 text-mid tabular-nums">
          {at !== null
            ? values[at] != null && (
                <>
                  <span className="text-hi">
                    <Mark color={C.hi} />
                    {values[at]!.toFixed(1)}%
                  </span>
                  {amountAt ? <span>{`${bytesText(amountAt, 2)} / ${bytesText(total, 2)}`}</span> : null}
                  {!live && withPeak && series?.peak[at] != null && <span>{peakText(series.peak[at]!.toFixed(1))}</span>}
                  <span className="text-low">{stamp(t[at]!, span)}</span>
                </>
              )
            : shares && <Spreads mark={C.hi} items={[figure(labels.statMax, 'max'), figure(labels.statMin, 'min'), figure(labels.statAvg, 'avg')]} />}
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
function PlanSummary({ id, title, plan, cycle, now }: { id: string; title: string; plan: Plan | null; cycle: Server['usage']; now: number }) {
  const t = useT();
  const [asking, setAsking] = useState(false);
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
        <p className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
          <span className={days <= 0 ? 'text-alert' : 'text-mid'}>
            {days > 0 ? t.expiresIn(days, plan.expires) : days === 0 ? t.expiresToday(plan.expires) : t.expiredAgo(-days, plan.expires)}
          </span>
          {/* Paid for another term: the date moves on by the term chosen when this is pressed, and no date has to be typed. */}
          {!isVisitor() ? (
            <>
              {plan.renew ? <span className="text-low">{renewTerm(plan.renew)}</span> : null}
              <button
                type="button"
                onClick={() => setAsking(true)}
                className="text-mid underline decoration-hair-2 underline-offset-4 transition-colors duration-150 ease-stack hover:text-hi"
              >
                {t.renewDone}
              </button>
              <RenewDialog open={asking} onClose={() => setAsking(false)} id={id} title={title} expires={plan.expires} term={plan.renew ?? 0} />
            </>
          ) : null}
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
  // The address the agent connects from. A visitor is given its first half, and only where the admin shows it.
  if (server.addr) rows.push([t.ipAddress, server.addr]);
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
 * How to bring a server's agent up to date. The panel has no way to do it for the server, on purpose,
 * so the page has to say what the admin runs.
 *
 * An agent installed since 0.2.8 left its installer on the server, with the release key: one command
 * there fetches the new installer and runs it only if that key signed it. An older one is brought up
 * the way a new server is: with the lines that check the installer before running it.
 */
function UpdateDialog({ open, server, onClose }: DialogProps) {
  const t = useT();
  const agent = server.host?.agent;
  const local = hasSetup(agent);
  // The page hears from the agent the moment it is back. With the dialog still open then, it has to say
  // that the update is done: left as it was, it would go on to show how the next update is made, and
  // read as one more thing to run.
  const done = !!agent && !olderThan(agent, __AGENT_VERSION__);
  return (
    <Dialog open={open} onClose={onClose} title={done ? t.updatedTitle(serverTitle(server), agent) : t.updateTitle(serverTitle(server), __AGENT_VERSION__)}>
      {done ? (
        <p className="text-[15px] leading-6 text-mid">{t.updatedNote}</p>
      ) : local ? (
        <>
          <p className="text-[15px] leading-6 text-mid">{t.updateHelp}</p>
          <CommandBox className="mt-4" label={t.updateCommand} lines={updateLine} />
        </>
      ) : (
        // Installed over an agent that is there, the installer asks for a token, and the admin has none to hand:
        // the panel shows a token once, when it is made. So the second step says that nothing is typed there.
        <ol>
          <Step n={1} title={t.stepRun}>
            <p className="mt-1 text-[14px] leading-6 text-pretty whitespace-pre-line text-mid">{t.updateFirstNote}</p>
            <VerifiedCommand className="mt-3" label={t.updateCommand} />
          </Step>
          <Step n={2} title={t.stepEnter}>
            <p className="mt-1 text-[14px] leading-6 text-pretty text-mid">{t.stepEnterNote}</p>
          </Step>
        </ol>
      )}
      <div className="mt-6 flex justify-end">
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
  // The installer takes away what it put there. Since 0.2.8 it is kept on the server, and removing asks the
  // panel for nothing. An agent from before is removed by the panel's installer, checked first like any other.
  const agent = server.host?.agent;
  const fromBefore = !!agent && !hasSetup(agent);
  return (
    <Dialog open={open} onClose={onClose} title={t.deleteTitle(serverTitle(server))}>
      <p className="text-[15px] leading-6 text-mid">{t.deleteWarn}</p>
      <p className="mt-4 text-[15px] leading-6 text-mid">{t.uninstallHelp}</p>
      {fromBefore ? <VerifiedCommand className="mt-3" label={t.uninstallCommand} args="uninstall" /> : <CommandBox className="mt-3" label={t.uninstallCommand} lines={uninstallLine} />}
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
