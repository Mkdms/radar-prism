import { LayoutGrid, List } from 'lucide-react';
import type { ReactNode } from 'react';
import type { Sample, Server } from '../lib/api.ts';
import { cx } from '../lib/format.ts';
import { type Traffic, useTraffic } from '../lib/history.ts';
import { useT } from '../lib/i18n.ts';
import { type View, setView, useView } from '../lib/view.ts';
import { shows } from '../lib/viewer.ts';
import { ServerCards } from './ServerCards.tsx';
import { ServerTable } from './ServerTable.tsx';
import { describeServer } from './shared.tsx';

export interface Section {
  key: string;
  /** The group's name, shown as a heading over its servers. Leave out for a plain list. */
  label?: string;
  servers: Server[];
}

export type Describe = (server: Server, nowMs: number) => { text: string; alert: boolean };

const count = (sections: Section[]): number => sections.reduce((n, s) => n + s.servers.length, 0);

/**
 * The servers with their live figures, as cards or as a table, used on the
 * overview and the node map. For a visitor a server opens onto its own page,
 * and the list has a column for traffic, only where the admin shows those.
 * `total` is the number of servers the page has in all, so that picking one
 * group does not flip the view.
 */
export function ServerList({
  sections,
  latest,
  now,
  total,
  linked = shows('server'),
  describe = describeServer,
  onReorder,
}: {
  sections: Section[];
  latest: Record<string, Sample>;
  now: number;
  total?: number;
  linked?: boolean;
  describe?: Describe;
  /**
   * Given where the order of the servers is the reader's to set: a section's
   * servers can then be dragged into another order among themselves, and this
   * is told the section's ids in their new order.
   */
  onReorder?: (ids: string[]) => void;
}) {
  const view = useView(total ?? count(sections));
  const Shown = view === 'cards' ? ServerCards : ServerTable;
  const list = (traffic?: Traffic | null) => <Shown sections={sections} latest={latest} now={now} linked={linked} describe={describe} traffic={traffic} onReorder={onReorder} />;
  // Traffic comes from two things a visitor may or may not be shown: the totals, and what a plan's cycle has used.
  return shows('traffic') || shows('plan') ? <WithTraffic>{list}</WithTraffic> : list();
}

function WithTraffic({ children }: { children: (traffic: Traffic | null) => ReactNode }) {
  return <>{children(useTraffic())}</>;
}

const ICON = { size: 18, strokeWidth: 1.5 } as const;

/** The switch between the two views. `total` is the same number given to the list beside it. */
export function ViewToggle({ total, className }: { total: number; className?: string }) {
  const t = useT();
  const view = useView(total);
  const choice = (value: View, label: string, icon: ReactNode) => (
    <button
      type="button"
      aria-label={label}
      title={label}
      aria-pressed={view === value}
      onClick={() => setView(value)}
      className={cx(
        'inline-flex size-8 items-center justify-center rounded-lg transition-colors duration-150 ease-stack',
        view === value ? 'edge bg-raised text-hi' : 'text-mid hover:text-hi',
      )}
    >
      {icon}
    </button>
  );
  return (
    <div className={cx('flex gap-1', className)} role="group" aria-label={t.viewLabel}>
      {choice('cards', t.viewCards, <LayoutGrid {...ICON} />)}
      {choice('list', t.viewList, <List {...ICON} />)}
    </div>
  );
}
