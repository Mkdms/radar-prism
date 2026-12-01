import { Download, ExternalLink } from 'lucide-react';
import { type FormEvent, type ReactNode, useEffect, useMemo, useState } from 'react';
import { ApiError, api } from '../lib/api.ts';
import { ago, bytesText, cx } from '../lib/format.ts';
import { selfHosted } from '../lib/host.ts';
import { useLocale, useT } from '../lib/i18n.ts';
import { getServers, hubNow, useLive } from '../lib/live.ts';
import { serverTitle } from '../lib/places.ts';
import type { Part, Shown } from '../lib/viewer.ts';
import { CopyButton } from '../ui/CopyButton.tsx';
import { Combo } from '../ui/Combo.tsx';
import { Pager } from '../ui/Pager.tsx';
import { Button, Field, Link, Tab } from '../ui/controls.tsx';
import { QrCode } from './Auth.tsx';
import { Due, RenewDialog, renewTerm, useTick } from './shared.tsx';

const ICON = { size: 18, strokeWidth: 1.5 } as const;

interface Rules {
  offlineAfter: number;
  recovered: boolean;
  cpu: number;
  mem: number;
  disk: number;
  sustain: number;
  traffic: number;
  expiry: number;
  quota: number;
}

/** The panel's own count of what it costs on Cloudflare today. Times are in seconds. */
interface Quota {
  used: number;
  perDay: number | null;
  limit: number;
  percent: number;
  since: number;
  resets: number;
}

interface SettingsData {
  publicPage: Shown;
  tz: string;
  lang: string;
  telegram: { chat: string; hasToken: boolean } | null;
  webhook: string | null;
  interval: number;
  rules: Rules;
}

type TabKey = 'account' | 'alerts' | 'renewals' | 'site' | 'log' | 'backup';
const TAB_KEYS: TabKey[] = ['account', 'alerts', 'renewals', 'site', 'log', 'backup'];

const message = (e: unknown, fallback: string): string => (e instanceof ApiError ? e.message : fallback);

/** The admin area: the account, where alerts go, renewals, the public page, what has been done, and backups. */
export function Settings() {
  const t = useT();
  // A link from elsewhere can name the tab to open, as the overview's line about servers falling due does.
  const [tab, setTab] = useState<TabKey>(() => TAB_KEYS.find((k) => k === new URLSearchParams(location.search).get('tab')) ?? 'account');
  const tabs: [TabKey, string][] = [
    ['account', t.tabAccount],
    ['alerts', t.tabAlerts],
    ['renewals', t.tabRenewals],
    ['site', t.tabSite],
    ['log', t.tabLog],
    ['backup', t.tabBackup],
  ];
  return (
    <div className="mx-auto max-w-[1520px] px-6 pt-24 pb-24 sm:px-8">
      <header className="rise flex flex-wrap items-end justify-between gap-x-8 gap-y-6">
        <h1 className="text-[40px] leading-[1.15] font-medium tracking-[-0.02em]">{t.navSettings}</h1>
        <div className="-mx-3 flex flex-wrap gap-1" role="tablist" aria-label={t.navSettings}>
          {tabs.map(([key, label]) => (
            <Tab key={key} selected={tab === key} onClick={() => setTab(key)}>
              {label}
            </Tab>
          ))}
        </div>
      </header>
      <div className="mt-12">
        {tab === 'account' && <Account />}
        {tab === 'alerts' && <Alerts />}
        {tab === 'renewals' && <Renewals />}
        {tab === 'site' && <Site />}
        {tab === 'log' && <AuditLog />}
        {tab === 'backup' && <Backup />}
      </div>
    </div>
  );
}

/**
 * One part of a settings tab: what it is on the left, its controls on the
 * right. Parts are separated by a hairline.
 */
/** `wide` lets what is in the block run the width of the page: for a form with enough choices to set side by side. */
function Block({ title, lead, wide = false, children }: { title: string; lead?: string; wide?: boolean; children: ReactNode }) {
  return (
    <section
      className={cx(
        'grid gap-x-16 gap-y-6 border-t border-hair py-10 first:border-t-0 first:pt-0',
        wide ? 'lg:grid-cols-[minmax(0,360px)_minmax(0,1fr)]' : 'lg:grid-cols-[minmax(0,360px)_minmax(0,560px)]',
      )}
    >
      <div>
        <h2 className="text-[20px] leading-7 font-medium">{title}</h2>
        {lead && <p className="mt-2 text-[15px] leading-6 text-mid">{lead}</p>}
      </div>
      <div>{children}</div>
    </section>
  );
}

/** A form's buttons, with what came of the last attempt beside them: an error in red, or a quiet confirmation. */
function Actions({ task, children }: { task: { error: string; done: string }; children: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2 pt-1">
      {children}
      {task.error ? (
        <p role="alert" className="text-[13px] leading-5 text-alert">
          {task.error}
        </p>
      ) : (
        task.done && (
          <p role="status" className="text-[13px] leading-5 text-mid">
            {task.done}
          </p>
        )
      )}
    </div>
  );
}

/** Runs one request at a time and keeps what came of it. */
function useTask() {
  const t = useT();
  const [state, setState] = useState({ busy: false, error: '', done: '' });
  async function run(task: () => Promise<string | void>) {
    setState({ busy: true, error: '', done: '' });
    try {
      const done = (await task()) ?? t.saved;
      setState({ busy: false, error: '', done });
    } catch (e) {
      setState({ busy: false, error: message(e, t.genericError), done: '' });
    }
  }
  return { ...state, run };
}

function useSettings(): [SettingsData | null, (patch: Record<string, unknown>) => Promise<void>] {
  const [data, setData] = useState<SettingsData | null>(null);
  useEffect(() => {
    api<SettingsData>('GET', '/api/settings').then(setData, () => {});
  }, []);
  return [data, async (patch) => setData(await api<SettingsData>('PUT', '/api/settings', patch))];
}

const digits = (v: string): string => v.replace(/\D/g, '');

// ------------------------------------------------------------------ account

function Account() {
  return (
    <>
      <PasswordForm />
      <MoveAuthenticator />
      <RecoveryCodes />
      <Sessions />
    </>
  );
}

function PasswordForm() {
  const t = useT();
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [next, setNext] = useState('');
  const task = useTask();
  return (
    <Block title={t.changePassword} lead={t.changePasswordLead}>
      <form
        className="space-y-5"
        onSubmit={(e: FormEvent) => {
          e.preventDefault();
          void task.run(async () => {
            await api('POST', '/api/account/password', { password, code, next });
            setPassword('');
            setCode('');
            setNext('');
          });
        }}
      >
        <input type="text" name="username" autoComplete="username" value="admin" readOnly hidden />
        <div className="grid gap-5 sm:grid-cols-2">
          <Field label={t.currentPassword} type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />
          <Field label={t.code} inputMode="numeric" autoComplete="one-time-code" maxLength={6} required value={code} onChange={(e) => setCode(digits(e.target.value))} />
        </div>
        <Field label={t.newPassword} type="password" autoComplete="new-password" minLength={12} required value={next} onChange={(e) => setNext(e.target.value)} hint={t.passwordHint} />
        <Actions task={task}>
          <Button type="submit" disabled={task.busy || !password || code.length !== 6 || [...next].length < 12}>
            {t.changePassword}
          </Button>
        </Actions>
      </form>
    </Block>
  );
}

function MoveAuthenticator() {
  const t = useT();
  const [password, setPassword] = useState('');
  const [enrol, setEnrol] = useState<{ secret: string; uri: string } | null>(null);
  const [code, setCode] = useState('');
  const task = useTask();
  return (
    <Block title={t.moveTotp} lead={t.moveTotpLead}>
      {enrol ? (
        <form
          className="space-y-5"
          onSubmit={(e: FormEvent) => {
            e.preventDefault();
            void task.run(async () => {
              await api('POST', '/api/account/totp/finish', { code });
              setEnrol(null);
              setCode('');
              setPassword('');
            });
          }}
        >
          <QrCode text={enrol.uri} />
          <div>
            <p className="text-[13px] leading-5 text-low">{t.manualKey}</p>
            <div className="flex items-center gap-4">
              <code className="font-sans text-[15px] tracking-[0.04em] break-all">{enrol.secret}</code>
              <CopyButton text={enrol.secret} />
            </div>
          </div>
          <Field label={t.code} inputMode="numeric" autoComplete="one-time-code" maxLength={6} autoFocus required value={code} onChange={(e) => setCode(digits(e.target.value))} />
          <Actions task={task}>
            <Button type="submit" disabled={task.busy || code.length !== 6}>
              {t.confirm}
            </Button>
          </Actions>
        </form>
      ) : (
        <form
          className="space-y-5"
          onSubmit={(e: FormEvent) => {
            e.preventDefault();
            void task.run(async () => {
              setEnrol(await api('POST', '/api/account/totp/begin', { password }));
              return '';
            });
          }}
        >
          <Field label={t.currentPassword} type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />
          <Actions task={task}>
            <Button type="submit" disabled={task.busy || !password}>
              {t.start}
            </Button>
          </Actions>
        </form>
      )}
    </Block>
  );
}

function RecoveryCodes() {
  const t = useT();
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [codes, setCodes] = useState<string[] | null>(null);
  const task = useTask();
  return (
    <Block title={t.newRecovery} lead={t.newRecoveryLead}>
      {codes ? (
        <>
          <ul className="grid grid-cols-2 gap-x-6 gap-y-2 rounded-xl border border-hair bg-panel p-5 text-[14px] leading-6 whitespace-nowrap tabular-nums">
            {codes.map((c) => (
              <li key={c}>{c}</li>
            ))}
          </ul>
          <div className="mt-3">
            <CopyButton text={codes.join('\n')} label={t.copyAll} />
          </div>
        </>
      ) : (
        <form
          className="space-y-5"
          onSubmit={(e: FormEvent) => {
            e.preventDefault();
            void task.run(async () => {
              setCodes((await api<{ recoveryCodes: string[] }>('POST', '/api/account/recovery', { password, code })).recoveryCodes);
              return '';
            });
          }}
        >
          <div className="grid gap-5 sm:grid-cols-2">
            <Field label={t.currentPassword} type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />
            <Field label={t.code} inputMode="numeric" autoComplete="one-time-code" maxLength={6} required value={code} onChange={(e) => setCode(digits(e.target.value))} />
          </div>
          <Actions task={task}>
            <Button type="submit" disabled={task.busy || !password || code.length !== 6}>
              {t.generate}
            </Button>
          </Actions>
        </form>
      )}
    </Block>
  );
}

interface Session {
  id: string;
  createdAt: number;
  agent: string;
  from: string;
  current: boolean;
}

/** A browser and system name out of a user-agent string, enough to tell devices apart. */
function deviceName(agent: string): string {
  const browser = /Edg\//.test(agent) ? 'Edge' : /Firefox\//.test(agent) ? 'Firefox' : /Chrome\//.test(agent) ? 'Chrome' : /Safari\//.test(agent) ? 'Safari' : '';
  const system = /Windows/.test(agent) ? 'Windows' : /Android/.test(agent) ? 'Android' : /iPhone|iPad/.test(agent) ? 'iOS' : /Mac OS X/.test(agent) ? 'macOS' : /Linux/.test(agent) ? 'Linux' : '';
  return [browser, system].filter(Boolean).join(' · ') || agent.slice(0, 40) || '—';
}

function Sessions() {
  const t = useT();
  const [sessions, setSessions] = useState<Session[]>([]);
  const task = useTask();
  const load = () => api<{ sessions: Session[] }>('GET', '/api/account/sessions').then((r) => setSessions(r.sessions), () => {});
  useEffect(() => void load(), []);
  return (
    <Block title={t.sessions}>
      <ul className="mb-5">
        {sessions.map((s) => (
          <li key={s.id} className="flex items-baseline justify-between gap-6 border-t border-hair py-3 text-[15px] first:border-t-0 first:pt-0">
            <span className="min-w-0 truncate">
              {deviceName(s.agent)}
              {s.current && <span className="ml-3 text-[13px] text-accent">{t.thisDevice}</span>}
            </span>
            <span className="shrink-0 text-[13px] text-low tabular-nums">
              {[s.from, t.sessionSince(ago(hubNow() / 1000 - s.createdAt))].filter(Boolean).join(' · ')}
            </span>
          </li>
        ))}
      </ul>
      <Actions task={task}>
        <Button
          disabled={task.busy || sessions.length < 2}
          onClick={() =>
            task.run(async () => {
              await api('DELETE', '/api/account/sessions');
              await load();
            })
          }
        >
          {t.revokeOthers}
        </Button>
      </Actions>
    </Block>
  );
}

// ------------------------------------------------------------------- alerts

function Alerts() {
  const locale = useLocale();
  const [settings, save] = useSettings();
  if (!settings) return null;
  return (
    <>
      <Channels key={JSON.stringify([settings.telegram, settings.webhook])} settings={settings} save={(patch) => save({ ...patch, lang: locale })} />
      <RuleForm key={JSON.stringify(settings.rules)} rules={settings.rules} save={(rules) => save({ rules, lang: locale })} />
      <QuotaBlock level={settings.rules.quota} interval={settings.interval} save={(interval) => save({ interval, lang: locale })} />
    </>
  );
}

function Channels({ settings, save }: { settings: SettingsData; save: (patch: Record<string, unknown>) => Promise<void> }) {
  const t = useT();
  const [chat, setChat] = useState(settings.telegram?.chat ?? '');
  const [token, setToken] = useState('');
  const [webhook, setWebhook] = useState(settings.webhook ?? '');
  const task = useTask();
  const any = settings.telegram !== null || settings.webhook !== null;
  return (
    <Block title={t.channels} lead={t.alertLang}>
      <form
        className="space-y-5"
        onSubmit={(e: FormEvent) => {
          e.preventDefault();
          void task.run(() =>
            save({
              telegram: chat.trim() ? { chat: chat.trim(), ...(token ? { token } : {}) } : null,
              webhook: webhook.trim() || null,
            }),
          );
        }}
      >
        <Field label="Telegram Chat ID" value={chat} onChange={(e) => setChat(e.target.value)} autoComplete="off" />
        <Field
          label={t.telegramToken}
          type="password"
          autoComplete="off"
          value={token}
          onChange={(e) => setToken(e.target.value.trim())}
          placeholder={settings.telegram?.hasToken ? t.telegramTokenKept : ''}
          hint={t.telegramHint}
        />
        <Field label="Webhook" type="url" value={webhook} onChange={(e) => setWebhook(e.target.value)} placeholder="https://" hint={t.webhookHint} />
        <Actions task={task}>
          <Button type="submit" disabled={task.busy}>
            {t.save}
          </Button>
          <Button
            variant="ghost"
            disabled={task.busy || !any}
            onClick={() =>
              task.run(async () => {
                const { results } = await api<{ results: { channel: string; ok: boolean; detail: string }[] }>('POST', '/api/notify/test');
                const failed = results.find((r) => !r.ok);
                if (failed) throw new ApiError(0, t.testFailed(failed.channel, failed.detail));
                return results.length ? t.testSent : t.noChannel;
              })
            }
          >
            {t.sendTest}
          </Button>
        </Actions>
      </form>
    </Block>
  );
}

function RuleForm({ rules, save }: { rules: Rules; save: (rules: Rules) => Promise<void> }) {
  const t = useT();
  const [draft, setDraft] = useState({ ...rules, offlineMinutes: Math.round(rules.offlineAfter / 60) });
  const task = useTask();
  const number = (key: Exclude<keyof typeof draft, 'recovered'>, label: string, max: number, min = 0) => (
    <Field
      label={label}
      type="number"
      min={min}
      max={max}
      required
      value={String(draft[key])}
      onChange={(e) => setDraft({ ...draft, [key]: Math.max(min, Math.min(max, Math.round(Number(e.target.value) || 0))) })}
    />
  );
  // The hub accepts 0 (off) or a value inside a range; say so here, in the interface language.
  const outside = ([
    ['cpu', t.ruleCpu, 50, 100],
    ['mem', t.ruleMem, 50, 100],
    ['disk', t.ruleDisk, 50, 100],
    ['traffic', t.ruleTraffic, 10, 99],
    ['quota', t.ruleQuota, 50, 99],
  ] as const).find(([key, , lo]) => draft[key] !== 0 && draft[key] < lo);
  return (
    <Block title={t.rules} lead={t.zeroOff}>
      <form
        className="space-y-5"
        onSubmit={(e: FormEvent) => {
          e.preventDefault();
          const { offlineMinutes, ...rest } = draft;
          void task.run(() => {
            if (outside) throw new ApiError(0, t.ruleRange(outside[1], outside[2], outside[3]));
            return save({ ...rest, offlineAfter: offlineMinutes * 60 });
          });
        }}
      >
        <div className="grid items-end gap-5 sm:grid-cols-2">
          {number('offlineMinutes', t.ruleOffline, 1440)}
          {number('expiry', t.ruleExpiry, 60)}
          {number('cpu', t.ruleCpu, 100)}
          {number('mem', t.ruleMem, 100)}
          {number('disk', t.ruleDisk, 100)}
          {number('sustain', t.ruleSustain, 60, 1)}
          {number('traffic', t.ruleTraffic, 99)}
          {!selfHosted() && number('quota', t.ruleQuota, 99)}
        </div>
        <label className="flex w-fit cursor-pointer items-center gap-3 text-[15px] text-mid">
          <input type="checkbox" className="size-4 accent-[var(--color-accent)]" checked={draft.recovered} onChange={(e) => setDraft({ ...draft, recovered: e.target.checked })} />
          {t.ruleRecovered}
        </label>
        <Actions task={task}>
          <Button type="submit" disabled={task.busy}>
            {t.save}
          </Button>
        </Actions>
      </form>
    </Block>
  );
}

/**
 * What the panel has cost on Cloudflare today, against the free plan's daily
 * allowance. Two figures: today so far, and a whole day at the recent pace,
 * which shows at once when one server too many was added.
 *
 * Under them, how often agents report, which is what decides both. A panel on
 * its own server has no allowance to show, and keeps only that setting.
 */
function QuotaBlock({ level, interval, save }: { level: number; interval: number; save: (interval: number) => Promise<void> }) {
  const t = useT();
  const [every, setEvery] = useState(String(interval));
  const task = useTask();
  const [q, setQ] = useState<Quota | null>(null);
  const own = selfHosted();
  useEffect(() => {
    if (own) return;
    const load = () => api<Quota>('GET', '/api/quota').then(setQ, () => {});
    load();
    const timer = setInterval(load, 60_000);
    return () => clearInterval(timer);
  }, [own]);

  // Set here, the interval reaches every agent within seconds.
  const form = (
    <form
      className={own ? 'space-y-5' : 'mt-8 space-y-5 border-t border-hair pt-6'}
      onSubmit={(e: FormEvent) => {
        e.preventDefault();
        void task.run(() => save(Math.max(1, Math.min(60, Math.round(Number(every)) || 2))));
      }}
    >
      <div>
        {/* A number of one or two digits: the field is as wide as that needs, and its note runs the width of the form. */}
        <div className="max-w-[200px]">
          <Field label={t.reportEvery} type="number" min={1} max={60} step={1} inputMode="numeric" required value={every} onChange={(e) => setEvery(e.target.value)} />
        </div>
        <p className="mt-2 text-[13px] leading-5 text-low">{t.reportEveryHint}</p>
      </div>
      <Actions task={task}>
        <Button type="submit" disabled={task.busy}>
          {t.save}
        </Button>
      </Actions>
    </form>
  );
  if (own) return <Block title={t.reportTitle}>{form}</Block>;
  if (!q) return null;

  const count = (n: number): string => n.toLocaleString('en-US');
  const time = (sec: number): string => new Date(sec * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  const rows: [string, number | null][] = [
    [t.quotaUsed, q.used],
    [t.quotaPace, q.perDay],
  ];
  // Counting began part-way through today only on the day it was switched on.
  const late = q.since % 86400 !== 0;
  return (
    <Block title={t.quotaTitle} lead={t.quotaLead(count(q.limit), time(q.resets))}>
      <dl className="space-y-5">
        {rows.map(([label, value]) => {
          const part = value === null ? 0 : (value / q.limit) * 100;
          const high = level > 0 && part >= level;
          return (
            <div key={label}>
              <div className="flex items-baseline justify-between gap-4">
                <dt className="text-[15px] text-mid">{label}</dt>
                <dd className={cx('text-[15px] tabular-nums', high ? 'text-alert' : 'text-hi')}>
                  {value === null ? t.quotaPaceWait : `${count(value)} · ${Math.floor(part)}%`}
                </dd>
              </div>
              <div className="mt-2 h-1 overflow-hidden rounded-full bg-raised" aria-hidden="true">
                <div className={cx('h-full rounded-full', high ? 'bg-alert' : 'bg-accent')} style={{ width: `${Math.min(100, part)}%` }} />
              </div>
            </div>
          );
        })}
      </dl>
      {late && <p className="mt-4 text-[13px] leading-5 text-low">{t.quotaSince(time(q.since))}</p>}
      {/* What decides both figures above: how often each agent reports. */}
      {form}
    </Block>
  );
}

// ----------------------------------------------------------------- renewals

/**
 * Every server that has a date it is due on, the soonest first. Paying for a
 * server does not tell the panel, so this is where the admin says so: one
 * press moves the date on by the server's term, and nothing has to be typed.
 */
function Renewals() {
  const t = useT();
  const servers = useLive(getServers);
  const now = useTick(60_000);
  const due = servers.filter((s) => s.plan?.expires).sort((a, b) => a.plan!.expires.localeCompare(b.plan!.expires));
  return (
    <Block title={t.renewalsTitle} lead={t.renewalsLead}>
      {due.length === 0 ? (
        <p className="text-[15px] leading-6 text-mid">{t.renewalsEmpty}</p>
      ) : (
        <ol className="border-t border-hair">
          {due.map((s) => (
            <RenewalRow key={s.id} id={s.id} title={serverTitle(s)} expires={s.plan!.expires} term={s.plan!.renew ?? 0} now={now} />
          ))}
        </ol>
      )}
    </Block>
  );
}

function RenewalRow({ id, title, expires, term, now }: { id: string; title: string; expires: string; term: number; now: number }) {
  const t = useT();
  const [asking, setAsking] = useState(false);
  return (
    <li className="flex flex-wrap items-center gap-x-6 gap-y-2 border-b border-hair py-4">
      <div className="min-w-0 flex-1">
        <Link to={`/s/${id}`} className="block truncate text-[15px] leading-5 font-medium underline-offset-4 hover:underline">
          {title}
        </Link>
        <p className="mt-1 text-[13px] leading-5 text-mid tabular-nums">
          <Due date={expires} now={now} />
          {term > 0 && <span className="text-low"> · {renewTerm(term)}</span>}
        </p>
      </div>
      <Button size="sm" onClick={() => setAsking(true)}>
        {t.renewDone}
      </Button>
      <RenewDialog open={asking} onClose={() => setAsking(false)} id={id} title={title} expires={expires} term={term} />
    </li>
  );
}

// --------------------------------------------------------------------- site

function Site() {
  const [settings, save] = useSettings();
  if (!settings) return null;
  return (
    <>
      <PublicPageForm key={JSON.stringify(settings.publicPage)} shown={settings.publicPage} save={(publicPage) => save({ publicPage })} />
      <Zone key={settings.tz} zone={settings.tz} save={(tz) => save({ tz })} />
    </>
  );
}

const PUBLIC_AT = ['off', 'status', 'root'] as const;
const PUBLIC_DATA: Part[] = ['sizes', 'system', 'traffic', 'plan', 'ip'];
const PUBLIC_PAGES: Part[] = ['server', 'nodes', 'wall'];

/**
 * The public page: where it is, and how much of each thing it carries. Each
 * choice says what it gives away, because whoever ticks it is deciding what
 * strangers learn about these machines. Nothing changes until it is saved.
 */
function PublicPageForm({ shown, save }: { shown: Shown; save: (next: Shown) => Promise<void> }) {
  const t = useT();
  const [draft, setDraft] = useState(shown);
  const task = useTask();
  const off = draft.at === 'off';
  const changed = JSON.stringify(draft) !== JSON.stringify(shown);
  const mark = 'mt-1 size-4 shrink-0 accent-[var(--color-accent)]';
  const choice = (label: string | undefined, note: string | undefined): ReactNode => (
    <span>
      <span className="block text-[15px] leading-6">{label}</span>
      <span className="block text-[13px] leading-5 text-low">{note}</span>
    </span>
  );
  const group = (title: string, parts: Part[]): ReactNode => (
    <fieldset>
      <legend className="text-[13px] leading-5 text-mid">{title}</legend>
      <div className="mt-3 space-y-4">
        {parts.map((part) => (
          <label key={part} className="flex w-fit cursor-pointer items-start gap-3">
            <input type="checkbox" className={mark} checked={draft[part]} onChange={(e) => setDraft({ ...draft, [part]: e.target.checked })} />
            {choice(t.publicPartLabel[part], t.publicPartNote[part])}
          </label>
        ))}
      </div>
    </fieldset>
  );
  return (
    <Block wide title={t.publicPage} lead={t.publicPageLead}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void task.run(() => save(draft));
        }}
      >
        {/* The three places side by side: it is one choice, and reads as one line. */}
        <fieldset>
          <legend className="text-[13px] leading-5 text-mid">{t.publicAt}</legend>
          <div className="mt-3 grid gap-x-12 gap-y-4 sm:grid-cols-3">
            {PUBLIC_AT.map((at) => (
              <label key={at} className="flex cursor-pointer items-start gap-3">
                <input type="radio" name="public-at" className={mark} checked={draft.at === at} onChange={() => setDraft({ ...draft, at })} />
                {choice(t.publicAtLabel[at], t.publicAtNote[at])}
              </label>
            ))}
          </div>
        </fieldset>
        {/* What the page carries only matters once there is a page. Until then the choices are kept and not shown. */}
        {off ? (
          <p className="mt-8 text-[13px] leading-5 text-low">{t.publicOffHint}</p>
        ) : (
          <>
            <div className="mt-8 max-w-[720px]">
              <p className="text-[13px] leading-5 text-mid">{t.publicAlways}</p>
              <p className="mt-2 text-[15px] leading-6">{t.publicAlwaysList}</p>
            </div>
            {/* The data and the pages are two lists of the same kind, set beside each other. */}
            <div className="mt-8 grid gap-x-12 gap-y-8 xl:grid-cols-2">
              {group(t.publicData, PUBLIC_DATA)}
              {group(t.publicPages, PUBLIC_PAGES)}
            </div>
            {!selfHosted() && <p className="mt-6 text-[13px] leading-5 text-low">{t.publicQuota}</p>}
          </>
        )}
        <div className="mt-8">
          <Actions task={task}>
            <Button type="submit" disabled={task.busy || !changed}>
              {t.save}
            </Button>
            {shown.at !== 'off' && (
              <a
                href="/status"
                target="_blank"
                rel="noreferrer"
                className="inline-flex h-11 items-center gap-2 px-1 text-[15px] font-medium text-mid transition-colors duration-150 ease-stack hover:text-hi"
              >
                {t.openStatus}
                <ExternalLink {...ICON} />
              </a>
            )}
          </Actions>
        </div>
      </form>
    </Block>
  );
}

// Every zone the browser knows. Some browsers leave UTC out of that list, so it is put back.
const KNOWN_ZONES: string[] = typeof Intl.supportedValuesOf === 'function' ? Intl.supportedValuesOf('timeZone') : [];
const ZONES: string[] = KNOWN_ZONES.includes('UTC') ? KNOWN_ZONES : ['UTC', ...KNOWN_ZONES];
const DEVICE_ZONE = Intl.DateTimeFormat().resolvedOptions().timeZone;

function Zone({ zone, save }: { zone: string; save: (tz: string) => Promise<void> }) {
  const t = useT();
  const [value, setValue] = useState(zone);
  const task = useTask();
  // The zone in use and this device's are on the list even if the browser's list calls them something else.
  const choices = useMemo(() => [zone, DEVICE_ZONE].reduce((all, z) => (z && !all.includes(z) ? [z, ...all] : all), ZONES), [zone]);
  return (
    <Block title={t.timezone} lead={t.timezoneHint}>
      <form
        className="space-y-5"
        onSubmit={(e: FormEvent) => {
          e.preventDefault();
          void task.run(() => save(value.trim()));
        }}
      >
        {/* Without the browser's list there is nothing to pick from, so the field takes any text. */}
        <Combo label={t.timezone} strict={KNOWN_ZONES.length > 0} required value={value} onChange={setValue} choices={choices} />
        <Actions task={task}>
          <Button type="submit" disabled={task.busy || !value.trim() || value.trim() === zone}>
            {t.save}
          </Button>
          {value !== DEVICE_ZONE && (
            <Button variant="ghost" onClick={() => setValue(DEVICE_ZONE)}>
              {t.useDeviceZone(DEVICE_ZONE)}
            </Button>
          )}
        </Actions>
      </form>
    </Block>
  );
}

// ---------------------------------------------------------------------- log

interface Entry {
  id: number;
  at: number;
  kind: string;
  detail: string;
  who: string;
}

/** One page of the log, as the panel hands it out. */
interface LogPage {
  entries: Entry[];
  total: number;
  page: number;
  pages: number;
}

/** What was done on the panel, the newest first, a page at a time. */
function AuditLog() {
  const t = useT();
  const [page, setPage] = useState(1);
  const [log, setLog] = useState<LogPage | null>(null);
  useEffect(() => {
    let wanted = true;
    api<LogPage>('GET', `/api/audit?page=${page}`).then(
      (got) => wanted && setLog(got),
      // What is on screen stays there if the next page cannot be had.
      () => wanted && setLog((had) => had ?? { entries: [], total: 0, page: 1, pages: 1 }),
    );
    return () => {
      wanted = false;
    };
  }, [page]);
  if (!log) return null;
  if (log.total === 0) return <p className="text-[15px] text-mid">{t.logEmpty}</p>;
  const stamp = (at: number): string => new Date(at * 1000).toLocaleString(undefined, { dateStyle: 'short', timeStyle: 'medium' });
  // A change is logged with the names of what was changed, as the panel knows them. They are said in the reader's words where there are any.
  const detail = (e: Entry): string =>
    e.kind === 'server_update' || e.kind === 'settings'
      ? e.detail
          .split(' ')
          // Only a name the dictionary has of its own: these come from a request, and "constructor" is a name too.
          .map((field) => (Object.hasOwn(t.auditFields, field) ? t.auditFields[field]! : field))
          .join(t.auditJoin)
      : e.detail;
  return (
    <>
      <table className="w-full border-collapse text-left text-[15px]">
        <thead>
          <tr className="text-[13px] leading-5 text-low">
            <th scope="col" className="w-[200px] pb-3 font-normal">
              {t.logWhen}
            </th>
            <th scope="col" className="pb-3 font-normal">
              {t.logWhat}
            </th>
            <th scope="col" className="hidden pb-3 text-right font-normal sm:table-cell">
              {t.logFrom}
            </th>
          </tr>
        </thead>
        <tbody>
          {log.entries.map((e) => (
            <tr key={e.id} className="border-t border-hair align-top">
              <td className="py-3 pr-6 whitespace-nowrap text-mid tabular-nums">{stamp(e.at)}</td>
              <td className="py-3 pr-6">
                <span className={e.kind.endsWith('failed') ? 'text-alert' : undefined}>{Object.hasOwn(t.audit, e.kind) ? t.audit[e.kind] : e.kind}</span>
                {e.detail && <span className="ml-3 text-[13px] break-all text-low">{detail(e)}</span>}
              </td>
              <td className="hidden py-3 text-right text-[13px] text-low tabular-nums sm:table-cell">{e.who || '—'}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <nav aria-label={t.logPages} className="mt-4 flex flex-wrap items-center justify-between gap-x-6 gap-y-2 border-t border-hair pt-4">
        <p className="text-[13px] leading-5 text-low tabular-nums">{t.logCount(log.total)}</p>
        {log.pages > 1 && (
          <div className="-mr-2 flex items-center">
            <Pager page={log.page} pages={log.pages} onTurn={setPage} />
          </div>
        )}
      </nav>
    </>
  );
}

// ------------------------------------------------------------------- backup

/** How much room the panel's data takes, and how long history is kept: it is cleared by itself, on these terms. */
function Storage() {
  const t = useT();
  const [data, setData] = useState<{ bytes: number; minuteDays: number; hourDays: number } | null>(null);
  useEffect(() => {
    api<{ bytes: number; minuteDays: number; hourDays: number }>('GET', '/api/storage').then(setData, () => {});
  }, []);
  return (
    <Block title={t.storageTitle} lead={t.storageLead}>
      <p className="text-[28px] leading-9 font-light tabular-nums">{data ? bytesText(data.bytes, 2) : '—'}</p>
      {data && <p className="mt-2 text-[15px] leading-6 text-mid">{t.storageKept(data.minuteDays, data.hourDays)}</p>}
    </Block>
  );
}

function Backup() {
  const t = useT();
  const [file, setFile] = useState<File | null>(null);
  const [password, setPassword] = useState('');
  const out = useTask();
  const back = useTask();
  return (
    <>
      <Storage />
      <Block title={t.exportBackup} lead={t.exportLead}>
        <Actions task={{ error: out.error, done: '' }}>
          <Button
            disabled={out.busy}
            onClick={() =>
              out.run(async () => {
                const data = await api<unknown>('GET', '/api/backup');
                const link = document.createElement('a');
                link.href = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
                link.download = `radar-prism-backup-${new Date().toISOString().slice(0, 10)}.json`;
                link.click();
                URL.revokeObjectURL(link.href);
                return '';
              })
            }
          >
            <Download {...ICON} />
            {t.exportBackup}
          </Button>
        </Actions>
      </Block>
      <Block title={t.restoreBackup} lead={t.restoreLead}>
        <form
          className="space-y-5"
          onSubmit={(e: FormEvent) => {
            e.preventDefault();
            void back.run(async () => {
              let backup: unknown;
              try {
                backup = JSON.parse(await file!.text());
              } catch {
                throw new ApiError(0, t.unreadable);
              }
              const { servers } = await api<{ servers: number }>('POST', '/api/backup', { password, backup });
              setPassword('');
              return t.restored(servers);
            });
          }}
        >
          <div>
            <label htmlFor="backup-file" className="mb-2 block w-fit text-[13px] leading-5 text-mid">
              {t.backupFile}
            </label>
            <input
              id="backup-file"
              type="file"
              accept="application/json,.json"
              required
              onChange={(e) => setFile(e.target.files?.[0] ?? null)}
              className="block w-full text-[15px] text-mid file:mr-4 file:h-9 file:cursor-pointer file:rounded-[10px] file:border-0 file:bg-control file:px-3.5 file:text-[14px] file:font-medium file:text-on-control"
            />
          </div>
          <Field label={t.currentPassword} type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />
          <Actions task={back}>
            <Button type="submit" variant="danger" className="-ml-[18px]" disabled={back.busy || !file || !password}>
              {t.restore}
            </Button>
          </Actions>
        </form>
      </Block>
    </>
  );
}
