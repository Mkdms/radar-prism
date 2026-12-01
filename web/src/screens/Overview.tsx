import { ChevronRight, MapPin } from 'lucide-react';
import { type ReactNode, useState } from 'react';
import type uPlot from 'uplot';
import { netChart } from '../lib/charts.ts';
import { bytes, bytesText, rate } from '../lib/format.ts';
import { groupServers } from '../lib/groups.ts';
import { api } from '../lib/api.ts';
import { useTraffic } from '../lib/history.ts';
import { regionName, useT } from '../lib/i18n.ts';
import { getLatest, getServers, getStatus, getTotalRing, setServerOrder, useLive } from '../lib/live.ts';
import { C } from '../lib/theme.ts';
import { isVisitor, shows } from '../lib/viewer.ts';
import { Menu } from '../ui/Menu.tsx';
import { Plot } from '../ui/Plot.tsx';
import { Reading } from '../ui/Reel.tsx';
import { Button, Link, Tab } from '../ui/controls.tsx';
import { ServerList, ViewToggle } from './ServerList.tsx';
import { DUE_SOON, Legend, daysUntil, useTick } from './shared.tsx';

const ICON = { size: 18, strokeWidth: 1.5 } as const;
const HERO_CHART = netChart({ live: true, bare: true });

const totalBandwidth = (): uPlot.AlignedData => {
  const ring = getTotalRing();
  return [ring.t, ring.rx, ring.tx.map((v) => -v)];
};

function Stat({ value, unit, label }: { value: string; unit: string; label: string }) {
  return (
    <div>
      <dd className="text-[32px] leading-none font-light">
        <Reading value={value} unit={unit} unitClassName="text-[0.5em] text-mid" />
      </dd>
      <dt className="mt-2 text-[15px] leading-5 text-mid">{label}</dt>
    </div>
  );
}

export function Overview({ onAdd }: { onAdd: () => void }) {
  const servers = useLive(getServers);
  const latest = useLive(getLatest);
  const status = useLive(getStatus);
  const now = useTick(10_000);
  const t = useT();
  const [filter, setFilter] = useState<string | null>(null);
  const [country, setCountry] = useState('');
  // A visitor is shown the traffic totals only when the admin has chosen to.
  const traffic = useTraffic(shows('traffic'));

  // The countries the servers are in, the one with most servers first: the filter offers these and no others.
  const perCountry = new Map<string, number>();
  for (const s of servers) if (s.geo?.country) perCountry.set(s.geo.country, (perCountry.get(s.geo.country) ?? 0) + 1);
  const countries = [...perCountry.entries()].sort((a, b) => b[1] - a[1] || regionName(a[0]).localeCompare(regionName(b[0])));
  // A country can vanish while it is selected, when its last server is moved or deleted.
  const inCountry = perCountry.has(country) ? country : '';
  const listed = inCountry ? servers.filter((s) => s.geo?.country === inCountry) : servers;

  const groups = groupServers(listed);
  const categorised = groups.some((g) => g.key !== '');
  // A category can vanish while it is selected, when its last server is moved or deleted.
  const active = filter !== null && groups.some((g) => g.key === filter) ? filter : null;
  const shown = active === null ? groups : groups.filter((g) => g.key === active);

  const online = servers.filter((s) => s.online);
  const down = servers.filter((s) => !s.online && s.lastSeen !== null).length;
  // Renewal dates that are a week away or less, today's and missed ones included.
  const due = servers.filter((s) => s.plan?.expires && daysUntil(s.plan.expires, now) <= DUE_SOON).length;
  let rx = 0;
  let tx = 0;
  let cpu = 0;
  let reporting = 0;
  let memory = 0;
  let cores = 0;
  for (const s of online) {
    const sample = latest[s.id];
    cores += s.host?.cores ?? 0;
    if (!sample) continue;
    rx += sample.rxRate;
    tx += sample.txRate;
    cpu += sample.cpu;
    memory += sample.memTotal;
    reporting++;
  }
  const rxFigure = rate(rx);
  const txFigure = rate(tx);

  // Traffic of the servers that still exist: a deleted server's past is left out.
  const moved = { day: 0, monthDown: 0, monthUp: 0 };
  for (const s of servers) {
    const day = traffic?.day[s.id];
    const month = traffic?.month[s.id];
    moved.day += (day?.[0] ?? 0) + (day?.[1] ?? 0);
    moved.monthDown += month?.[0] ?? 0;
    moved.monthUp += month?.[1] ?? 0;
  }
  const total = (n: number) => (traffic ? bytes(n) : { value: '—', unit: '' });
  const dayFigure = total(moved.day);
  const monthDownFigure = total(moved.monthDown);
  const monthUpFigure = total(moved.monthUp);

  let headline: ReactNode;
  let lead: string;
  if (status === 'connecting') {
    headline = t.connecting;
    lead = t.connectingLead;
  } else if (servers.length === 0) {
    headline = t.noServers;
    // How to add one is for whoever can.
    lead = isVisitor() ? '' : t.noServersLead;
  } else {
    headline =
      down > 0 ? (
        <>
          {t.nOnline(online.length)}
          <br />
          <span className="text-alert">{t.nOffline(down)}</span>
        </>
      ) : online.length === servers.length ? (
        t.allOnline(servers.length)
      ) : (
        t.nOnline(online.length)
      );
    // Cores and memory are sizes: without them there is nothing to add up.
    lead = !reporting ? t.noneOnline : shows('sizes') ? t.fleetLead(cores, bytesText(memory)) : '';
  }
  const hasServers = servers.length > 0;

  /**
   * The servers of one group have been dragged into another order. A group
   * holds some of the servers and the order is one list of them all, so the
   * places the group's servers had in that list are filled again, in the new
   * order: nothing outside the group moves.
   */
  const reorder = (ids: string[]): void => {
    const all = servers.map((s) => s.id);
    const group = new Set(ids);
    let k = 0;
    const next = all.map((id) => (group.has(id) ? ids[k++]! : id));
    setServerOrder(next);
    // Refused, the list goes back to what the panel has.
    api('PUT', '/api/servers/order', { ids: next }).catch(() => setServerOrder(all));
  };

  return (
    <>
      <section className="border-b border-hair pt-16">
        {/*
          The scene: the whole fleet's bandwidth over the last five minutes, edge to edge.
          Older readings dissolve to the left; the right edge is now.
        */}
        <div className="relative mt-6 h-[clamp(200px,32vh,320px)]">
          {hasServers && (
            <>
              <Plot
                build={HERO_CHART}
                live={totalBandwidth}
                className="size-full [mask-image:linear-gradient(90deg,transparent_0%,#000_38%)]"
              />
              <p className="absolute inset-x-0 top-0 mx-auto flex max-w-[1520px] gap-6 px-6 text-[13px] leading-5 text-low sm:px-8">
                <span>{t.bandCaption}</span>
                <Legend color={C.accent}>{t.down}</Legend>
                <Legend color={C.up}>{t.up}</Legend>
              </p>
            </>
          )}
        </div>

        <div className="mx-auto flex max-w-[1520px] flex-col gap-12 px-6 pt-10 pb-14 sm:px-8 lg:flex-row lg:items-end lg:justify-between lg:pb-16">
          <div className="rise max-w-[640px]">
            <h1 className="text-[44px] leading-[1.14] font-medium tracking-[-0.02em] sm:text-[56px]">{headline}</h1>
            {lead && <p className="mt-5 text-[18px] leading-7 text-mid">{lead}</p>}
            {due > 0 &&
              (isVisitor() ? (
                <p className="mt-2 text-[15px] leading-6 text-alert">{t.nDue(due, DUE_SOON)}</p>
              ) : (
                // For the admin it leads to the list where a renewal is noted.
                <Link to="/settings?tab=renewals" className="mt-2 block w-fit text-[15px] leading-6 text-alert underline-offset-4 hover:underline">
                  {t.nDue(due, DUE_SOON)}
                </Link>
              ))}
            {hasServers ? (
              shows('wall') && <Link
                to="/wall"
                className="mt-9 inline-flex h-12 items-center gap-2 edge rounded-xl bg-control px-5 text-[16px] font-medium text-on-control transition-[background-color,transform] duration-150 ease-stack hover:bg-control-hi active:scale-[0.98]"
              >
                {t.openWall}
                <ChevronRight {...ICON} />
              </Link>
            ) : (
              status !== 'connecting' && !isVisitor() && (
                <Button size="lg" className="mt-9" onClick={onAdd}>
                  {t.addServer}
                  <ChevronRight {...ICON} />
                </Button>
              )
            )}
          </div>

          {hasServers && (
            <dl className="rise grid grid-cols-2 gap-x-12 gap-y-8 sm:grid-cols-3 lg:w-[400px] lg:shrink-0 lg:grid-cols-2">
              <Stat value={rxFigure.value} unit={rxFigure.unit} label={t.downTotal} />
              <Stat value={txFigure.value} unit={txFigure.unit} label={t.upTotal} />
              {shows('traffic') && (
                <>
                  <Stat value={monthDownFigure.value} unit={monthDownFigure.unit} label={t.monthDown} />
                  <Stat value={monthUpFigure.value} unit={monthUpFigure.unit} label={t.monthUp} />
                  <Stat value={dayFigure.value} unit={dayFigure.unit} label={t.dayTraffic} />
                </>
              )}
              <Stat value={(reporting ? cpu / reporting : 0).toFixed(1)} unit="%" label={t.avgCpu} />
            </dl>
          )}
        </div>
      </section>

      {hasServers && (
        <section className="mx-auto max-w-[1520px] px-6 pt-12 pb-24 sm:px-8">
          <div className="mb-6 flex flex-wrap items-center justify-between gap-x-8 gap-y-4">
            <h2 className="text-[28px] leading-9 font-medium tracking-[-0.01em]">{t.servers}</h2>
            <div className="flex flex-wrap items-center gap-x-5 gap-y-3">
              {countries.length > 1 && (
                <Menu
                  label={t.location}
                  icon={<MapPin {...ICON} />}
                  value={inCountry}
                  onChange={setCountry}
                  choices={[{ value: '', label: t.allRegions }, ...countries.map(([code, n]) => ({ value: code, label: `${regionName(code)} · ${n}` }))]}
                />
              )}
              {categorised && (
                <div className="flex flex-wrap gap-1" role="tablist" aria-label={t.group}>
                  <Tab selected={active === null} onClick={() => setFilter(null)}>
                    {t.all}
                    <Count n={listed.length} />
                  </Tab>
                  {groups.map((g) => (
                    <Tab key={g.key} selected={active === g.key} onClick={() => setFilter(g.key)}>
                      {g.label}
                      <Count n={g.servers.length} />
                    </Tab>
                  ))}
                </div>
              )}
              <ViewToggle total={servers.length} />
            </div>
          </div>
          <ServerList
            total={servers.length}
            sections={shown.map((g) => ({ key: g.key, label: categorised && active === null ? g.label : undefined, servers: g.servers }))}
            latest={latest}
            now={now}
            onReorder={isVisitor() ? undefined : reorder}
          />
        </section>
      )}
    </>
  );
}

const Count = ({ n }: { n: number }) => <span className="ml-2 text-low tabular-nums">{n}</span>;
