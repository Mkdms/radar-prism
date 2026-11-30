import { useMemo, useState } from 'react';
import type { Server } from '../lib/api.ts';
import { regionName, useT } from '../lib/i18n.ts';
import { getLatest, getServers, getStatus, useLive } from '../lib/live.ts';
import { WorldMap } from '../ui/WorldMap.tsx';
import { Tab } from '../ui/controls.tsx';
import { ServerList, ViewToggle } from './ServerList.tsx';
import { mapNodes, useTick } from './shared.tsx';

/** Servers whose place is not known are listed under this key. */
const NOWHERE = '?';

const regionOf = (s: Server): string => s.geo?.country || NOWHERE;

/**
 * The node map: where the servers are. Everything sits on one left edge, in
 * reading order: the title, the countries to choose from, the map, the servers.
 */
export function Nodes() {
  const servers = useLive(getServers);
  const latest = useLive(getLatest);
  const status = useLive(getStatus);
  const now = useTick(10_000);
  const t = useT();
  const [picked, setPicked] = useState<string | null>(null);

  const regions = useMemo(() => {
    const byKey = new Map<string, Server[]>();
    for (const s of servers) {
      const key = regionOf(s);
      const list = byKey.get(key);
      if (list) list.push(s);
      else byKey.set(key, [s]);
    }
    return [...byKey.entries()]
      .map(([key, list]) => ({ key, servers: list }))
      .sort((a, b) => (a.key === NOWHERE ? 1 : b.key === NOWHERE ? -1 : b.servers.length - a.servers.length || a.key.localeCompare(b.key)));
  }, [servers]);

  // A country can empty out while it is picked, when its last server is moved or deleted.
  const active = picked !== null && regions.some((r) => r.key === picked) ? picked : null;
  const name = (key: string): string => (key === NOWHERE ? t.unknownPlace : regionName(key));
  const placed = regions.filter((r) => r.key !== NOWHERE);
  const nodes = mapNodes(servers, latest, (s) => active !== null && regionOf(s) === active);
  const shown = active === null ? regions : regions.filter((r) => r.key === active);

  return (
    <div className="mx-auto max-w-[1520px] px-6 pt-24 pb-24 sm:px-8">
      <header className="rise flex flex-wrap items-end justify-between gap-x-8 gap-y-6">
        <div>
          <h1 className="text-[40px] leading-[1.15] font-medium tracking-[-0.02em]">{t.nodesTitle}</h1>
          <p className="mt-3 text-[16px] leading-6 text-mid">
            {status === 'connecting'
              ? t.connectingLead
              : servers.length === 0
                ? t.noServersLead
                : placed.length === 0
                  ? t.nodesEmpty
                  : t.nodesLead(servers.length, placed.length)}
          </p>
        </div>
        {regions.length > 0 && (
          <div className="-mx-3 flex flex-wrap gap-1" role="tablist" aria-label={t.nodesTitle}>
            <Tab selected={active === null} onClick={() => setPicked(null)}>
              {t.allRegions}
              <Tally servers={servers} />
            </Tab>
            {regions.map((r) => (
              <Tab key={r.key} selected={active === r.key} onClick={() => setPicked(r.key)}>
                {name(r.key)}
                <Tally servers={r.servers} />
              </Tab>
            ))}
          </div>
        )}
      </header>

      <WorldMap
        nodes={nodes}
        onPick={(node) => {
          const first = servers.find((s) => s.id === node.ids[0]);
          if (first) setPicked(regionOf(first));
        }}
        className="mt-10 aspect-[144/54] w-full"
      />

      {servers.length > 0 && (
        <div className="mt-10">
          <div className="mb-6 flex justify-end">
            <ViewToggle total={servers.length} />
          </div>
          <ServerList total={servers.length} sections={shown.map((r) => ({ key: r.key, label: name(r.key), servers: r.servers }))} latest={latest} now={now} />
        </div>
      )}
    </div>
  );
}

/** How many of a set of servers are online, in red when one of them has gone offline. */
function Tally({ servers }: { servers: Server[] }) {
  const online = servers.filter((s) => s.online).length;
  const down = servers.some((s) => !s.online && s.lastSeen !== null);
  return (
    <span className={down ? 'ml-2 text-alert tabular-nums' : 'ml-2 text-low tabular-nums'}>
      {online}/{servers.length}
    </span>
  );
}
