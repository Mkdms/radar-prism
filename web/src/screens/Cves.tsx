import { ArrowLeft, ChevronDown, ChevronLeft, ChevronRight, ChevronsLeft, ChevronsRight, Database, RefreshCw, Rows3, Search, SlidersHorizontal } from 'lucide-react';
import { type FormEvent, type ReactNode, useCallback, useEffect, useRef, useState } from 'react';
import { ApiError, api } from '../lib/api.ts';
import { ago, cx } from '../lib/format.ts';
import { type Locale, useLocale, useT } from '../lib/i18n.ts';
import { Dialog } from '../ui/Dialog.tsx';
import { Menu } from '../ui/Menu.tsx';
import { Button, FormError, Link, Tab } from '../ui/controls.tsx';

/*
 * The CVE pages: vulnerabilities as they are published, gathered by the panel
 * from public sources. They are off until the admin turns them on here,
 * because reading the sources means the panel connecting to them.
 *
 * The list says of every entry which sources named it. An entry opens onto a
 * page of its own, with what the NVD has beyond a title and a score: who is
 * affected, every score with its vector, the kind of weakness, references.
 *
 * CVEs that came out together for one product arrive from the panel as one
 * row. It is shown folded, under the product's name and its worst score, and
 * opens in place to the entries themselves.
 *
 * A score is set the way a server's readings are, a light figure over a
 * hairline meter, and red is kept for what calls for attention: a critical
 * score, and the line that says a vulnerability is known to be exploited.
 */

type Source = 'radar' | 'nvd' | 'kev';
type Severity = 'critical' | 'high' | 'medium' | 'low' | '';
type Kind = 'exploited' | 'critical' | 'high' | 'medium' | 'low' | 'unscored';

const SOURCES: Source[] = ['radar', 'nvd', 'kev'];
const KINDS: Kind[] = ['exploited', 'critical', 'high', 'medium', 'low', 'unscored'];
const SOURCE_NAME: Record<Source, string> = { radar: 'Cloudflare Radar', nvd: 'NVD', kev: 'CISA KEV' };
const SIZES = ['10', '20', '50'] as const;
const SIZE_KEY = 'radar-prism.cves-per-page';
const ICON = { size: 16, strokeWidth: 1.5 } as const;
const TAG: Record<Locale, string> = { zh: 'zh-CN', en: 'en', ko: 'ko', ja: 'ja' };

/** The CVE's own page at a source. */
function pageAt(source: Source, id: string): string {
  if (source === 'radar') return `https://radar.cloudflare.com/zero-wire/cves/${id}`;
  if (source === 'nvd') return `https://nvd.nist.gov/vuln/detail/${id}`;
  return `https://www.cisa.gov/known-exploited-vulnerabilities-catalog?search_api_fulltext=${id}`;
}

interface Cve {
  id: string;
  published: number;
  title: string;
  summary: string;
  severity: Severity;
  score: number | null;
  cvss: string;
  /** When CISA listed it as exploited, in seconds, or 0. */
  exploited: number;
  kev: { vendor: string; product: string; action: string; due: string; ransomware: boolean } | null;
  sources: Source[];
}

interface Subscription {
  on: boolean;
  sources: Source[];
  push: Kind[];
}

/** A row of the list: one CVE, or a batch under the name its CVEs share. */
interface Row {
  name: string;
  items: Cve[];
}

interface Listing {
  settings: Subscription;
  rows: Row[];
  /** How many CVEs match in all, the place of this page's first among them, which page this is, and how many there are. */
  total: number;
  first: number;
  page: number;
  pages: number;
  counts: Record<'all' | Kind, number>;
  standing: Record<Source, { ok: number; error: string }>;
  /** Whether a Telegram bot or a webhook is set up to send messages to. */
  canPush: boolean;
}

/** What the NVD has on one CVE beyond what the list keeps. */
interface Detail {
  status: string;
  assigner: string;
  published: number;
  modified: number;
  description: string;
  scores: { version: string; score: number; severity: Severity; vector: string; source: string; primary: boolean }[];
  weaknesses: string[];
  affected: { vendor: string; product: string; versions: string[]; more: number }[];
  references: { url: string; tags: string[] }[];
}

const day = (seconds: number): string => new Date(seconds * 1000).toISOString().slice(0, 10);

function storedSize(): (typeof SIZES)[number] {
  try {
    const saved = localStorage.getItem(SIZE_KEY);
    return SIZES.find((s) => s === saved) ?? '20';
  } catch {
    return '20';
  }
}

export function Cves() {
  const t = useT();
  const locale = useLocale();
  const [list, setList] = useState<Listing | null>(null);
  const [kind, setKind] = useState<'' | Kind>('');
  const [source, setSource] = useState<'' | Source>('');
  const [typed, setTyped] = useState('');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [size, setSize] = useState(storedSize);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [editing, setEditing] = useState(false);
  /** The batches that are open, by the id of their first CVE. */
  const [opened, setOpened] = useState<ReadonlySet<string>>(new Set());
  const top = useRef<HTMLDivElement>(null);
  // Answers can come back out of order while someone types. Only the latest question's answer is shown.
  const asked = useRef(0);

  const load = useCallback(async () => {
    const mine = ++asked.current;
    const query = new URLSearchParams({ kind, source, q: search, page: String(page), size });
    const got = await api<Listing>('GET', `/api/cves?${query}`);
    if (mine === asked.current) setList(got);
  }, [kind, source, search, page, size]);

  useEffect(() => {
    load().catch(() => {});
  }, [load]);

  // What is typed is searched for once the typing pauses.
  useEffect(() => {
    const timer = setTimeout(() => {
      setSearch(typed.trim());
      setPage(1);
    }, 300);
    return () => clearTimeout(timer);
  }, [typed]);

  // Just turned on: the first reading takes a few seconds, so look again until a source has answered.
  const on = list?.settings.on ?? false;
  const waiting = on && list !== null && list.counts.all === 0 && list.settings.sources.every((s) => list.standing[s].ok === 0 && !list.standing[s].error);
  useEffect(() => {
    if (!waiting) return;
    const timer = setTimeout(() => load().catch(() => {}), 2000);
    return () => clearTimeout(timer);
  }, [waiting, list, load]);

  /** A new filter starts from its first page. */
  const filter = <T,>(set: (value: T) => void) => (value: T) => {
    set(value);
    setPage(1);
  };
  /** Turning the page puts the top of the list back in view. */
  function turn(to: number): void {
    setPage(to);
    top.current?.scrollIntoView({ block: 'start' });
  }

  async function save(next: Partial<Subscription>): Promise<void> {
    await api('PUT', '/api/settings', { cve: next, lang: locale });
    await load();
  }

  async function refresh(): Promise<void> {
    setBusy(true);
    setError('');
    try {
      await api('POST', '/api/cves/refresh');
      await load();
    } catch (e) {
      setError(e instanceof ApiError && e.status === 429 ? t.cveJustRead : t.genericError);
    } finally {
      setBusy(false);
    }
  }

  if (!list) return null;
  const { settings, counts, standing } = list;
  const now = Date.now() / 1000;
  const lastRead = Math.max(0, ...settings.sources.map((s) => standing[s].ok));
  const failing = settings.sources.filter((s) => standing[s].error);
  const shown = list.rows.reduce((n, row) => n + row.items.length, 0);
  const toggle = (key: string) =>
    setOpened((was) => {
      const next = new Set(was);
      if (!next.delete(key)) next.add(key);
      return next;
    });

  return (
    <div className="mx-auto max-w-[1520px] px-6 pt-24 pb-24 sm:px-8">
      <header className="rise flex flex-wrap items-end justify-between gap-x-8 gap-y-6">
        <div>
          <h1 className="text-[40px] leading-[1.15] font-medium tracking-[-0.02em]">{t.cveTitle}</h1>
          <p className="mt-3 max-w-[640px] text-[16px] leading-6 text-mid">{on ? t.cveLead(counts.all) : t.cveLeadOff}</p>
        </div>
        {on && (
          <div className="-mx-3 flex flex-wrap gap-1" role="tablist" aria-label={t.cveTitle}>
            <Tab selected={kind === ''} onClick={() => filter(setKind)('')}>
              {t.cveAll}
              <span className="ml-2 text-low tabular-nums">{counts.all}</span>
            </Tab>
            {KINDS.map((k) => (
              <Tab key={k} selected={kind === k} onClick={() => filter(setKind)(k)}>
                {t.cveKinds[k]}
                <span className={cx('ml-2 tabular-nums', k === 'exploited' && counts[k] > 0 ? 'text-alert' : 'text-low')}>{counts[k]}</span>
              </Tab>
            ))}
          </div>
        )}
      </header>

      {!on ? (
        <section className="mt-12 grid gap-x-16 gap-y-6 border-t border-hair pt-10 lg:grid-cols-[minmax(0,360px)_minmax(0,560px)]">
          <div>
            <h2 className="text-[20px] leading-7 font-medium">{t.cveSetUp}</h2>
            <p className="mt-2 text-[15px] leading-6 text-mid">{t.cveSetUpLead}</p>
          </div>
          <SubscriptionForm settings={settings} canPush={list.canPush} save={save} />
        </section>
      ) : (
        <>
          {/* Scrolled to when the page is turned. The page keeps room for the header above whatever is scrolled to. */}
          <div ref={top} className="mt-8 flex scroll-mt-4 flex-wrap items-center gap-x-2 gap-y-3">
            <label className="flex h-9 min-w-0 flex-1 items-center gap-2 rounded-[10px] border border-hair bg-raised px-3 transition-[border-color] duration-150 ease-stack focus-within:border-accent hover:border-hair-2 focus-within:hover:border-accent sm:w-[360px] sm:flex-none">
              <Search {...ICON} className="shrink-0 text-low" aria-hidden="true" />
              <input
                type="search"
                value={typed}
                onChange={(e) => setTyped(e.target.value)}
                maxLength={64}
                placeholder={t.cveSearch}
                aria-label={t.cveSearch}
                className="h-full min-w-0 flex-1 bg-transparent text-[14px] text-hi placeholder:text-low focus:outline-none [&::-webkit-search-cancel-button]:hidden"
              />
            </label>
            <Menu
              label={t.cveSource}
              icon={<Database size={18} strokeWidth={1.5} />}
              value={source}
              choices={[{ value: '', label: t.cveAllSources }, ...settings.sources.map((s) => ({ value: s, label: SOURCE_NAME[s] }))]}
              onChange={filter(setSource)}
            />
            <div className="ml-auto flex flex-wrap items-center gap-x-1 gap-y-2">
              <p className={cx('mr-2 text-[13px] leading-5', error || failing.length ? 'text-alert' : 'text-low')} role={error ? 'alert' : undefined}>
                {error || (failing.length ? failing.map((s) => t.cveFailed(SOURCE_NAME[s], standing[s].error)).join(' · ') : lastRead ? t.cveRead(ago(now - lastRead)) : t.cveReading)}
              </p>
              <Button variant="ghost" size="sm" disabled={busy} onClick={refresh}>
                <RefreshCw {...ICON} />
                {t.cveReadNow}
              </Button>
              <Button variant="ghost" size="sm" className="-mr-3.5" onClick={() => setEditing(true)}>
                <SlidersHorizontal {...ICON} />
                {t.cveSettings}
              </Button>
            </div>
          </div>

          {list.rows.length === 0 ? (
            <p className="mt-6 border-t border-hair py-16 text-[15px] leading-6 text-mid">{waiting ? t.cveReading : t.cveNone}</p>
          ) : (
            <ol className="mt-6 border-t border-hair">
              {list.rows.map((row) => {
                const key = row.items[0]!.id;
                return row.name ? <Batch key={key} row={row} now={now} open={opened.has(key)} onToggle={() => toggle(key)} /> : <Entry key={key} cve={row.items[0]!} now={now} />;
              })}
            </ol>
          )}

          {list.total > 0 && (
            <nav className="mt-6 flex flex-wrap items-center justify-between gap-x-6 gap-y-3" aria-label={t.cvePages}>
              <p className="text-[13px] leading-5 text-low tabular-nums">{t.cveShown(list.first, list.first + shown - 1, list.total)}</p>
              <div className="-mr-2 flex items-center gap-1">
                <Menu
                  label={t.cvePerPage}
                  icon={<Rows3 size={18} strokeWidth={1.5} />}
                  value={size}
                  choices={SIZES.map((s) => ({ value: s, label: t.cvePerPageOf(Number(s)) }))}
                  onChange={(s) => {
                    try {
                      localStorage.setItem(SIZE_KEY, s);
                    } catch {
                      // storage is blocked: the choice lasts until the page is closed
                    }
                    setSize(s);
                    setPage(1);
                  }}
                />
                <Turn label={t.cveFirst} disabled={list.page <= 1} onClick={() => turn(1)}>
                  <ChevronsLeft size={18} strokeWidth={1.5} />
                </Turn>
                <Turn label={t.cvePrevious} disabled={list.page <= 1} onClick={() => turn(list.page - 1)}>
                  <ChevronLeft size={18} strokeWidth={1.5} />
                </Turn>
                <span className="min-w-16 px-1 text-center text-[14px] tabular-nums">
                  {list.page} <span className="text-low">/ {list.pages}</span>
                </span>
                <Turn label={t.cveNext} disabled={list.page >= list.pages} onClick={() => turn(list.page + 1)}>
                  <ChevronRight size={18} strokeWidth={1.5} />
                </Turn>
                <Turn label={t.cveLast} disabled={list.page >= list.pages} onClick={() => turn(list.pages)}>
                  <ChevronsRight size={18} strokeWidth={1.5} />
                </Turn>
              </div>
            </nav>
          )}

          <Credits />

          <Dialog open={editing} onClose={() => setEditing(false)} title={t.cveSettings}>
            <SubscriptionForm settings={settings} canPush={list.canPush} save={save} onDone={() => setEditing(false)} />
          </Dialog>
        </>
      )}
    </div>
  );
}

/** A square button that turns the page. */
function Turn({ label, disabled, onClick, children }: { label: string; disabled: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      disabled={disabled}
      onClick={onClick}
      className="inline-flex size-9 items-center justify-center rounded-[10px] text-mid transition-colors duration-150 ease-stack hover:bg-raised hover:text-hi disabled:pointer-events-none disabled:opacity-40"
    >
      {children}
    </button>
  );
}

/** A link that leaves the panel. */
function Out({ href, children }: { href: string; children: string }) {
  return (
    <a href={href} target="_blank" rel="noreferrer" className="text-mid underline-offset-4 transition-colors duration-150 ease-stack hover:text-hi hover:underline">
      {children}
    </a>
  );
}

/** Whose data this is, and on what terms. Shown wherever the data is. */
function Credits() {
  const t = useT();
  return (
    <footer className="mt-16 max-w-[880px] space-y-1 text-[13px] leading-5 text-low">
      <p>
        {t.cveCredit} <Out href="https://radar.cloudflare.com/zero-wire/cves">Cloudflare Radar</Out> (<Out href="https://creativecommons.org/licenses/by-nc/4.0/">CC BY-NC 4.0</Out>) ·{' '}
        <Out href="https://nvd.nist.gov/">NVD</Out> · <Out href="https://www.cisa.gov/known-exploited-vulnerabilities-catalog">CISA KEV</Out>
      </p>
      <p>{t.cveCreditNvd}</p>
      <p>{t.cveCreditMitre}</p>
    </footer>
  );
}

/** The line under an entry that names its sources, each a link to the CVE's page there. */
function From({ cve }: { cve: Cve }) {
  const t = useT();
  return (
    <p className="flex flex-wrap gap-x-2 text-[13px] leading-5 text-low">
      <span>{t.cveSource}</span>
      {cve.sources.map((s, i) => (
        <span key={s}>
          {i > 0 && <span className="mr-2">·</span>}
          <Out href={pageAt(s, cve.id)}>{SOURCE_NAME[s]}</Out>
        </span>
      ))}
    </p>
  );
}

function Entry({ cve, now }: { cve: Cve; now: number }) {
  const t = useT();
  return (
    <li className="grid gap-x-12 gap-y-4 border-b border-hair py-6 sm:grid-cols-[minmax(0,1fr)_128px]">
      <div className="min-w-0">
        <p className="flex flex-wrap items-baseline gap-x-3 gap-y-1 text-[13px] leading-5">
          <span className="text-mid tabular-nums">{cve.id}</span>
          <span className="text-low">{ago(now - cve.published)}</span>
          {cve.exploited > 0 && <span className="text-alert">{t.cveExploited(day(cve.exploited))}</span>}
        </p>
        <h2 className="mt-1.5 text-[17px] leading-6 font-medium wrap-anywhere">
          <Link to={`/cves/${cve.id}`} className="underline-offset-4 hover:underline">
            {cve.title || cve.id}
          </Link>
        </h2>
        {cve.summary && <p className="mt-1 line-clamp-2 max-w-[880px] text-[15px] leading-6 text-mid">{cve.summary}</p>}
        {cve.kev && (cve.kev.action || cve.kev.due) && (
          // What CISA asks is mostly the same sentence every time: one line of it here, all of it on the CVE's page.
          <p className="mt-2 flex max-w-[880px] gap-x-2 text-[13px] leading-5 text-mid" title={cve.kev.action}>
            {cve.kev.due && <span className="shrink-0">{t.cveDue(cve.kev.due)}</span>}
            {cve.kev.ransomware && <span className="shrink-0 text-alert">{t.cveRansomware}</span>}
            {cve.kev.action && (
              <span className="min-w-0 truncate text-low">
                {t.cveAction} {cve.kev.action}
              </span>
            )}
          </p>
        )}
        <div className="mt-2">
          <From cve={cve} />
        </div>
      </div>
      <Score cvss={cve.cvss} score={cve.score} severity={cve.severity} />
    </li>
  );
}

const SEVERITIES: Exclude<Severity, ''>[] = ['critical', 'high', 'medium', 'low'];

/** A title without the name its batch already carries: "Overflow in XML parsing in EYE-SV600" under EYE-SV600 is "Overflow in XML parsing". */
function apart(title: string, name: string): string {
  const at = title.toLowerCase().indexOf(name.toLowerCase());
  if (at < 0) return title;
  // The words that led up to the name go with it: "Overflow in the" before "EYE-SV600" is "Overflow".
  const before = ` ${title.slice(0, at)}`.replace(/(?:[\s,(]+(?:in|for|of|on|within|the|a|an))*[\s,(]*$/i, '').trim();
  let after = title.slice(at + name.length).replace(/^[\s:,)\-–—|｜]+/, '');
  // A sentence that goes on from the name ("... allows an attacker to") reads badly without it.
  if (!before && /^(?:contains?|allows?|is|are|has|have|does|fails?|lets?|and|versions?|before|through|from|prior|up)\b/i.test(after)) return title;
  // What is left after the name may be no more than its version.
  if (!/[A-Za-z]{3}/.test(after)) after = '';
  const rest = before && after ? `${before} · ${after}` : before || after;
  return rest.length >= 4 ? rest : title;
}

/**
 * CVEs that came out together for one product, folded into a row: the name they
 * share, what they are about, how many of each severity, and the worst score
 * among them. It opens in place to the entries.
 */
function Batch({ row, now, open, onToggle }: { row: Row; now: number; open: boolean; onToggle: () => void }) {
  const t = useT();
  const { items, name } = row;
  const worst = items.reduce((a, b) => ((b.score ?? -1) > (a.score ?? -1) ? b : a));
  const exploited = items.filter((c) => c.exploited > 0).length;
  const unscored = items.filter((c) => c.severity === '').length;
  const counts = [...SEVERITIES.map((s) => [t.cveKinds[s], items.filter((c) => c.severity === s).length] as const), [t.cveKinds.unscored, unscored] as const].filter(([, n]) => n > 0);
  const list = `batch-${items[0]!.id}`;
  return (
    <li className="border-b border-hair">
      <div className="grid gap-x-12 gap-y-4 py-6 sm:grid-cols-[minmax(0,1fr)_128px]">
        <div className="min-w-0">
          <p className="flex flex-wrap items-baseline gap-x-3 gap-y-1 text-[13px] leading-5">
            <span className="text-mid tabular-nums">{t.cveBatchCount(items.length)}</span>
            <span className="text-low">{ago(now - items[0]!.published)}</span>
            {exploited > 0 && <span className="text-alert">{t.cveBatchExploited(exploited)}</span>}
          </p>
          <h2 className="mt-1.5 text-[17px] leading-6 font-medium wrap-anywhere">
            <button type="button" aria-expanded={open} aria-controls={list} onClick={onToggle} className="inline-flex items-start gap-2 text-left underline-offset-4 hover:underline">
              {name}
              <ChevronDown size={18} strokeWidth={1.5} aria-hidden="true" className={cx('mt-[3px] shrink-0 text-low transition-transform duration-150 ease-stack', open && 'rotate-180')} />
            </button>
          </h2>
          {/* What the batch is about, in the titles' own words, for as long as two lines last. */}
          {!open && <p className="mt-1 line-clamp-2 max-w-[880px] text-[15px] leading-6 text-mid">{items.map((c) => (c.title ? apart(c.title, name) : c.id)).join(' · ')}</p>}
          <p className="mt-2 flex flex-wrap gap-x-2 text-[13px] leading-5 text-low tabular-nums">
            {counts.map(([word, n], i) => (
              <span key={word}>
                {i > 0 && <span className="mr-2">·</span>}
                {word} {n}
              </span>
            ))}
          </p>
        </div>
        <Score cvss={worst.cvss} score={worst.score} severity={worst.severity} label={t.cveWorst} />
      </div>
      {open && (
        <ol id={list} className="mb-6 border-l border-hair-2 pl-6 [&>li:last-child]:border-b-0 [&>li:last-child]:pb-0">
          {items.map((c) => (
            <Entry key={c.id} cve={c} now={now} />
          ))}
        </ol>
      )}
    </li>
  );
}

/** A CVSS score as a reading: the figure, the severity in a word, and a hairline meter out of ten. */
function Score({ cvss, score, severity, label }: { cvss: string; score: number | null; severity: Severity; label?: string }) {
  const t = useT();
  // Being exploited is said in the entry's first line. Here red means the score itself.
  const alert = severity === 'critical';
  return (
    <dl className="w-full max-w-[128px]">
      <dt className="text-[13px] leading-5 text-low">
        {label && `${label} · `}
        {cvss ? `CVSS ${cvss}` : 'CVSS'}
      </dt>
      <dd className={cx('mt-1 flex items-baseline gap-2 text-[22px] leading-7 font-light tabular-nums', alert && 'text-alert')}>
        {score === null ? <span className="text-low">—</span> : score.toFixed(1)}
        <span className={cx('text-[13px] font-normal', !alert && 'text-mid')}>{t.cveKinds[severity || 'unscored']}</span>
      </dd>
      <span className="mt-2 block h-0.5 overflow-hidden bg-hair">
        {score !== null && <span className={cx('block h-full origin-left', alert ? 'bg-alert' : 'bg-mid')} style={{ transform: `scaleX(${score / 10})` }} />}
      </span>
    </dl>
  );
}

/** One CVE in full. */
export function CveScreen({ id }: { id: string }) {
  const t = useT();
  const locale = useLocale();
  const [got, setGot] = useState<{ cve: Cve | null; detail: Detail | null; missing: string } | 'none' | null>(null);

  useEffect(() => {
    setGot(null);
    api<{ cve: Cve | null; detail: Detail | null; missing: string }>('GET', `/api/cves/${id}`).then(setGot, () => setGot('none'));
  }, [id]);

  const back = (
    <Link to="/cves" className="inline-flex h-9 items-center gap-2 text-[14px] text-mid transition-colors duration-150 ease-stack hover:text-hi">
      <ArrowLeft {...ICON} />
      {t.cveBack}
    </Link>
  );
  if (got === null) return <div className="mx-auto max-w-[1520px] px-6 pt-24 pb-24 sm:px-8">{back}</div>;
  if (got === 'none') {
    return (
      <div className="mx-auto max-w-[1520px] px-6 pt-24 pb-24 sm:px-8">
        {back}
        <h1 className="mt-6 text-[40px] leading-[1.15] font-medium tracking-[-0.02em]">{id}</h1>
        <p className="mt-3 text-[16px] leading-6 text-mid">{t.cveNoSuch}</p>
      </div>
    );
  }

  const { cve, detail, missing } = got;
  const when = (seconds: number): string => new Intl.DateTimeFormat(TAG[locale], { dateStyle: 'medium', timeStyle: 'short' }).format(seconds * 1000);
  const best = detail?.scores[0];
  const sources: Source[] = cve?.sources ?? ['nvd'];
  const facts: [string, string][] = detail
    ? [
        [t.cveAssigner, detail.assigner],
        [t.cvePublished, detail.published ? when(detail.published) : ''],
        [t.cveModified, detail.modified ? when(detail.modified) : ''],
        [t.cveStatus, detail.status],
      ]
    : cve
      ? [[t.cvePublished, when(cve.published)]]
      : [];

  return (
    <div className="mx-auto max-w-[1520px] px-6 pt-24 pb-24 sm:px-8">
      {back}

      <header className="rise mt-6 grid gap-x-12 gap-y-6 sm:grid-cols-[minmax(0,1fr)_128px]">
        <div className="min-w-0">
          <h1 className="max-w-[960px] text-[32px] leading-[1.2] font-medium tracking-[-0.02em] wrap-anywhere sm:text-[40px] sm:leading-[1.15]">{cve?.title || id}</h1>
          <p className="mt-3 flex flex-wrap items-baseline gap-x-3 gap-y-1 text-[15px] leading-5">
            <span className="text-mid tabular-nums">{id}</span>
            {cve && cve.exploited > 0 && <span className="text-alert">{t.cveExploited(day(cve.exploited))}</span>}
          </p>
        </div>
        <Score cvss={cve?.cvss || best?.version || ''} score={cve?.score ?? best?.score ?? null} severity={cve?.severity || best?.severity || ''} />
      </header>

      {facts.length > 0 && (
        <dl className="mt-10 grid grid-cols-2 gap-x-8 gap-y-6 border-t border-hair pt-6 lg:grid-cols-4">
          {facts.map(([label, value]) => (
            <div key={label} className="min-w-0">
              <dt className="text-[13px] leading-5 text-low">{label}</dt>
              <dd className="mt-1 text-[15px] leading-6 wrap-anywhere">{value || '—'}</dd>
            </div>
          ))}
        </dl>
      )}

      <div className="mt-4 max-w-[960px]">
        <Part title={t.cveDescription}>
          <p className="text-[15px] leading-6 text-mid">{detail?.description || cve?.summary || '—'}</p>
        </Part>

        {cve?.kev && (
          <Part title={t.cveKinds.exploited ?? ''}>
            <dl className="space-y-3 text-[15px] leading-6">
              <Line label={t.cveListed}>{`CISA · ${day(cve.exploited)}${cve.kev.ransomware ? ` · ${t.cveRansomware}` : ''}`}</Line>
              {(cve.kev.vendor || cve.kev.product) && <Line label={t.cveProduct}>{[cve.kev.vendor, cve.kev.product].filter(Boolean).join(' ')}</Line>}
              {cve.kev.action && <Line label={t.cveAction.replace(/[:：]\s*$/, '')}>{cve.kev.action}</Line>}
              {cve.kev.due && <Line label={t.cveDueLabel}>{cve.kev.due}</Line>}
            </dl>
          </Part>
        )}

        {detail && detail.affected.length > 0 && (
          <Part title={t.cveAffected}>
            <table className="w-full text-left text-[15px] leading-6">
              <thead>
                <tr className="text-[13px] leading-5 text-low">
                  <th className="pb-2 font-normal">{t.cveVendor}</th>
                  <th className="pb-2 font-normal">{t.cveProduct}</th>
                  <th className="pb-2 font-normal">{t.cveVersions}</th>
                </tr>
              </thead>
              <tbody>
                {detail.affected.map((a) => (
                  <tr key={`${a.vendor}/${a.product}`} className="border-t border-hair align-top">
                    <td className="py-3 pr-6 text-mid wrap-anywhere">{a.vendor || '—'}</td>
                    <td className="py-3 pr-6 wrap-anywhere">{a.product}</td>
                    <td className="py-3 text-mid tabular-nums wrap-anywhere">
                      {a.versions.length ? a.versions.join(t.cveJoin) : '—'}
                      {a.more > 0 && <span className="text-low"> {t.cveMoreVersions(a.more)}</span>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Part>
        )}

        {detail && detail.scores.length > 0 && (
          <Part title={t.cveScores}>
            <ul className="divide-y divide-hair border-t border-hair">
              {detail.scores.map((s) => (
                <li key={`${s.version}/${s.source}/${s.vector}`} className="grid gap-x-12 gap-y-3 py-4 sm:grid-cols-[128px_minmax(0,1fr)]">
                  <Score cvss={s.version} score={s.score} severity={s.severity} />
                  <div className="min-w-0 self-center">
                    <p className="text-[13px] leading-5 text-low">{[s.primary ? t.cvePrimary : t.cveSecondary, s.source && t.cveScoredBy(s.source)].filter(Boolean).join(' · ')}</p>
                    <p className="mt-1 text-[13px] leading-5 text-mid tabular-nums wrap-anywhere">{s.vector}</p>
                  </div>
                </li>
              ))}
            </ul>
          </Part>
        )}

        {detail && detail.weaknesses.length > 0 && (
          <Part title={t.cveWeaknesses}>
            <p className="flex flex-wrap gap-x-4 gap-y-1 text-[15px] leading-6 tabular-nums">
              {detail.weaknesses.map((w) => (
                <Out key={w} href={`https://cwe.mitre.org/data/definitions/${w.slice(4)}.html`}>
                  {w}
                </Out>
              ))}
            </p>
          </Part>
        )}

        {detail && detail.references.length > 0 && (
          <Part title={t.cveReferences}>
            <ul className="space-y-2 text-[15px] leading-6">
              {detail.references.map((r) => (
                <li key={r.url} className="wrap-anywhere">
                  <Out href={r.url}>{r.url}</Out>
                  {r.tags.length > 0 && <span className="ml-2 text-[13px] text-low">{r.tags.join(' · ')}</span>}
                </li>
              ))}
            </ul>
          </Part>
        )}

        {missing && <p className="mt-10 border-t border-hair pt-6 text-[13px] leading-5 text-low">{missing === 'off' ? t.cveDetailOff : missing === 'unknown' ? t.cveDetailUnknown : t.cveFailed('NVD', missing)}</p>}

        <div className="mt-10 border-t border-hair pt-6">
          <From cve={{ ...(cve ?? { id, sources }), id, sources } as Cve} />
        </div>
      </div>
      <Credits />
    </div>
  );
}

function Part({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="mt-10 border-t border-hair pt-6">
      <h2 className="mb-3 text-[20px] leading-7 font-medium">{title}</h2>
      {children}
    </section>
  );
}

function Line({ label, children }: { label: string; children: string }) {
  return (
    <div className="grid gap-x-8 gap-y-1 sm:grid-cols-[128px_minmax(0,1fr)]">
      <dt className="text-[13px] leading-6 text-low">{label}</dt>
      <dd className="text-mid">{children}</dd>
    </div>
  );
}

/** Which sources to read and what to send messages about. Turning the page on, changing it and turning it off. */
function SubscriptionForm({ settings, canPush, save, onDone }: { settings: Subscription; canPush: boolean; save: (next: Partial<Subscription>) => Promise<void>; onDone?: () => void }) {
  const t = useT();
  const [sources, setSources] = useState(settings.sources);
  const [push, setPush] = useState(settings.push);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function run(next: Partial<Subscription>): Promise<void> {
    setBusy(true);
    setError('');
    try {
      await save(next);
      onDone?.();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : t.genericError);
    } finally {
      setBusy(false);
    }
  }
  const toggle = <T extends string>(list: T[], value: T, all: T[]): T[] => all.filter((v) => (v === value ? !list.includes(v) : list.includes(v)));
  const box = 'mt-1 size-4 shrink-0 accent-[var(--color-accent)]';

  return (
    <form
      onSubmit={(e: FormEvent) => {
        e.preventDefault();
        void run({ on: true, sources, push });
      }}
    >
      <fieldset>
        <legend className="text-[13px] leading-5 text-mid">{t.cveSources}</legend>
        <div className="mt-3 space-y-4">
          {SOURCES.map((s) => (
            <label key={s} className="flex w-fit cursor-pointer items-start gap-3">
              <input type="checkbox" className={box} checked={sources.includes(s)} onChange={() => setSources(toggle(sources, s, SOURCES))} />
              <span>
                <span className="block text-[15px] leading-6">{SOURCE_NAME[s]}</span>
                <span className="block text-[13px] leading-5 text-low">{t.cveSourceNote[s]}</span>
              </span>
            </label>
          ))}
        </div>
      </fieldset>

      <fieldset className="mt-8">
        <legend className="text-[13px] leading-5 text-mid">{t.cvePush}</legend>
        <div className="mt-3 grid grid-cols-2 gap-x-6 gap-y-3 sm:grid-cols-3">
          {KINDS.map((k) => (
            <label key={k} className="flex w-fit cursor-pointer items-start gap-3 text-[15px] leading-6">
              <input type="checkbox" className={box} checked={push.includes(k)} onChange={() => setPush(toggle(push, k, KINDS))} />
              {t.cveKinds[k]}
            </label>
          ))}
        </div>
        <p className="mt-3 text-[13px] leading-5 text-low">{canPush ? t.cvePushNote : t.cvePushNoChannel}</p>
      </fieldset>

      <div className="mt-2">
        <FormError>{error}</FormError>
      </div>
      <div className="mt-3 flex flex-wrap gap-2">
        <Button type="submit" disabled={busy || sources.length === 0}>
          {settings.on ? t.save : t.cveTurnOn}
        </Button>
        {settings.on && (
          <Button variant="ghost" disabled={busy} onClick={() => run({ on: false })}>
            {t.cveTurnOff}
          </Button>
        )}
      </div>
    </form>
  );
}
