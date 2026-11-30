import { LogOut, Plus } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { api, setSignedOutHandler } from './lib/api.ts';
import { cx } from './lib/format.ts';
import { setSelfHosted } from './lib/host.ts';
import { useT } from './lib/i18n.ts';
import { connect, getServers, getStatus, useLive } from './lib/live.ts';
import { usePath } from './lib/router.ts';
import { AddServer } from './screens/AddServer.tsx';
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
  return (
    <>
      <Header path={path} onAdd={() => setAdding(true)} onSignedOut={onSignedOut} />
      {/* On a phone the navigation is a second row under the header, so the page starts lower. */}
      <main className="pt-10 sm:pt-0">
        {server ? (
          <ServerScreen key={server[1]} id={server[1]!} />
        ) : path === '/nodes' ? (
          <Nodes />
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
    { to: '/wall', label: t.navWall, active: false },
    { to: '/settings', label: t.navSettings, active: path === '/settings' },
  ];
  const links = nav.map((n) => (
    <Link
      key={n.to}
      to={n.to}
      aria-current={n.active ? 'page' : undefined}
      className={cx('transition-colors duration-150 ease-stack', n.active ? 'text-hi' : 'text-mid hover:text-hi')}
    >
      {n.label}
    </Link>
  ));
  return (
    <header className="absolute inset-x-0 top-0 z-10">
      <div className="mx-auto flex h-16 max-w-[1520px] items-center px-6 sm:px-8">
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
      <nav className="flex h-10 items-start gap-6 px-6 text-[15px] whitespace-nowrap sm:hidden">{links}</nav>
    </header>
  );
}
