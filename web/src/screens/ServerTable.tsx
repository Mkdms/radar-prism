import { Fragment, type ReactNode } from 'react';
import type { Sample, Server } from '../lib/api.ts';
import { cx, duration, percent, rateText } from '../lib/format.ts';
import type { Traffic } from '../lib/history.ts';
import { useT } from '../lib/i18n.ts';
import { serverTitle } from '../lib/places.ts';
import { navigate } from '../lib/router.ts';
import { ALERT_AT } from '../lib/theme.ts';
import { SampleLine } from '../ui/SampleLine.tsx';
import { OsIcon } from '../ui/OsIcon.tsx';
import { Grip, type Handle, useSortable } from '../ui/Sortable.tsx';
import { Link } from '../ui/controls.tsx';
import type { Describe, Section } from './ServerList.tsx';
import { Due, type MonthUse, Used, monthUse } from './shared.tsx';

/**
 * The servers as a table, one row each: the view that stays readable with
 * dozens of servers. A named group opens with a filled band, and its rows sit
 * inside the band's edges, so a group reads as one block and not as one more row.
 */
export function ServerTable({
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
  const grouped = sections.some((s) => s.label !== undefined);
  return (
    <table className="w-full border-collapse text-left">
      <thead>
        <tr className="text-[13px] leading-5 text-low">
          <Th className={grouped ? INSET : undefined}>{t.name}</Th>
          <Th right>CPU</Th>
          <Th right className="hidden sm:table-cell">
            {t.memory}
          </Th>
          <Th right className="hidden lg:table-cell">
            {t.disk}
          </Th>
          <Th right>{t.down}</Th>
          <Th right className="hidden sm:table-cell">
            {t.up}
          </Th>
          {traffic !== undefined && (
            <Th right className="hidden lg:table-cell">
              {t.monthNow}
            </Th>
          )}
          <Th right className="hidden xl:table-cell">
            {t.load}
          </Th>
          <Th right className="hidden xl:table-cell">
            {t.uptime}
          </Th>
          {grouped && <th aria-hidden="true" className={GUTTER} />}
        </tr>
      </thead>
      <tbody>
        {sections.map((section, i) => (
          <Fragment key={section.key}>
            {section.label !== undefined && (
              <tr>
                <th colSpan={traffic === undefined ? 9 : 10} scope="colgroup" className={cx('p-0 pb-1 text-left font-normal', i > 0 && 'pt-8')}>
                  {/* A filled strip, a step stronger than a hovered row, so a group's name never reads as one more server. */}
                  <div className="flex h-10 items-center gap-3 rounded-xl bg-tile-hi px-3 text-[15px] leading-5 font-medium sm:px-4">
                    <span className="truncate">{section.label}</span>
                    <span className="shrink-0 text-[13px] font-normal text-mid tabular-nums">{t.nServers(section.servers.length)}</span>
                  </div>
                </th>
              </tr>
            )}
            <Rows servers={section.servers} onReorder={onReorder}>
              {(s, j, grip) => (
                <Row
                  key={s.id}
                  server={s}
                  sample={s.online ? latest[s.id] : undefined}
                  now={now}
                  linked={linked}
                  describe={describe}
                  use={traffic === undefined ? undefined : monthUse(s, traffic)}
                  inset={grouped}
                  ruled={section.label === undefined || j > 0}
                  grip={grip}
                />
              )}
            </Rows>
          </Fragment>
        ))}
      </tbody>
    </table>
  );
}

/** What a row needs to be one that can be dragged: where to hold on to it, and whether it is being carried. */
interface RowGrip {
  ref: (el: HTMLElement | null) => void;
  held: boolean;
  label: string;
  handle: Handle;
}

/**
 * The rows of one group. Where their order is the reader's to set, a row is
 * picked up by the handle beside it and put down in another row's place.
 */
function Rows({ servers, onReorder, children }: { servers: Server[]; onReorder?: (ids: string[]) => void; children: (server: Server, index: number, grip?: RowGrip) => ReactNode }) {
  const t = useT();
  const sort = useSortable(
    servers.map((s) => s.id),
    onReorder ?? (() => {}),
  );
  // One row has no other place to go.
  if (!onReorder || servers.length < 2) return <>{servers.map((s, j) => children(s, j))}</>;
  const byId = new Map(servers.map((s) => [s.id, s]));
  return (
    <>
      {sort.order.map((id, j) => {
        const server = byId.get(id);
        return server ? children(server, j, { ref: sort.item(id), held: sort.dragging === id, label: t.reorder, handle: sort.handle(id) }) : null;
      })}
    </>
  );
}

function Th({ children, right, className }: { children: ReactNode; right?: boolean; className?: string }) {
  return (
    <th scope="col" className={cx('pb-3 font-normal', right ? 'pl-6 text-right' : 'pr-6', className)}>
      {children}
    </th>
  );
}

// Under a band, the rows keep to its inner edge: the name starts where the band's label does, and a gutter closes the row.
const INSET = 'pl-3 sm:pl-4';
// Padding and not a width, which the name's column would squeeze to nothing on a phone.
const GUTTER = 'p-0 pl-3 sm:pl-4';

// Every figure sits on the row's first line, level with the server's name.
const CELL = 'py-4 pl-4 text-right align-top text-[15px] leading-5 whitespace-nowrap tabular-nums sm:pl-6';

function Row({
  server,
  sample,
  now,
  linked,
  describe,
  inset,
  ruled,
  use,
  grip,
}: {
  server: Server;
  sample: Sample | undefined;
  now: number;
  linked: boolean;
  use?: MonthUse | null;
  describe: Describe;
  /** The row sits inside a group's band. */
  inset: boolean;
  /** A hairline above the row. The first row under a band has none: the band is its edge. */
  ruled: boolean;
  /** Given where the row can be dragged to another place in its group. */
  grip?: RowGrip;
}) {
  const state = describe(server, now);
  const to = `/s/${server.id}`;
  return (
    <tr
      ref={grip?.ref}
      onClick={linked ? () => navigate(to) : undefined}
      className={cx(
        'group/row',
        ruled && 'border-t border-hair',
        linked && 'cursor-pointer transition-colors duration-150 ease-stack hover:bg-tile',
        // Carried, the row is over the others and has to cover them.
        grip?.held && 'relative z-20 bg-tile-hi',
      )}
    >
      <td className={cx('relative w-full max-w-0 py-4 pr-2 align-top sm:w-auto sm:max-w-none sm:pr-6', inset && INSET)}>
        {/* In the page's margin, beside the row and level with its middle: nothing in the row gives up room for it. */}
        {grip && (
          <Grip
            label={grip.label}
            className={cx(
              'absolute top-1/2 -left-6 size-6 -translate-y-1/2 sm:-left-8 sm:size-8',
              grip.held ? 'opacity-100' : 'opacity-0 group-hover/row:opacity-100 [@media(hover:none)]:opacity-100',
            )}
            {...grip.handle}
          />
        )}
        <div className="flex items-stretch gap-4">
          <SampleLine stamp={sample?.t} online={!state.alert} className="shrink-0" />
          {/* On a phone the name needs the room more than the mark does. */}
          <OsIcon host={server.host} className={cx('-mr-1 hidden size-5 shrink-0 self-center sm:block', server.online ? 'text-mid' : 'text-low')} />
          <div className="min-w-0">
            {linked ? (
              <Link to={to} onClick={(e) => e.stopPropagation()} className="block truncate text-[15px] leading-5 font-medium">
                {serverTitle(server)}
              </Link>
            ) : (
              <p className="truncate text-[15px] leading-5 font-medium">{serverTitle(server)}</p>
            )}
            <p className={cx('mt-0.5 truncate text-[13px] leading-5', state.alert ? 'text-alert' : 'text-low')}>
              {state.text}
              {use !== undefined && server.plan?.expires && (
                <span className="text-low">
                  {' · '}
                  <Due date={server.plan.expires} now={now} />
                </span>
              )}
            </p>
          </div>
        </div>
      </td>
      <Share value={sample ? sample.cpu : null} />
      <Share value={sample ? percent(sample.memUsed, sample.memTotal) : null} className="hidden sm:table-cell" />
      <Share value={sample ? percent(sample.diskUsed, sample.diskTotal) : null} className="hidden lg:table-cell" />
      <td className={CELL}>{sample ? rateText(sample.rxRate) : <Blank />}</td>
      <td className={cx(CELL, 'hidden sm:table-cell')}>{sample ? rateText(sample.txRate) : <Blank />}</td>
      {use !== undefined && (
        <td className={cx(CELL, 'hidden lg:table-cell')}>
          {/* The column is headed "this month"; a server on a billing cycle of its own says so. */}
          <Used use={use} label={use?.cycle === true} />
        </td>
      )}
      <td className={cx(CELL, 'hidden xl:table-cell')}>{sample ? sample.load[0].toFixed(2) : <Blank />}</td>
      <td className={cx(CELL, 'hidden xl:table-cell')}>{sample ? duration(now / 1000 - sample.boot) : <Blank />}</td>
      {inset && <td aria-hidden="true" className={GUTTER} />}
    </tr>
  );
}

const Blank = () => <span className="text-low">—</span>;

/** A share of capacity: the figure, and under it a hairline meter that turns red near full. */
function Share({ value, className }: { value: number | null; className?: string }) {
  if (value === null) {
    return (
      <td className={cx(CELL, className)}>
        <Blank />
      </td>
    );
  }
  const alert = value >= ALERT_AT;
  return (
    <td className={cx(CELL, className)}>
      <span className={alert ? 'text-alert' : undefined}>{value.toFixed(1)}%</span>
      <span className="mt-3 ml-auto block h-0.5 w-12 overflow-hidden bg-hair sm:w-16">
        <span
          className={cx('block h-full origin-left transition-transform duration-500 ease-stack', alert ? 'bg-alert' : 'bg-mid')}
          style={{ transform: `scaleX(${value / 100})` }}
        />
      </span>
    </td>
  );
}
