import { cx } from '../lib/format.ts';
import { useT } from '../lib/i18n.ts';
import { CopyButton } from './CopyButton.tsx';

/*
 * A command to run on a server: its name and the button that copies it along
 * the top, and below them the command, in the accent colour, with a prompt in
 * front. It is the one thing in a dialog that is typed somewhere else, and
 * the colour is what sets it apart from the words around it.
 *
 * A long command is written on several lines, one for each part of it, and a
 * line too long for the box runs on underneath, set in from where it began.
 * Its words stay whole: an option such as -signature is never left with its
 * dash at the end of one row and its name on the next. A word too long for
 * any row, an address on a narrow screen, runs on from where it starts
 * instead of standing alone below the word before it.
 *
 * Nothing shown is other than what would be typed: no character is swapped
 * for a look-alike, so a command picked out with the pointer and copied by
 * hand is still the command.
 */

/** How far a row that runs on is set in from where its line began, in characters. */
const HANG = 4;
/** A word longer than this may not fit a row of a narrow screen, and is let run on there. */
const LONG = 24;

function Row({ text, first, mark }: { text: string; first: boolean; mark?: string }) {
  const lead = text.length - text.trimStart().length;
  const words = text.trimStart().split(' ');
  return (
    <div className={cx('relative pl-[2ch]', first && "before:absolute before:left-0 before:text-low before:content-['$']")}>
      {/* The first row starts where the line's own spaces put it; the padding is where the rows after it start. */}
      <div className="whitespace-pre-wrap" style={{ paddingLeft: `${lead + HANG}ch`, textIndent: `-${lead + HANG}ch` }}>
        {' '.repeat(lead)}
        {words.map((word, i) => (
          <span key={i}>
            {i > 0 && ' '}
            {word === mark ? (
              // The one word a reader may want to compare with another copy of it, so it is set in the colour of the page's words.
              <span className="break-all text-hi">{word}</span>
            ) : (
              <span className={cx('inline-block max-w-full indent-0 wrap-anywhere', word.length > LONG && 'max-sm:inline max-sm:break-all')}>{word}</span>
            )}
          </span>
        ))}
      </div>
    </div>
  );
}

export function CommandBox({
  label,
  lines,
  copy,
  mark,
  className,
}: {
  /** What the command is for, shown above it. */
  label: string;
  /** The command as it is read, one part to a line. */
  lines: string;
  /** What the copy button hands over, when that is not the lines as they are. */
  copy?: string;
  /** One word of the command to pick out, such as a key the reader may want to compare. */
  mark?: string;
  className?: string;
}) {
  const t = useT();
  return (
    <div className={cx('overflow-hidden rounded-[10px] border border-hair bg-raised', className)}>
      <div className="flex h-10 items-center justify-between gap-3 border-b border-hair pr-1 pl-4">
        <span className="truncate text-[13px] leading-5 text-mid">{label}</span>
        <CopyButton text={copy ?? lines} label={t.copy} className="shrink-0" />
      </div>
      <pre className="px-4 py-3.5 font-mono text-[13px] leading-5 text-accent">
        {lines.split('\n').map((text, i) => (
          <Row key={i} text={text} first={i === 0} mark={mark} />
        ))}
      </pre>
    </div>
  );
}
