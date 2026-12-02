import {
  type AnchorHTMLAttributes,
  type ButtonHTMLAttributes,
  type InputHTMLAttributes,
  type ReactNode,
  useId,
  useRef,
} from 'react';
import { cx } from '../lib/format.ts';
import { hrefTo, navigate } from '../lib/router.ts';

const BUTTON =
  'inline-flex items-center justify-center gap-2 whitespace-nowrap font-medium transition-[background-color,color,transform] duration-150 ease-stack active:scale-[0.98] disabled:pointer-events-none disabled:opacity-40';

const VARIANT = {
  // The reference site's button: dark grey on black, with a faint top edge.
  control: 'edge bg-control text-on-control hover:bg-control-hi',
  light: 'bg-hi text-on-hi hover:opacity-90',
  ghost: 'text-mid hover:text-hi',
  danger: 'text-alert hover:bg-alert/10',
} as const;

const SIZE = {
  sm: 'h-9 rounded-[10px] px-3.5 text-[14px]',
  md: 'h-11 rounded-[10px] px-[18px] text-[15px]',
  lg: 'h-12 rounded-xl px-5 text-[16px]',
  // A button that is only an icon: as tall as the small one, and square.
  icon: 'size-9 rounded-[10px]',
} as const;

export function Button({
  variant = 'control',
  size = 'md',
  className,
  type = 'button',
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: keyof typeof VARIANT; size?: keyof typeof SIZE }) {
  return <button type={type} className={cx(BUTTON, VARIANT[variant], SIZE[size], className)} {...rest} />;
}

/** One choice in a row of tabs, used for time ranges and categories. */
export function Tab({ selected, className, ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & { selected: boolean }) {
  return (
    <button
      type="button"
      role="tab"
      aria-selected={selected}
      className={cx(
        'h-8 rounded-lg px-3 text-[14px] whitespace-nowrap transition-colors duration-150 ease-stack',
        selected ? 'edge bg-raised text-hi' : 'text-mid hover:text-hi',
        className,
      )}
      {...rest}
    />
  );
}

/** An in-app link: a real anchor that changes the path without reloading. */
export function Link({ to, onClick, ...rest }: AnchorHTMLAttributes<HTMLAnchorElement> & { to: string }) {
  return (
    <a
      href={hrefTo(to)}
      onClick={(e) => {
        onClick?.(e);
        if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
        e.preventDefault();
        navigate(to);
      }}
      {...rest}
    />
  );
}

export function Field({
  label,
  hint,
  lead,
  className,
  ...input
}: InputHTMLAttributes<HTMLInputElement> & {
  label: string;
  hint?: ReactNode;
  /** Text the page writes in front of what is typed, inside the field: the "日本 · " before a server's name. */
  lead?: string;
}) {
  const id = useId();
  const box = useRef<HTMLInputElement>(null);
  return (
    <div>
      <label htmlFor={id} className="mb-2 block w-fit text-[13px] leading-5 text-mid">
        {label}
      </label>
      {lead ? (
        // The frame is drawn by the wrapper, so the lead and the typed text share one field.
        <div
          // A press on the lead goes to the input, as it would anywhere else in the field.
          onMouseDown={(e) => {
            if (e.target === box.current) return;
            e.preventDefault();
            box.current?.focus();
          }}
          className="flex h-11 w-full cursor-text items-center rounded-[10px] border border-hair bg-raised px-3.5 text-[15px] transition-[border-color] duration-150 ease-stack focus-within:border-accent hover:border-hair-2 focus-within:hover:border-accent"
        >
          <span id={id + '-lead'} className="shrink-0 whitespace-pre text-mid">
            {lead}
          </span>
          <input
            ref={box}
            id={id}
            aria-describedby={id + '-lead'}
            data-autofocus={input.autoFocus ? '' : undefined}
            className={cx('h-full min-w-0 flex-1 bg-transparent text-hi placeholder:text-low focus:outline-none', className)}
            {...input}
          />
        </div>
      ) : (
        <input
          id={id}
          data-autofocus={input.autoFocus ? '' : undefined}
          className={cx(
            'h-11 w-full rounded-[10px] border border-hair bg-raised px-3.5 text-[15px] text-hi transition-[border-color] duration-150 ease-stack placeholder:text-low hover:border-hair-2 focus:border-accent focus:outline-none',
            className,
          )}
          {...input}
        />
      )}
      {hint && <p className="mt-2 text-[13px] leading-5 text-low">{hint}</p>}
    </div>
  );
}

/** A form's error line. It keeps its height so the layout does not jump. */
export function FormError({ children }: { children: ReactNode }) {
  return (
    <p role="alert" className="min-h-5 text-[13px] leading-5 text-alert">
      {children}
    </p>
  );
}
