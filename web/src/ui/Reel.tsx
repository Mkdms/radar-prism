import { cx } from '../lib/format.ts';

const DIGITS = ['0', '1', '2', '3', '4', '5', '6', '7', '8', '9'];

/**
 * A figure whose digits roll to their new value. Columns are keyed from the
 * right, so the ones stay the ones when the figure gains or loses a digit.
 */
export function Reel({ value, className }: { value: string; className?: string }) {
  const chars = [...value];
  return (
    <span className={className}>
      <span className="sr-only">{value}</span>
      <span className="reel" aria-hidden="true">
        {chars.map((ch, i) => {
          const place = chars.length - i;
          if (ch < '0' || ch > '9') return <span key={`c${place}`}>{ch}</span>;
          return (
            <span key={`d${place}`} className="reel-col">
              <span className="reel-strip" style={{ transform: `translateY(-${Number(ch) * 10}%)` }}>
                {DIGITS.map((d) => (
                  <span key={d}>{d}</span>
                ))}
              </span>
            </span>
          );
        })}
      </span>
    </span>
  );
}

/** A rolling figure with its unit set smaller beside it. */
export function Reading({
  value,
  unit,
  alert,
  className,
  unitClassName,
}: {
  value: string;
  unit?: string;
  alert?: boolean;
  className?: string;
  unitClassName?: string;
}) {
  return (
    <span className={cx('inline-flex items-baseline whitespace-nowrap', alert && 'text-alert', className)}>
      <Reel value={value} />
      {unit && <span className={cx('ml-[0.18em] text-[0.42em] font-normal', unitClassName)}>{unit}</span>}
    </span>
  );
}
