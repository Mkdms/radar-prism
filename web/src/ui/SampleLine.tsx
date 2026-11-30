import { cx } from '../lib/format.ts';

/**
 * The panel's signature: a hairline that fills once per reporting interval and
 * restarts whenever a reading arrives. Offline it stops, full and red.
 */
export function SampleLine({
  stamp,
  online,
  className,
}: {
  /** Time of the newest reading; a new value restarts the fill. */
  stamp: number | undefined;
  online: boolean;
  className?: string;
}) {
  const state = !online ? 'offline' : stamp === undefined ? 'idle' : 'live';
  return (
    <span className={cx('sample-line', className)} data-state={state} aria-hidden="true">
      <i key={state === 'live' ? stamp : state} />
    </span>
  );
}
