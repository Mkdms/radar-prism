import { LogOut, Plus } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { api, setSignedOutHandler } from './lib/api.ts';
import { cx } from './lib/format.ts';
import { setSelfHosted } from './lib/host.ts';
import { useT } from './lib/i18n.ts';
import { connect, getServers, getStatus, useLive } from './lib/live.ts';
import { usePath } from './lib/router.ts';
import { AddServer } from './screens/AddServer.tsx';
import { CveScreen, Cves } from './screens/Cves.tsx';
import { Login, Setup, Wordmark } from './screens/Auth.tsx';
import { Nodes } from './screens/Nodes.tsx';
import { Overview } from './screens/Overview.tsx';
import { ServerScreen } from './screens/Server.tsx';
import { Settings } from './screens/Settings.tsx';
import { StatusPage } from './screens/Status.tsx';
import { Wall } from './screens/Wall.tsx';
import { useTheme } from './lib/theme.ts';
import { LanguageSelect, ThemeToggle } from './ui/LanguageSelect.tsx';
import { Button, Link } from './ui/controls.tsx';

type Phase = 'loading' | 'setup' | 'login' | 'app' | 'unreachable';

export function App() {
  const [phase, setPhase] = useState<Phase>('loading');
  const [publicPage, setPublicPage] = useState(false);
  // Read here so the whole tree renders again with the new colours when the theme changes.
  useTheme();
  const path = usePath();
  const t = useT();

  useEffect(() => {
    api<{ setup: boolean; authed: boolean; public: boolean; selfHosted?: boolean }>('GET', '/api/state')
      .then((s) => {
        setSelfHosted(s.selfHosted === true);
        setPublicPage(s.public);
        setPhase(s.setup ? 'setup' : s.authed ? 'app' : 'login');
      })
      .catch(() => setPhase('unreachable'));
  }, []);

  // Stable, because the live connection is rebuilt whenever this function changes.
  const signedOut = useCallback(() => setPhase('login'), []);

  if (phase === 'loading') return null;
  if (phase === 'unreachable') {
    return (
      <div className="grid min-h-dvh place-items-center px-6 text-center">
        <div>
          <h1 className="text-[28px] leading-9 font-medium">{t.unreachableTitle}</h1>
          <p className="mt-3 text-mid">{t.unreachableLead}</p>
          <Button className="mt-8" onClick={() => location.reload()}>
            {t.refresh}
          </Button>
        </div>
      </div>
    );
  }
  // The status page is for visitors: it never asks anyone to sign in.
  if (path === '/status') return <StatusPage enabled={publicPage} />;
  if (phase === 'setup') return <Setup onDone={() => setPhase('app')} />;
  if (phase === 'login') return <Login onDone={() => setPhase('app')} />;
  return <Panel onSignedOut={signedOut} />;
}

function Panel({ onSignedOut }: { onSignedOut: () => void }) {
  const path = usePath();
  const [adding, setAdding] = useState(false);

  useEffect(() => {
    setSignedOutHandler(onSignedOut);
    const disconnect = connect(onSignedOut);
    return () => {
      setSignedOutHandler(null);
      disconnect();
    };
  }, [onSignedOut]);

  const count = useLive(getServers).length;
  const t = useT();
  useEffect(() => {
    document.title = count ? t.titleCount(count) : 'Radar Prism';
  }, [count, t]);

  if (path === '/wall') return <Wall />;

  const server = /^\/s\/([0-9a-f]{12})$/.exec(path);
  const cve = /^\/cves\/(CVE-\d{4}-\d{4,7})$/.exec(path);
  return (
    <>
      <Header path={path} onAdd={() => setAdding(true)} onSignedOut={onSignedOut} />
      {/* On a phone the navigation is a second row under the header, so the page starts lower. */}
      <main className="pt-10 sm:pt-0">
        {server ? (
          <ServerScreen key={server[1]} id={server[1]!} />
        ) : path === '/nodes' ? (
          <Nodes />
        ) : cve ? (
          <CveScreen key={cve[1]} id={cve[1]!} />
        ) : path === '/cves' ? (
          <Cves />
        ) : path === '/settings' ? (
          <Settings />
        ) : (
          <Overview onAdd={() => setAdding(true)} />
        )}
      </main>
      <AddServer open={adding} onClose={() => setAdding(false)} />
    </>
  );
}

function Header({ path, onAdd, onSignedOut }: { path: string; onAdd: () => void; onSignedOut: () => void }) {
  const status = useLive(getStatus);
  const t = useT();
  const nav = [
    { to: '/', label: t.navOverview, active: path === '/' || path.startsWith('/s/') },
    { to: '/nodes', label: t.navNodes, active: path === '/nodes' },
    { to: '/cves', label: t.navCves, active: path.startsWith('/cves') },
    { to: '/wall', label: t.navWall, active: false },
    { to: '/settings', label: t.navSettings, active: path === '/settings' },
  ];
  // The line under the page you are on. It is as wide as the word and drawn in the text's own colour.
  const links = nav.map((n) => (
    <Link
      key={n.to}
      to={n.to}
      aria-current={n.active ? 'page' : undefined}
      className={cx(
        'relative flex h-10 items-center transition-colors duration-150 ease-stack',
        'after:absolute after:inset-x-0 after:bottom-0.5 after:h-0.5 after:origin-left after:bg-hi after:transition-transform after:duration-500 after:ease-stack',
        n.active ? 'text-hi after:scale-x-100' : 'text-mid after:scale-x-0 hover:text-hi',
      )}
    >
      {n.label}
    </Link>
  ));

  // The header stays put. Once the page has moved under it, it stands on the veil.
  const [scrolled, setScrolled] = useState(false);
  useEffect(() => {
    const read = () => setScrolled(window.scrollY > 8);
    read();
    window.addEventListener('scroll', read, { passive: true });
    return () => window.removeEventListener('scroll', read);
  }, []);

  return (
    <header className="fixed inset-x-0 top-0 z-40">
      <div className="veil" data-on={scrolled} aria-hidden="true">
        <i />
        <i />
        <i />
      </div>
      <div className="relative mx-auto flex h-16 max-w-[1520px] items-center px-6 sm:px-8">
        <Link to="/" className="shrink-0 whitespace-nowrap">
          <Wordmark />
        </Link>
        <span className="mx-6 hidden h-3.5 w-px bg-hair-2 sm:block" aria-hidden="true" />
        <nav className="hidden gap-6 text-[15px] sm:flex">{links}</nav>
        <div className="ml-auto flex items-center gap-2">
          {status === 'reconnecting' && <span className="mr-2 text-[13px] text-alert">{t.reconnecting}</span>}
          <ThemeToggle />
          <LanguageSelect />
          <Button size="sm" onClick={onAdd}>
            <Plus size={18} strokeWidth={1.5} />
            <span className="hidden sm:inline">{t.addServer}</span>
          </Button>
          <Button
            variant="ghost"
            size="sm"
            className="-mr-3.5"
            onClick={async () => {
              try {
                await api('POST', '/api/logout');
              } finally {
                onSignedOut();
              }
            }}
          >
            <LogOut size={18} strokeWidth={1.5} />
            <span className="hidden sm:inline">{t.signOut}</span>
          </Button>
        </div>
      </div>
      <nav className="relative -mt-2 flex h-12 items-start gap-6 px-6 text-[15px] whitespace-nowrap sm:hidden">{links}</nav>
    </header>
  );
}
