import { Check, ChevronDown } from 'lucide-react';
import { type KeyboardEvent, type ReactNode, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { cx } from '../lib/format.ts';
import { useT } from '../lib/i18n.ts';

// "new york" finds "America/New_York", and "sao" finds "São Paulo".
const fold = (s: string): string =>
  s
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[_\s]+/g, ' ')
    .trim();

/** The tallest the list gets, the least it will open into, and the room below the field that is enough to open downwards. */
const TALL = 288;
const SHORT = 120;
const ENOUGH = 200;
/** Between the field and the list, and between the list and the edge of the window. */
const GAP = 4;
const MARGIN = 8;

/** Where the list goes: under the field, or over it when there is little room below. Window coordinates. */
interface Spot {
  up: boolean;
  room: number;
  left: number;
  width: number;
  /** From the top of the window when it opens downwards, from the bottom when it opens upwards. */
  edge: number;
}

/**
 * A text field with a list under it: type to narrow the list, or scroll it and
 * pick. It is drawn by the page, like Menu, because the browser's own
 * suggestion list opens wherever it likes, cannot be styled, and with a value
 * already in the field shows that one value and nothing else.
 *
 * The list is a popover, so it sits above everything, a dialog included, and is
 * placed against the window. In a dialog it drops past the dialog's edge like
 * any select, instead of being squeezed inside it over the other fields.
 *
 * With `strict` the value is always one from the list (or empty, when the
 * field is not required): text that matches nothing is put back when the field
 * is left. Without it the list only suggests, and any text is a value.
 */
export function Combo({
  label,
  hint,
  value,
  onChange,
  choices,
  strict = false,
  required = false,
  maxLength,
  placeholder,
  autoFocus = false,
}: {
  label: string;
  hint?: ReactNode;
  value: string;
  onChange: (value: string) => void;
  choices: string[];
  strict?: boolean;
  required?: boolean;
  maxLength?: number;
  /** What an empty field means, such as "No category". */
  placeholder?: string;
  /** Start with the cursor here. The list stays shut until the field is typed in or clicked. */
  autoFocus?: boolean;
}) {
  const t = useT();
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  // What is in the box. In a strict field it runs ahead of the value while someone types.
  const [text, setText] = useState(value);
  // Until someone types, the whole list is on offer, not just what matches the value in use.
  const [typed, setTyped] = useState(false);
  const [active, setActive] = useState(-1);
  const [spot, setSpot] = useState<Spot | null>(null);
  // Whether the pointer went down on the field itself. A click on the label reaches the field as a click too,
  // and that one should only put the cursor here, as it does for any other field, not open the list.
  const pressed = useRef(false);

  useEffect(() => setText(value), [value]);

  const shown = useMemo(() => {
    const wanted = typed ? fold(text) : '';
    return wanted ? choices.filter((c) => fold(c).includes(wanted)) : choices;
  }, [choices, text, typed]);

  const locate = (): Spot | null => {
    const box = input.current?.getBoundingClientRect();
    if (!box) return null;
    const below = window.innerHeight - box.bottom - GAP - MARGIN;
    const above = box.top - GAP - MARGIN;
    // Downwards whenever a handful of rows fit there; upwards only when that is clearly the roomier side.
    const up = below < ENOUGH && above > below;
    return {
      up,
      room: Math.max(SHORT, Math.min(TALL, up ? above : below)),
      left: box.left,
      width: box.width,
      edge: up ? window.innerHeight - box.top + GAP : box.bottom + GAP,
    };
  };

  const show = (): void => {
    if (open) return;
    setSpot(locate());
    setTyped(false);
    setActive(choices.indexOf(value));
    setOpen(true);
    // In a strict field the text is a search, so the next keystroke starts a new one. After this event,
    // because a click on text that is already selected drops the selection once the click is handled.
    if (strict) window.setTimeout(() => input.current?.select(), 0);
  };

  const pick = (choice: string): void => {
    setText(choice);
    if (choice !== value) onChange(choice);
    setOpen(false);
  };

  /** Leaving the field: a strict one keeps only text that names a choice. */
  const settle = (): void => {
    setOpen(false);
    if (!strict) return;
    const wanted = fold(text);
    const match = wanted ? choices.find((c) => fold(c) === wanted) : undefined;
    if (match) pick(match);
    else if (!wanted && !required) pick('');
    else setText(value);
  };

  // Keep the option the keyboard is on in view; on opening, bring the value in use to the middle.
  const opened = useRef(false);
  useLayoutEffect(() => {
    const box = list.current;
    const row = box?.querySelector<HTMLElement>('[data-active="true"]');
    if (box && row) {
      if (!opened.current) box.scrollTop = row.offsetTop - (box.clientHeight - row.offsetHeight) / 2;
      else if (row.offsetTop < box.scrollTop) box.scrollTop = row.offsetTop - 4;
      else if (row.offsetTop + row.offsetHeight > box.scrollTop + box.clientHeight) box.scrollTop = row.offsetTop + row.offsetHeight - box.clientHeight + 4;
    }
    opened.current = open;
  }, [open, active, shown]);

  const onKeys = (e: KeyboardEvent<HTMLInputElement>): void => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (!open) return show();
      if (shown.length === 0) return;
      const step = e.key === 'ArrowDown' ? 1 : -1;
      setActive((at) => (at + step + shown.length) % shown.length);
    } else if (e.key === 'Enter' && open) {
      const choice = shown[active];
      // With nothing to pick, a free field lets Enter send the form; a strict one waits for a real choice.
      if (choice === undefined && !strict) return setOpen(false);
      e.preventDefault();
      if (choice !== undefined) pick(choice);
    } else if (e.key === 'Escape' && open) {
      e.preventDefault();
      e.stopPropagation();
      setOpen(false);
      if (strict) setText(value);
    }
  };

  const listed = open && spot !== null && (shown.length > 0 || strict);

  // Into the top layer as soon as it is drawn, and kept on its field while the page or the window moves.
  useLayoutEffect(() => {
    if (!listed) return;
    try {
      list.current?.showPopover();
    } catch {
      // Already showing, or a browser without popovers: it stays where the styles put it.
    }
    const follow = (e: Event): void => {
      if (e.target !== list.current) setSpot(locate());
    };
    window.addEventListener('resize', follow);
    window.addEventListener('scroll', follow, true);
    return () => {
      window.removeEventListener('resize', follow);
      window.removeEventListener('scroll', follow, true);
    };
  }, [listed]);
  return (
    <div>
      <label htmlFor={id} className="mb-2 block w-fit text-[13px] leading-5 text-mid">
        {label}
      </label>
      <div className="relative">
        <input
          ref={input}
          id={id}
          role="combobox"
          aria-expanded={listed}
          aria-controls={listed ? id + '-list' : undefined}
          aria-autocomplete="list"
          aria-activedescendant={listed && active >= 0 && active < shown.length ? `${id}-${active}` : undefined}
          autoComplete="off"
          spellCheck={false}
          required={required}
          maxLength={maxLength}
          placeholder={placeholder}
          autoFocus={autoFocus}
          data-autofocus={autoFocus ? '' : undefined}
          value={text}
          onChange={(e) => {
            const next = e.target.value;
            setText(next);
            setTyped(true);
            // A strict field offers its first match to Enter; a free one waits for the arrow keys.
            setActive(strict && fold(next) ? 0 : -1);
            // Typing opens the list too, so it needs its place as much as a click does.
            if (!open) setSpot(locate());
            setOpen(true);
            if (!strict) onChange(next);
          }}
          onFocus={(e) => {
            if (strict) e.target.select();
          }}
          onPointerDown={() => (pressed.current = true)}
          onClick={() => {
            if (pressed.current) show();
            pressed.current = false;
          }}
          onKeyDown={onKeys}
          onBlur={settle}
          className={cx(
            'h-11 w-full rounded-[10px] border bg-raised pr-11 pl-3.5 text-[15px] text-hi transition-[border-color] duration-150 ease-stack placeholder:text-low hover:border-hair-2 focus:border-accent focus:outline-none',
            listed ? 'border-accent' : 'border-hair',
          )}
        />
        <button
          type="button"
          tabIndex={-1}
          aria-hidden="true"
          // Pressing it must not take the focus out of the field, which would close the list at once.
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => {
            input.current?.focus();
            if (open) setOpen(false);
            else show();
          }}
          className="absolute inset-y-0 right-0 flex w-11 items-center justify-center text-mid transition-colors duration-150 ease-stack hover:text-hi"
        >
          <ChevronDown size={18} strokeWidth={1.5} className={cx('transition-transform duration-150 ease-stack', listed && 'rotate-180')} />
        </button>
        {listed && (
          <div
            ref={list}
            id={id + '-list'}
            role="listbox"
            aria-label={label}
            popover="manual"
            onMouseDown={(e) => e.preventDefault()}
            style={{ maxHeight: spot.room, left: spot.left, width: spot.width, ...(spot.up ? { bottom: spot.edge } : { top: spot.edge }) }}
            className="menu-in pop fixed inset-auto m-0 overflow-y-auto overscroll-contain rounded-xl border border-hair bg-sheet p-1 [scrollbar-color:var(--color-hair-2)_transparent] [scrollbar-width:thin]"
          >
            {shown.length === 0 && <p className="flex h-9 items-center px-3 text-[14px] text-low">{t.noMatch}</p>}
            {shown.map((c, i) => {
              const checked = c === value;
              return (
                <div
                  key={c}
                  id={`${id}-${i}`}
                  role="option"
                  aria-selected={checked}
                  data-active={i === active}
                  onMouseMove={() => i !== active && setActive(i)}
                  onClick={() => pick(c)}
                  className={cx(
                    'flex h-9 cursor-default items-center justify-between gap-6 rounded-lg px-3 text-[14px] whitespace-nowrap',
                    i === active ? 'bg-raised text-hi' : checked ? 'text-hi' : 'text-mid',
                  )}
                >
                  <span className="truncate">{c}</span>
                  {checked && <Check size={16} strokeWidth={1.5} className="shrink-0 text-accent" />}
                </div>
              );
            })}
          </div>
        )}
      </div>
      {hint && <p className="mt-2 text-[13px] leading-5 text-low">{hint}</p>}
    </div>
  );
}
