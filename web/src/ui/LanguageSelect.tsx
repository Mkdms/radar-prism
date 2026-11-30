import { Languages, Moon, Sun } from 'lucide-react';
import { cx } from '../lib/format.ts';
import { LOCALES, setLocale, useLocale, useT } from '../lib/i18n.ts';
import { setTheme, useTheme } from '../lib/theme.ts';
import { Menu } from './Menu.tsx';

const ICON = { size: 18, strokeWidth: 1.5 } as const;

/** The language switch: each language under its own name. */
export function LanguageSelect({ className }: { className?: string }) {
  const locale = useLocale();
  const t = useT();
  return (
    <Menu
      label={t.language}
      icon={<Languages {...ICON} />}
      value={locale}
      choices={LOCALES.map((l) => ({ value: l.key, label: l.label, lang: l.tag }))}
      onChange={setLocale}
      className={className}
    />
  );
}

/** Where the project lives. */
const PROJECT = 'https://github.com/Mkdms/radar-prism';

/**
 * A way to the project on GitHub, drawn like the buttons beside it. The mark
 * is GitHub's own, which the icon set no longer carries; it is filled, as the
 * marks of the operating systems are, and takes the colour of the text.
 * The link sends no referrer, so GitHub is not told which panel it came from.
 */
export function ProjectLink({ className }: { className?: string }) {
  const label = useT().projectLink;
  return (
    <a
      href={PROJECT}
      target="_blank"
      rel="noreferrer"
      aria-label={label}
      title={label}
      className={cx('inline-flex size-9 items-center justify-center rounded-[10px] text-mid transition-colors duration-150 ease-stack hover:text-hi', className)}
    >
      <svg viewBox="0 0 16 16" width="18" height="18" fill="currentColor" aria-hidden="true">
        <path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27s1.36.09 2 .27c1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.01 8.01 0 0 0 16 8c0-4.42-3.58-8-8-8Z" />
      </svg>
    </a>
  );
}

/** Switches between the dark and the light theme. The icon shows the theme in use. */
export function ThemeToggle({ className }: { className?: string }) {
  const theme = useTheme();
  const t = useT();
  const label = theme === 'dark' ? t.themeToLight : t.themeToDark;
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}
      className={cx(
        'inline-flex size-9 items-center justify-center rounded-[10px] text-mid transition-colors duration-150 ease-stack hover:text-hi',
        className,
      )}
    >
      {theme === 'dark' ? <Moon {...ICON} /> : <Sun {...ICON} />}
    </button>
  );
}
