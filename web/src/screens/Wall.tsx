import { Maximize, X } from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type uPlot from 'uplot';
import type { Sample, Server } from '../lib/api.ts';
import { netChart } from '../lib/charts.ts';
import { cx, duration, percent, rate } from '../lib/format.ts';
import { groupServers } from '../lib/groups.ts';
import { useT } from '../lib/i18n.ts';
import { serverTitle } from '../lib/places.ts';
import { getLatest, getRing, getServers, useLive } from '../lib/live.ts';
import { ALERT_AT, CI } from '../lib/theme.ts';
import { shows } from '../lib/viewer.ts';
import { Plot } from '../ui/Plot.tsx';
import { Reading } from '../ui/Reel.tsx';
import { Button, Link } from '../ui/controls.tsx';
import { Wordmark } from './Auth.tsx';
import { Legend, describeServer, useTick } from './shared.tsx';

const ICON = { size: 18, strokeWidth: 1.5 } as const;
const TURN_MS = 10_000;
const PANEL_CHART = netChart({ live: true, bare: true, flip: true });
const EASE = [0.5, 0, 0, 1] as const;
const STACK = { duration: 0.6, ease: EASE };

/**
 * The wall: one server per screen, turning every ten seconds. The layout and
 * the stacked transition follow the reference site's feature section, with a
 * list on the left, a timer line, the subject, and a floating card.
 */
export function Wall() {
  const all = useLive(getServers);
  const latest = useLive(getLatest);
  const now = useTick(10_000);
  const t = useT();
  // The wall turns through the servers category by category, in the order the list shows them.
  const groups = useMemo(() => groupServers(all), [all]);
  const servers = useMemo(() => groups.flatMap((g) => g.servers), [groups]);
  const categorised = groups.some((g) => g.key !== '');
  const [index, setIndex] = useState(0);
  const [direction, setDirection] = useState(1);
  const [paused, setPaused] = useState(false);
  const [turn, setTurn] = useState(0);
  const lastWheel = useRef(0);

  const count = servers.length;
  const current = count ? servers[Math.min(index, count - 1)] : undefined;

  const go = useCallback(
    (step: number) => {
      if (count < 2) return;
      setDirection(step > 0 ? 1 : -1);
      setIndex((i) => (Math.min(i, count - 1) + step + count) % count);
      setTurn((n) => n + 1);
    },
    [count],
  );

  const select = (i: number) => {
    setDirection(i >= index ? 1 : -1);
    setIndex(i);
    setTurn((n) => n + 1);
  };

  useEffect(() => {
    if (paused || count < 2) return;
    const timer = window.setTimeout(() => go(1), TURN_MS);
    return () => window.clearTimeout(timer);
  }, [paused, count, turn, go]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'ArrowDown' || e.key === 'PageDown' || e.key === ' ') go(1);
      else if (e.key === 'ArrowUp' || e.key === 'PageUp') go(-1);
      else if (e.key === 'Escape' && !document.fullscreenElement) history.back();
      else return;
      e.preventDefault();
    };
    const onWheel = (e: WheelEvent) => {
      if (Math.abs(e.deltaY) < 24 || Date.now() - lastWheel.current < 700) return;
      lastWheel.current = Date.now();
      go(e.deltaY > 0 ? 1 : -1);
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('wheel', onWheel, { passive: true });
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('wheel', onWheel);
    };
  }, [go]);

  const sample = current?.online ? latest[current.id] : undefined;
  const state = current ? describeServer(current, now) : null;

  return (
    <div className="fixed inset-0 flex flex-col overflow-hidden bg-ink">
      <header className="flex h-16 shrink-0 items-center justify-between px-6 sm:px-8">
        <Link to="/">
          <Wordmark />
        </Link>
        <div className="-mr-3.5 flex">
          <Button variant="ghost" size="sm" onClick={() => void document.documentElement.requestFullscreen?.()}>
            <Maximize {...ICON} />
            {t.fullscreen}
          </Button>
          <Link
            to="/"
            className="inline-flex h-9 items-center gap-2 px-3.5 text-[14px] font-medium text-mid transition-colors duration-150 ease-stack hover:text-hi"
          >
            <X {...ICON} />
            {t.exitWall}
          </Link>
        </div>
      </header>

      {!current || !state ? (
        <p className="m-auto text-[18px] text-mid">{t.wallEmpty}</p>
      ) : (
        <div
          className="mx-auto grid w-full max-w-[1680px] flex-1 grid-cols-1 items-center gap-x-10 px-6 pb-16 sm:px-8 lg:grid-cols-[180px_minmax(0,1fr)_400px] xl:grid-cols-[200px_minmax(0,1fr)_440px] xl:gap-x-16"
          onMouseEnter={() => setPaused(true)}
          onMouseLeave={() => {
            // Resuming starts a fresh turn, so the line and the timer stay in step.
            setPaused(false);
            setTurn((n) => n + 1);
          }}
        >
          <nav aria-label={t.servers} className="hidden max-h-[60vh] flex-col gap-1 overflow-y-auto lg:flex">
            {groups.map((g, gi) => (
              <Fragment key={g.key}>
                {/* A category opens with a rule, its name a step brighter than the servers at rest, and lit while the wall is on one of its servers. */}
                {categorised && (
                  <p
                    className={cx(
                      'flex shrink-0 items-baseline justify-between gap-3 pb-1 text-[13px] leading-5 font-medium transition-colors duration-150 ease-stack',
                      gi > 0 && 'mt-5 border-t border-hair pt-4',
                      g.servers.some((s) => s.id === current.id) ? 'text-hi' : 'text-mid',
                    )}
                  >
                    <span className="truncate">{g.label}</span>
                    <span className="shrink-0 font-normal text-low tabular-nums">{t.nServers(g.servers.length)}</span>
                  </p>
                )}
                {g.servers.map((s) => (
                  <button
                    key={s.id}
                    onClick={() => select(servers.indexOf(s))}
                    aria-current={s.id === current.id}
                    className={cx(
                      'flex h-10 shrink-0 items-center gap-2 text-left text-[18px] font-medium transition-colors duration-150 ease-stack',
                      s.id === current.id ? 'text-hi' : 'text-low hover:text-mid',
                    )}
                  >
                    <span className="truncate">{serverTitle(s)}</span>
                    {!s.online && s.lastSeen !== null && <span className="size-1.5 shrink-0 rounded-full bg-alert" aria-label={t.offline} />}
                  </button>
                ))}
              </Fragment>
            ))}
          </nav>

          <div className="flex min-w-0 items-stretch gap-8">
            {/* The timer line: one fill per turn, as on the reference site. It holds while the pointer rests on the wall. */}
            <span className="sample-line turn-line shrink-0" data-paused={paused || count < 2} data-state={state.alert ? 'offline' : 'live'} aria-hidden="true">
              <i key={turn} style={{ animationDuration: `${TURN_MS}ms` }} />
            </span>
            <div className="relative min-w-0 flex-1">
              <AnimatePresence mode="popLayout" custom={direction} initial={false}>
                <motion.div
                  key={current.id}
                  custom={direction}
                  variants={SLIDE}
                  initial="enter"
                  animate="rest"
                  exit="leave"
                  transition={STACK}
                >
                  <Subject server={current} sample={sample} state={state} now={now} />
                </motion.div>
              </AnimatePresence>
            </div>
          </div>

          <div className="relative mt-10 lg:mt-0">
            <AnimatePresence mode="popLayout" custom={direction} initial={false}>
              <motion.div
                key={current.id}
                custom={direction}
                variants={SLIDE}
                initial="enter"
                animate="rest"
                exit="leave"
                transition={{ ...STACK, delay: 0.06 }}
              >
                <BandwidthCard id={current.id} sample={sample} />
              </motion.div>
            </AnimatePresence>
          </div>
        </div>
      )}
    </div>
  );
}

const SLIDE = {
  enter: (dir: number) => ({ opacity: 0, y: 56 * dir }),
  rest: { opacity: 1, y: 0 },
  leave: (dir: number) => ({ opacity: 0, y: -56 * dir }),
};

function Subject({ server, sample, state, now }: { server: Server; sample: Sample | undefined; state: { text: string; alert: boolean }; now: number }) {
  const t = useT();
  const shares = sample
    ? [
        { label: 'CPU', value: sample.cpu },
        { label: t.memory, value: percent(sample.memUsed, sample.memTotal) },
        { label: t.disk, value: percent(sample.diskUsed, sample.diskTotal) },
      ]
    : [];
  return (
    <div className="py-2">
      <p className={cx('text-[18px] leading-7', state.alert ? 'text-alert' : 'text-mid')}>{state.text}</p>
      <h1 className="mt-3 truncate text-[44px] leading-[1.14] font-medium tracking-[-0.02em] xl:text-[56px]">{serverTitle(server)}</h1>
      {sample ? (
        <>
          {/* Whole percents: read from across a room, the decimal is noise. */}
          <dl className="mt-12 grid max-w-[720px] grid-cols-3 gap-x-8">
            {shares.map((s) => (
              <div key={s.label}>
                <dd className="text-[clamp(48px,5vw,88px)] leading-none font-light">
                  <Reading value={String(Math.round(s.value))} unit="%" alert={s.value >= ALERT_AT} unitClassName={s.value >= ALERT_AT ? '' : 'text-mid'} />
                </dd>
                <dt className="mt-3 text-[18px] leading-7 text-mid">{s.label}</dt>
              </div>
            ))}
          </dl>
          <p className="mt-12 text-[18px] leading-7 text-mid tabular-nums">
            {t.load} {sample.load[0].toFixed(2)}
            <span className="mx-4 text-low">/</span>
            {shows('system') && (
              <>
                {t.processes} {sample.procs}
                <span className="mx-4 text-low">/</span>
              </>
            )}
            {t.upFor(duration(now / 1000 - sample.boot))}
          </p>
        </>
      ) : (
        <p className="mt-12 text-[18px] leading-7 text-low">{t.noLive}</p>
      )}
    </div>
  );
}

/**
 * The server's bandwidth right now: both rates as figures, over the same
 * mirrored curve the overview and the server page use.
 */
function BandwidthCard({ id, sample }: { id: string; sample: Sample | undefined }) {
  const t = useT();
  const down = rate(sample?.rxRate ?? 0);
  const up = rate(sample?.txRate ?? 0);
  const source = useCallback((): uPlot.AlignedData => {
    const ring = getRing(id);
    return [ring.t, ring.rx, ring.tx.map((v) => -v)];
  }, [id]);

  return (
    // The one panel on the wall is set against the page: white on black, and the reverse in the light theme.
    <div className="rounded-2xl bg-flip p-7 text-flip-ink">
      <dl className="flex gap-12">
        <div>
          <dt className="text-[15px] leading-5 text-flip-mid">
            <Legend color={CI.accent}>{t.down}</Legend>
          </dt>
          <dd className="mt-3 text-[36px] leading-none font-light">
            <Reading value={down.value} unit={down.unit} unitClassName="text-flip-mid" />
          </dd>
        </div>
        <div>
          <dt className="text-[15px] leading-5 text-flip-mid">
            <Legend color={CI.up}>{t.up}</Legend>
          </dt>
          <dd className="mt-3 text-[36px] leading-none font-light">
            <Reading value={up.value} unit={up.unit} unitClassName="text-flip-mid" />
          </dd>
        </div>
      </dl>
      <Plot build={PANEL_CHART} live={source} className="mt-8 h-[200px] w-full" />
    </div>
  );
}
