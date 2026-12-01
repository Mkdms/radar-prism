import type { ReactNode } from 'react';
import type { Sample, Server } from '../lib/api.ts';
import { type Figure, bytes, bytesText, cx, duration, percent, rateText } from '../lib/format.ts';
import type { Traffic } from '../lib/history.ts';
import { useT } from '../lib/i18n.ts';
import { serverTitle } from '../lib/places.ts';
import { ALERT_AT, C } from '../lib/theme.ts';
import { OsIcon } from '../ui/OsIcon.tsx';
import { SampleLine } from '../ui/SampleLine.tsx';
import { Grip, useSortable } from '../ui/Sortable.tsx';
import { Link } from '../ui/controls.tsx';
import type { Describe, Section } from './ServerList.tsx';
import { Due, Legend, type MonthUse, Used, monthUse } from './shared.tsx';

// A group is as wide as the servers it holds, up to the width of the page: two columns on a tablet, three on a desktop.
const SPAN_MD = ['', 'md:col-span-1', 'md:col-span-2'];
const SPAN_XL = ['', 'xl:col-span-1', 'xl:col-span-2', 'xl:col-span-3'];
const COLS_MD = ['', 'md:grid-cols-1', 'md:grid-cols-2'];
const COLS_XL = ['', 'xl:grid-cols-1', 'xl:grid-cols-2', 'xl:grid-cols-3'];

/**
 * The servers as cards: the view for taking in a handful at a glance. Each
 * card sits straight on the page, and a named group is a heading over its
 * cards, with more room between two groups than between two cards. Groups
 * keep their order and stay on the page's grid; small ones that follow each
 * other share a row, so six groups of one server are two rows and not six.
 */
export function ServerCards({
  sections,
  latest,
  now,
  linked,
  describe,
  traffic,
  onReorder,
}: {
  sections: Section[];
  latest: Record<string, Sample>;
  now: number;
  linked: boolean;
  describe: Describe;
  /** Traffic totals, null while they load. Left out where they are not shown. */
  traffic?: Traffic | null;
  onReorder?: (ids: string[]) => void;
}) {
  const t = useT();
  const card = (s: Server, gripped = false): ReactNode => (
    <Card
      key={s.id}
      server={s}
      gripped={gripped}
      sample={s.online ? latest[s.id] : undefined}
      now={now}
      linked={linked}
      describe={describe}
      use={traffic === undefined ? undefined : monthUse(s, traffic)}
    />
  );
  return (
    <div className="grid grid-cols-1 gap-x-4 gap-y-12 md:grid-cols-2 xl:grid-cols-3">
      {sections.map((section) => {
        const n = section.servers.length;
        if (section.label === undefined) {
          return (
            <Deck key={section.key} servers={section.servers} onReorder={onReorder} className="col-span-full grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
              {card}
            </Deck>
          );
        }
        return (
          <section key={section.key} className={cx('min-w-0', SPAN_MD[Math.min(n, 2)], SPAN_XL[Math.min(n, 3)])}>
            <h3 className="mb-4 flex items-baseline gap-3 text-[20px] leading-7 font-medium">
              <span className="truncate">{section.label}</span>
              <span className="shrink-0 text-[13px] leading-5 font-normal text-low tabular-nums">{t.nServers(n)}</span>
            </h3>
            <Deck servers={section.servers} onReorder={onReorder} className={cx('grid grid-cols-1 gap-4', COLS_MD[Math.min(n, 2)], COLS_XL[Math.min(n, 3)])}>
              {card}
            </Deck>
          </section>
        );
      })}
    </div>
  );
}

/**
 * The cards of one group. Where their order is the reader's to set, a card is
 * picked up by the handle in its corner and put down in another card's place.
 */
function Deck({ servers, className, onReorder, children }: { servers: Server[]; className: string; onReorder?: (ids: string[]) => void; children: (server: Server, gripped?: boolean) => ReactNode }) {
  const t = useT();
  const sort = useSortable(
    servers.map((s) => s.id),
    onReorder ?? (() => {}),
  );
  // One card has no other place to go.
  if (!onReorder || servers.length < 2) return <div className={className}>{servers.map((s) => children(s))}</div>;
  const byId = new Map(servers.map((s) => [s.id, s]));
  return (
    <div className={className}>
      {sort.order.map((id) => {
        const server = byId.get(id);
        if (!server) return null;
        const held = sort.dragging === id;
        return (
          // While it is carried the card is over the others: a soft shadow says so, and nothing else about it changes.
          <div key={id} ref={sort.item(id)} className={cx('group/card relative rounded-2xl', held && 'z-20 shadow-[0_16px_40px_rgb(0_0_0/0.28)]')}>
            {children(server, true)}
            {/* In the card's first line, level with the system's mark and just before it. */}
            <Grip
              label={t.reorder}
              className={cx(
                'absolute top-4 right-[52px] size-8 sm:top-5 sm:right-14',
                held ? 'opacity-100' : 'opacity-0 group-hover/card:opacity-100 [@media(hover:none)]:opacity-100',
              )}
              {...sort.handle(id)}
            />
          </div>
        );
      })}
    </div>
  );
}

function Card({
  server,
  sample,
  now,
  linked,
  describe,
  use,
  gripped = false,
}: {
  server: Server;
  sample: Sample | undefined;
  now: number;
  linked: boolean;
  describe: Describe;
  use?: MonthUse | null;
  /** The card has a handle laid over its first line, before the system's mark: the name leaves it room. */
  gripped?: boolean;
}) {
  const t = useT();
  const state = describe(server, now);
  const surface = 'block h-full rounded-2xl bg-tile p-5 sm:p-6';
  const body = (
    <>
      <div className="flex items-stretch gap-4">
        <SampleLine stamp={sample?.t} online={!state.alert} className="shrink-0" />
        <div className={cx('min-w-0 flex-1', gripped && 'pr-8')}>
          <p className="truncate text-[17px] leading-6 font-medium">{serverTitle(server)}</p>
          <p className={cx('mt-0.5 truncate text-[13px] leading-5', state.alert ? 'text-alert' : 'text-low')}>{state.text}</p>
        </div>
        <OsIcon host={server.host} className={cx('size-6 shrink-0', server.online ? 'text-mid' : 'text-low')} />
      </div>
      {/* With traffic there are four gauges: side by side where the card has the room, two by two where it has not. */}
      <div className={cx('mt-6', use !== undefined && '@container')}>
        <dl className={cx('grid', use === undefined ? 'grid-cols-3 gap-5' : 'grid-cols-2 gap-x-4 gap-y-6 @xs:grid-cols-4')}>
          <Share label="CPU" value={sample ? sample.cpu : null} />
          <Share label={t.memory} value={sample ? percent(sample.memUsed, sample.memTotal) : null} />
          <Share label={t.disk} value={sample ? percent(sample.diskUsed, sample.diskTotal) : null} />
          {use !== undefined && <Traffic use={use} />}
        </dl>
      </div>
      {/* Two lines where the card has the room. On a narrow one what stands at the right moves under its line, whole, instead of being cut short. */}
      <div className="mt-6 border-t border-hair pt-4 text-[13px] leading-5 whitespace-nowrap tabular-nums">
        <p className="flex flex-wrap gap-x-5 gap-y-1 text-mid">
          <Legend color={C.accent}>
            <span className="sr-only">{t.down}</span>
            {sample ? rateText(sample.rxRate) : '—'}
          </Legend>
          <Legend color={C.up}>
            <span className="sr-only">{t.up}</span>
            {sample ? rateText(sample.txRate) : '—'}
          </Legend>
          {/* The gauge above gives the share of the allowance. This says how much that leaves. */}
          {use && use.quota > 0 && (
            <span className="ml-auto text-right">
              <Used use={use} />
            </span>
          )}
        </p>
        <p className="mt-1 flex min-h-5 flex-wrap gap-x-4 gap-y-1 text-low">
          <span>
            {sample && (
              <>
                {t.load} {sample.load[0].toFixed(2)} · {t.upFor(duration(now / 1000 - sample.boot))}
              </>
            )}
          </span>
          {use !== undefined && server.plan?.expires && (
            <span className="ml-auto text-right">
              <Due date={server.plan.expires} now={now} />
            </span>
          )}
        </p>
      </div>
    </>
  );
  return linked ? (
    <Link to={`/s/${server.id}`} className={cx(surface, 'transition-[background-color,transform] duration-150 ease-stack hover:bg-tile-hi active:scale-[0.99]')}>
      {body}
    </Link>
  ) : (
    <div className={surface}>{body}</div>
  );
}

/**
 * Traffic as the fourth gauge. Under an allowance it is a share like the other three: how much of it is used.
 * Without one there is nothing to fill, so it is the amount moved this month or this cycle, over an empty meter.
 */
function Traffic({ use }: { use: MonthUse | null }) {
  const t = useT();
  if (!use) return <Share label={t.traffic} value={null} />;
  const split = `${t.down} ${bytesText(use.down)} · ${t.up} ${bytesText(use.up)}`;
  if (use.quota > 0) {
    const share = (use.used / use.quota) * 100;
    // Far past the allowance the figure would not fit the column, and says nothing more than "far past".
    return <Share label={t.traffic} value={Math.min(share, 999)} title={`${t.usedOf(bytesText(use.used), bytesText(use.quota), Math.floor(share))} · ${split}`} />;
  }
  return <Share label={use.cycle ? t.trafficCycle : t.trafficMonth} value={null} amount={bytes(use.used)} title={split} />;
}

/** A share of capacity: the figure, and under it a hairline meter that turns red near full. */
function Share({ label, value, amount, title }: { label: string; value: number | null; amount?: Figure; title?: string }) {
  const alert = value !== null && value >= ALERT_AT;
  return (
    <div title={title}>
      <dt className="truncate text-[13px] leading-5 text-low">{label}</dt>
      <dd className={cx('mt-1 text-[22px] leading-7 font-light tabular-nums', alert && 'text-alert')}>
        {amount ? (
          <>
            {amount.value}
            <span className="ml-1 text-[13px] text-mid">{amount.unit}</span>
          </>
        ) : value === null ? (
          <span className="text-low">—</span>
        ) : (
          <>
            {value.toFixed(1)}
            <span className={cx('ml-0.5 text-[13px]', !alert && 'text-mid')}>%</span>
          </>
        )}
      </dd>
      <span className="mt-2 block h-0.5 overflow-hidden bg-hair">
        {value !== null && (
          <span
            className={cx('block h-full origin-left transition-transform duration-500 ease-stack', alert ? 'bg-alert' : 'bg-mid')}
            style={{ transform: `scaleX(${Math.min(1, value / 100)})` }}
          />
        )}
      </span>
    </div>
  );
}
