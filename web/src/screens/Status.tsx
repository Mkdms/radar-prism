import { type ReactNode, useEffect, useState } from 'react';
import { type Sample, type Server, api } from '../lib/api.ts';
import { rate } from '../lib/format.ts';
import { groupServers } from '../lib/groups.ts';
import { useT } from '../lib/i18n.ts';
import { syncClock } from '../lib/live.ts';
import { LanguageSelect, ThemeToggle } from '../ui/LanguageSelect.tsx';
import { Reading } from '../ui/Reel.tsx';
import { Wordmark } from './Auth.tsx';
import { ServerList, ViewToggle } from './ServerList.tsx';
import { describeServer, useTick } from './shared.tsx';

// What the hub tells visitors: names, state and shares. No totals, no system details, no coordinates.
interface PublicServer {
  id: string;
  name: string;
  group: string;
  lastSeen: number | null;
  online: boolean;
  platform: string;
  country: string;
}

interface PublicSample {
  t: number;
  cpu: number;
  mem: number;
  disk: number;
  rxRate: number;
  txRate: number;
  load: number;
  boot: number;
}

type Message =
  | { type: 'init'; now: number; servers: PublicServer[]; latest: Record<string, PublicSample> }
  | { type: 'servers'; servers: PublicServer[] }
  | { type: 'sample'; id: string; s: PublicSample };

// The table is the admin's, so the public shapes are fitted to it. Memory and disk arrive as shares of 100.
const toServer = (s: PublicServer): Server => ({
  id: s.id,
  name: s.name,
  group: s.group,
  createdAt: 0,
  lastSeen: s.lastSeen,
  online: s.online,
  host: s.platform ? { agent: '', os: '', platform: s.platform, kernel: '', arch: '', virt: '', cpu: '', cores: 0, boot: 0 } : null,
  geo: s.country ? { lat: 0, lon: 0, country: s.country, city: '', manual: false } : null,
  plan: null,
  usage: null,
});

const toSample = (s: PublicSample): Sample => ({
  t: s.t,
  cpu: s.cpu,
  load: [s.load, 0, 0],
  memUsed: s.mem,
  memTotal: 100,
  swapUsed: 0,
  swapTotal: 0,
  diskUsed: s.disk,
  diskTotal: 100,
  rxRate: s.rxRate,
  txRate: s.txRate,
  rxTotal: 0,
  txTotal: 0,
  boot: s.boot,
  procs: 0,
  tcp: 0,
  udp: 0,
});

interface Feed {
  status: 'connecting' | 'live' | 'reconnecting' | 'off';
  servers: Server[];
  latest: Record<string, Sample>;
}

function reduce(feed: Feed, msg: Message): Feed {
  switch (msg.type) {
    case 'init':
      syncClock(msg.now);
      return {
        status: 'live',
        servers: msg.servers.map(toServer),
        latest: Object.fromEntries(Object.entries(msg.latest).map(([id, s]) => [id, toSample(s)])),
      };
    case 'servers':
      return { ...feed, servers: msg.servers.map(toServer) };
    case 'sample':
      return { ...feed, latest: { ...feed.latest, [msg.id]: toSample(msg.s) } };
  }
}

/** The public connection: no cookie, read-only, reopened when it drops. */
function useFeed(enabled: boolean): Feed {
  const [feed, setFeed] = useState<Feed>({ status: enabled ? 'connecting' : 'off', servers: [], latest: {} });
  useEffect(() => {
    if (!enabled) return;
    let ws: WebSocket | null = null;
    let stopped = false;
    let attempts = 0;
    let timer = 0;
    const open = (): void => {
      ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws/public`);
      ws.onopen = () => {
        attempts = 0;
      };
      ws.onmessage = (e) => {
        if (typeof e.data !== 'string' || e.data === 'pong') return;
        try {
          const msg = JSON.parse(e.data) as Message;
          setFeed((f) => reduce(f, msg));
        } catch (err) {
          console.error('bad message from the hub', err);
        }
      };
      ws.onclose = async () => {
        if (stopped) return;
        attempts++;
        setFeed((f) => ({ ...f, status: 'reconnecting' }));
        // The hub hangs up when the admin turns the page off, so ask before trying again.
        try {
          if (!(await api<{ public: boolean }>('GET', '/api/state')).public) return setFeed({ status: 'off', servers: [], latest: {} });
        } catch {
          // offline: keep trying
        }
        if (!stopped) timer = window.setTimeout(open, Math.min(1000 * 2 ** (attempts - 1), 15_000));
      };
    };
    open();
    const ping = window.setInterval(() => ws?.readyState === WebSocket.OPEN && ws.send('ping'), 30_000);
    return () => {
      stopped = true;
      window.clearTimeout(timer);
      window.clearInterval(ping);
      ws?.close();
    };
  }, [enabled]);
  return feed;
}


/** The read-only page anyone can open when the admin has turned it on. */
export function StatusPage({ enabled }: { enabled: boolean }) {
  const feed = useFeed(enabled);
  const now = useTick(10_000);
  const t = useT();
  useEffect(() => {
    document.title = `${t.statusTitle} · Radar Prism`;
  }, [t]);

  const { servers, latest } = feed;
  const online = servers.filter((s) => s.online);
  const down = servers.filter((s) => !s.online && s.lastSeen !== null).length;
  let rx = 0;
  let tx = 0;
  let cpu = 0;
  let reporting = 0;
  for (const s of online) {
    const sample = latest[s.id];
    if (!sample) continue;
    rx += sample.rxRate;
    tx += sample.txRate;
    cpu += sample.cpu;
    reporting++;
  }

  let headline: ReactNode;
  let lead = '';
  if (feed.status === 'off') {
    headline = t.statusOff;
    lead = t.statusOffLead;
  } else if (feed.status === 'connecting') {
    headline = t.connecting;
  } else if (servers.length === 0) {
    headline = t.noServers;
  } else if (down > 0) {
    headline = (
      <>
        {t.nOnline(online.length)}
        <br />
        <span className="text-alert">{t.nOffline(down)}</span>
      </>
    );
  } else {
    headline = online.length === servers.length ? t.allOnline(servers.length) : t.nOnline(online.length);
  }

  const groups = groupServers(servers);
  const categorised = groups.some((g) => g.key !== '');
  const rxFigure = rate(rx);
  const txFigure = rate(tx);

  return (
    <div className="min-h-dvh">
      <header className="mx-auto flex h-16 max-w-[1200px] items-center justify-between px-6 sm:px-8">
        <Wordmark />
        <div className="flex items-center gap-2">
          {feed.status === 'reconnecting' && <span className="text-[13px] text-alert">{t.reconnecting}</span>}
          {servers.length > 0 && <ViewToggle total={servers.length} className="mr-2" />}
          <ThemeToggle />
          <LanguageSelect className="-mr-3.5" />
        </div>
      </header>
      <main className="mx-auto max-w-[1200px] px-6 pt-14 pb-24 sm:px-8">
        <div className="flex flex-col gap-10 lg:flex-row lg:items-end lg:justify-between">
          <div className="rise">
            <h1 className="text-[44px] leading-[1.14] font-medium tracking-[-0.02em] sm:text-[56px]">{headline}</h1>
            {lead && <p className="mt-5 text-[18px] leading-7 text-mid">{lead}</p>}
          </div>
          {servers.length > 0 && (
            <dl className="rise flex gap-10">
              <Stat value={rxFigure.value} unit={rxFigure.unit} label={t.downTotal} />
              <Stat value={txFigure.value} unit={txFigure.unit} label={t.upTotal} />
              <Stat value={(reporting ? cpu / reporting : 0).toFixed(1)} unit="%" label={t.avgCpu} />
            </dl>
          )}
        </div>
        {servers.length > 0 && (
          <div className="mt-14">
            <ServerList
              total={servers.length}
              sections={groups.map((g) => ({ key: g.key, label: categorised ? g.label : undefined, servers: g.servers }))}
              latest={latest}
              now={now}
              linked={false}
              describe={describeServer}
            />
          </div>
        )}
      </main>
    </div>
  );
}

function Stat({ value, unit, label }: { value: string; unit: string; label: string }) {
  return (
    <div>
      <dd className="text-[28px] leading-none font-light">
        <Reading value={value} unit={unit} unitClassName="text-[0.5em] text-mid" />
      </dd>
      <dt className="mt-2 text-[14px] leading-5 text-mid">{label}</dt>
    </div>
  );
}
