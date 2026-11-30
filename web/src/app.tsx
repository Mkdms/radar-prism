import { LayoutDashboard, LogIn, LogOut, Plus } from 'lucide-react';
import { type ReactNode, useCallback, useEffect, useRef, useState } from 'react';
import { api, setSignedOutHandler } from './lib/api.ts';
import { cx } from './lib/format.ts';
import { forgetData } from './lib/history.ts';
import { setSelfHosted } from './lib/host.ts';
import { useT } from './lib/i18n.ts';
import { connect, getServers, getStatus, useLive } from './lib/live.ts';
import { setBase, useAddress, usePath } from './lib/router.ts';
import { type Part, type Shown, setVisitor } from './lib/viewer.ts';
import { AddServer } from './screens/AddServer.tsx';
import { CveScreen, Cves } from './screens/Cves.tsx';
import { Login, Setup, Wordmark } from './screens/Auth.tsx';
import { Nodes } from './screens/Nodes.tsx';
import { Overview } from './screens/Overview.tsx';
import { ServerScreen } from './screens/Server.tsx';
import { Settings } from './screens/Settings.tsx';
import { Wall } from './screens/Wall.tsx';
import { useTheme } from './lib/theme.ts';
import { LanguageSelect, ProjectLink, ThemeToggle } from './ui/LanguageSelect.tsx';
import { Button, Link } from './ui/controls.tsx';

/** What the panel says about itself before anyone has signed in. */
interface State {
  setup: boolean;
  authed: boolean;
  public: Shown;
  selfHosted?: boolean;
}

/** Where the public pages are when they are not the front page. */
const STATUS = '/status';
const SERVER_PATH = /^\/s\/([0-9a-f]{12})$/;

/** Whether a visitor may open this address when the public page is the front page. */
function openToAll(address: string, shown: Shown): boolean {
  return address === '/' || (shown.nodes && address === '/nodes') || (shown.wall && address === '/wall') || (shown.server && SERVER_PATH.test(address));
}

export function App() {
  const [state, setState] = useState<State | null>(null);
  const [unreachable, setUnreachable] = useState(false);
  // Read here so the whole tree renders again with the new colours when the theme changes.
  useTheme();
  const address = useAddress();
  const t = useT();
  const viewer = useRef('');

  const read = useCallback(async (): Promise<void> => {
    try {
      const s = await api<State>('GET', '/api/state');
      setSelfHosted(s.selfHosted === true);
      setState(s);
    } catch {
      // Something already on screen stays there and tries again by itself.
      setState((had) => {
        if (!had) setUnreachable(true);
        return had;
      });
    }
  }, []);
  useEffect(() => void read(), [read]);

  // Stable, because the live connection is rebuilt whenever this function changes.
  const lostSession = useCallback(() => {
    setState((had) => had && { ...had, authed: false });
    void read();
  }, [read]);

  if (!state) {
    if (!unreachable) return null;
    return (
      <Notice title={t.unreachableTitle} lead={t.unreachableLead}>
        <Button className="mt-8" onClick={() => location.reload()}>
          {t.refresh}
        </Button>
      </Notice>
    );
  }
  if (state.setup) return <Setup onDone={() => void read()} />;

  // Who the pages are for. Under /status they are always the public ones, so the admin can see what visitors see.
  const shown = state.public;
  let visitor: Shown | null = null;
  let base = '';
  if (address === STATUS || address.startsWith(STATUS + '/')) {
    if (shown.at === 'off') return <Notice title={t.statusOff} lead={t.statusOffLead} />;
    visitor = shown;
    base = STATUS;
  } else if (!state.authed) {
    if (shown.at !== 'root' || !openToAll(address, shown)) {
      return (
        <Login
          onDone={() => {
            // The front page's "sign in" leads here; the address has done its work.
            if (location.pathname === '/login') history.replaceState(null, '', '/');
            void read();
          }}
        />
      );
    }
    visitor = shown;
  }

  // Both are read by the screens as they draw, so they are set before anything below is.
  setBase(base);
  setVisitor(visitor);
  const kind = visitor ? 'visitor' : 'admin';
  if (viewer.current !== kind) {
    // The admin and a visitor are given different copies of the same data.
    forgetData();
    viewer.current = kind;
  }
  return <Panel key={kind + JSON.stringify(visitor)} visitor={visitor} signedIn={state.authed} onGone={visitor ? read : lostSession} />;
}

/** A page with one thing to say. */
function Notice({ title, lead, children }: { title: string; lead: string; children?: ReactNode }) {
  return (
    <div className="grid min-h-dvh place-items-center px-6 text-center">
      <div>
        <h1 className="text-[28px] leading-9 font-medium">{title}</h1>
        <p className="mt-3 text-mid">{lead}</p>
        {children}
      </div>
    </div>
  );
}

/**
 * The panel's pages. For a visitor they are the same pages, fed by the public
 * connection: nothing to add, edit or set, and only the pages the admin has
 * opened. `onGone` is called when the hub will not have this viewer any more.
 */
function Panel({ visitor, signedIn, onGone }: { visitor: Shown | null; signedIn: boolean; onGone: () => void }) {
  const path = usePath();
  const [adding, setAdding] = useState(false);

  useEffect(() => {
    if (!visitor) setSignedOutHandler(onGone);
    const disconnect = connect(onGone);
    return () => {
      setSignedOutHandler(null);
      disconnect();
    };
  }, [onGone, visitor]);

  const count = useLive(getServers).length;
  const t = useT();
  useEffect(() => {
    document.title = visitor ? `${t.statusTitle} · Radar Prism` : count ? t.titleCount(count) : 'Radar Prism';
  }, [count, t, visitor]);

  const open = (part: Part): boolean => !visitor || visitor[part];
  if (path === '/wall' && open('wall')) return <Wall />;

  const server = open('server') ? SERVER_PATH.exec(path) : null;
  const cve = visitor ? null : /^\/cves\/(CVE-\d{4}-\d{4,7})$/.exec(path);
  return (
    <>
      <Header path={path} visitor={visitor} signedIn={signedIn} onAdd={() => setAdding(true)} onSignedOut={onGone} />
      {/* On a phone the navigation is a second row under the header, so the page starts lower. A visitor with one page has no such row. */}
      <main className={cx((!visitor || visitor.nodes || visitor.wall) && 'pt-10', 'sm:pt-0')}>
        {server ? (
          <ServerScreen key={server[1]} id={server[1]!} />
        ) : path === '/nodes' && open('nodes') ? (
          <Nodes />
        ) : cve ? (
          <CveScreen key={cve[1]} id={cve[1]!} />
        ) : path === '/cves' && !visitor ? (
          <Cves />
        ) : path === '/settings' && !visitor ? (
          <Settings />
        ) : (
          <Overview onAdd={() => setAdding(true)} />
        )}
      </main>
      {!visitor && <AddServer open={adding} onClose={() => setAdding(false)} />}
    </>
  );
}

const ICON = { size: 18, strokeWidth: 1.5 } as const;
/** A link in the header that leaves the pages it is on, drawn like the buttons beside it. */
const WAY_OUT = '-mr-3.5 inline-flex h-9 items-center gap-2 rounded-[10px] px-3.5 text-[14px] font-medium text-mid transition-colors duration-150 ease-stack hover:text-hi';

function Header({
  path,
  visitor,
  signedIn,
  onAdd,
  onSignedOut,
}: {
  path: string;
  visitor: Shown | null;
  signedIn: boolean;
  onAdd: () => void;
  onSignedOut: () => void;
}) {
  const status = useLive(getStatus);
  const t = useT();
  const nav = [
    { to: '/', label: t.navOverview, active: path === '/' || path.startsWith('/s/'), shown: true },
    { to: '/nodes', label: t.navNodes, active: path === '/nodes', shown: !visitor || visitor.nodes },
    { to: '/cves', label: t.navCves, active: path.startsWith('/cves'), shown: !visitor },
    { to: '/wall', label: t.navWall, active: false, shown: !visitor || visitor.wall },
    { to: '/settings', label: t.navSettings, active: path === '/settings', shown: !visitor },
  ].filter((n) => n.shown);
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
  // One page needs no navigation to itself.
  const menu = nav.length > 1;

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
        {menu && <span className="mx-6 hidden h-3.5 w-px bg-hair-2 sm:block" aria-hidden="true" />}
        {menu && <nav className="hidden gap-6 text-[15px] sm:flex">{links}</nav>}
        <div className="ml-auto flex items-center gap-2">
          {status === 'reconnecting' && <span className="mr-2 text-[13px] text-alert">{t.reconnecting}</span>}
          <ThemeToggle />
          <LanguageSelect />
          <ProjectLink />
          {visitor ? (
            // These leave the public pages, so they are plain links and the address decides what comes next.
            signedIn ? (
              <a href="/" className={WAY_OUT}>
                <LayoutDashboard {...ICON} />
                <span className="hidden sm:inline">{t.backToPanel}</span>
              </a>
            ) : (
              <a href={visitor.at === 'root' ? '/login' : '/'} className={WAY_OUT}>
                <LogIn {...ICON} />
                <span className="hidden sm:inline">{t.signIn}</span>
              </a>
            )
          ) : (
            <>
              <Button size="sm" onClick={onAdd}>
                <Plus {...ICON} />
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
                <LogOut {...ICON} />
                <span className="hidden sm:inline">{t.signOut}</span>
              </Button>
            </>
          )}
        </div>
      </div>
      {menu && <nav className="relative -mt-2 flex h-12 items-start gap-6 px-6 text-[15px] whitespace-nowrap sm:hidden">{links}</nav>}
    </header>
  );
}
