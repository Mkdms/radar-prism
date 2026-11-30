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
