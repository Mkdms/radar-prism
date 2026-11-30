import { Check, ChevronDown } from 'lucide-react';
import { type KeyboardEvent, type ReactNode, useEffect, useId, useRef, useState } from 'react';
import { cx } from '../lib/format.ts';

export interface Choice<T extends string> {
  value: T;
  label: string;
  /** BCP 47 tag, so a language's own name is set in the right font. */
  lang?: string;
}

/**
 * A button that opens a short list to pick one value from. It is drawn by the
 * page rather than the system, so it looks the same everywhere, and it keeps
 * what a system menu gives: arrow keys, Home and End, Escape, closing on a
 * click elsewhere, and the checked state read out by screen readers.
 *
 * In a header it is a quiet icon button. With `field` it is a form field
 * instead: the label above, the value in a box as wide as the form.
 */
export function Menu<T extends string>({
  label,
  icon,
  field = false,
  value,
  choices,
  onChange,
  className,
}: {
  /** What the menu chooses. Read out by screen readers, and shown above a field. */
  label: string;
  icon?: ReactNode;
  field?: boolean;
  value: T;
  choices: Choice<T>[];
  onChange: (value: T) => void;
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const id = useId();
  const current = choices.find((c) => c.value === value);
  // Where the keyboard starts when the menu opens: on the value in use.
  const startAt = useRef(0);
  startAt.current = Math.max(0, choices.findIndex((c) => c.value === value));

  useEffect(() => {
    if (!open) return;
    list.current?.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]')[startAt.current]?.focus();
    const away = (e: PointerEvent): void => {
      // Away means anywhere but the button and the list. The label above a field is not part of either, so a
      // press on it, or on the empty stretch beside it, closes the list like a press anywhere else.
      const at = e.target as Node;
      if (!button.current?.contains(at) && !list.current?.contains(at)) setOpen(false);
    };
    document.addEventListener('pointerdown', away);
    return () => document.removeEventListener('pointerdown', away);
  }, [open]);

  const close = (): void => {
    setOpen(false);
    button.current?.focus();
  };

  const onKeys = (e: KeyboardEvent): void => {
    const items = [...(list.current?.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]') ?? [])];
    const at = items.indexOf(document.activeElement as HTMLButtonElement);
    const go = (i: number): void => {
      e.preventDefault();
      items[(i + items.length) % items.length]?.focus();
    };
    if (e.key === 'ArrowDown') go(at + 1);
    else if (e.key === 'ArrowUp') go(at - 1);
    else if (e.key === 'Home') go(0);
    else if (e.key === 'End') go(items.length - 1);
    else if (e.key === 'Escape') {
      e.preventDefault();
      close();
    } else if (e.key === 'Tab') setOpen(false);
  };

  return (
    <div className={cx('relative', className)}>
      {field && (
        <span id={id + '-label'} className="mb-2 block text-[13px] leading-5 text-mid">
          {label}
        </span>
      )}
      <button
        ref={button}
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        aria-label={field ? undefined : label}
        aria-labelledby={field ? `${id}-label ${id}-value` : undefined}
        onClick={() => setOpen((o) => !o)}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown' && !open) {
            e.preventDefault();
            setOpen(true);
          }
        }}
        className={
          field
            ? cx(
                'flex h-11 w-full items-center justify-between gap-3 rounded-[10px] border bg-raised px-3.5 text-left text-[15px] text-hi transition-[border-color] duration-150 ease-stack hover:border-hair-2 focus:outline-none',
                open ? 'border-accent' : 'border-hair focus-visible:border-accent',
              )
            : cx(
                'inline-flex h-9 items-center gap-2 rounded-[10px] px-3.5 text-[14px] font-medium transition-colors duration-150 ease-stack hover:text-hi',
                open ? 'text-hi' : 'text-mid',
              )
        }
      >
        {icon}
        <span id={id + '-value'} className={field ? 'truncate' : 'hidden sm:inline'} lang={current?.lang}>
          {current?.label}
        </span>
        {field && <ChevronDown size={18} strokeWidth={1.5} className="shrink-0 text-mid" />}
      </button>
      {open && (
        <div
          ref={list}
          id={id}
          role="menu"
          aria-label={label}
          onKeyDown={onKeys}
          className={cx('menu-in pop absolute top-full z-30 mt-1 rounded-xl border border-hair bg-sheet p-1', field ? 'inset-x-0' : 'right-0 min-w-[176px]')}
        >
          {choices.map((c) => {
            const checked = c.value === value;
            return (
              <button
                key={c.value}
                type="button"
                role="menuitemradio"
                aria-checked={checked}
                lang={c.lang}
                onClick={() => {
                  onChange(c.value);
                  close();
                }}
                className={cx(
                  'flex h-9 w-full items-center justify-between gap-6 rounded-lg px-3 text-left text-[14px] whitespace-nowrap outline-none transition-colors duration-150 ease-stack hover:bg-raised focus-visible:bg-raised',
                  checked ? 'text-hi' : 'text-mid hover:text-hi focus-visible:text-hi',
                )}
              >
                {c.label}
                {checked && <Check size={16} strokeWidth={1.5} className="shrink-0 text-accent" />}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
