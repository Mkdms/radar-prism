import { ChevronRight, Download } from 'lucide-react';
import { type FormEvent, type ReactNode, useMemo, useState } from 'react';
import { encode } from 'uqr';
import { ApiError, api } from '../lib/api.ts';
import { selfHosted } from '../lib/host.ts';
import { dict, useT } from '../lib/i18n.ts';
import { LanguageSelect, ThemeToggle } from '../ui/LanguageSelect.tsx';
import { IsoScene } from '../ui/IsoScene.tsx';
import { CopyButton } from '../ui/CopyButton.tsx';
import { Button, Field, FormError } from '../ui/controls.tsx';

const ICON = { size: 18, strokeWidth: 1.5 } as const;

function describe(e: unknown): string {
  if (e instanceof ApiError) {
    if (e.status === 429 && e.retryAfter > 0) return dict().retryIn(e.retryAfter);
    return e.message;
  }
  return dict().genericError;
}

export function Wordmark({ className }: { className?: string }) {
  return (
    <span className={className}>
      <span className="text-[20px] leading-none font-semibold tracking-[-0.01em]">Radar Prism</span>
    </span>
  );
}

/** The frame the sign-in and setup screens share: a narrow column on the left of a black page. */
function AuthFrame({ step, title, lead, children }: { step?: string; title: string; lead: string; children: ReactNode }) {
  const t = useT();
  return (
    <div className="relative flex min-h-dvh flex-col overflow-hidden px-6 sm:px-16">
      {/* The right half holds the station, a piece of pixel art that shows nothing about the real servers. */}
      <IsoScene className="pointer-events-none absolute inset-y-0 right-0 hidden h-full w-[60%] lg:block" />
      <header className="relative flex h-16 items-center justify-between">
        <Wordmark />
        <div className="-mr-3.5 flex items-center gap-2">
          <ThemeToggle />
          <LanguageSelect />
        </div>
      </header>
      <main className="relative flex flex-1 items-center py-12">
        <div className="rise w-full max-w-[440px]">
          {step && <p className="mb-3 text-[13px] leading-5 text-low">{step}</p>}
          <h1 className="text-[40px] leading-[1.15] font-medium tracking-[-0.02em]">{title}</h1>
          <p className="mt-3 mb-10 text-[16px] leading-6 text-mid">{lead}</p>
          {children}
        </div>
      </main>
      <footer className="relative flex h-16 items-center text-[13px] text-low">{t.authFooter}</footer>
    </div>
  );
}

export function Login({ onDone }: { onDone: () => void }) {
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const t = useT();

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      await api('POST', '/api/login', { password, code });
      onDone();
    } catch (err) {
      setError(describe(err));
      setCode('');
    } finally {
      setBusy(false);
    }
  }

  return (
    <AuthFrame title={t.loginTitle} lead={t.loginLead}>
      <form onSubmit={submit} className="space-y-5">
        {/* Lets a password manager file the entry under a name; the panel itself has a single admin. */}
        <input type="text" name="username" autoComplete="username" value="admin" readOnly hidden />
        <Field
          label={t.password}
          type="password"
          autoComplete="current-password"
          autoFocus
          required
          value={password}
          onChange={(e) => setPassword(e.target.value)}
        />
        <Field
          label={t.code}
          inputMode="text"
          autoComplete="one-time-code"
          required
          value={code}
          onChange={(e) => setCode(e.target.value)}
          hint={t.codeHint}
        />
        <FormError>{error}</FormError>
        <Button type="submit" size="lg" disabled={busy || !password || !code}>
          {t.signIn}
          <ChevronRight {...ICON} />
        </Button>
      </form>
    </AuthFrame>
  );
}

/** The otpauth URI as a QR code, drawn as one SVG path from the module matrix. */
export function QrCode({ text }: { text: string }) {
  const t = useT();
  const { size, path } = useMemo(() => {
    const qr = encode(text, { ecc: 'M', border: 2 });
    let d = '';
    qr.data.forEach((row, y) => row.forEach((dark, x) => dark && (d += `M${x} ${y}h1v1h-1z`)));
    return { size: qr.size, path: d };
  }, [text]);
  return (
    <svg viewBox={`0 0 ${size} ${size}`} className="size-[184px] rounded-xl bg-paper" role="img" aria-label={t.qrLabel} shapeRendering="crispEdges">
      <path d={path} fill="#000" />
    </svg>
  );
}

type Enrol = { secret: string; uri: string };

/**
 * Under the setup key's field: where the key came from, and the one command
 * that shows it again or makes another. Which command depends on where the
 * panel runs, and the command is set apart from the words around it, as
 * something to type.
 */
function KeyHint() {
  const t = useT();
  const own = selfHosted();
  const [before, after] = own ? t.setupTokenFind : t.setupTokenLost;
  return (
    <>
      <span className="block">{own ? t.setupTokenHintOwn : t.setupTokenHint}</span>
      <span className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1">
        {before}
        <code className="rounded-md border border-hair bg-raised px-1.5 py-0.5 font-mono text-[12px] leading-5 text-mid">
          {own ? 'docker compose exec panel setup-key' : 'pnpm cf:deploy --new-setup-key'}
        </code>
        {after}
      </span>
    </>
  );
}

export function Setup({ onDone }: { onDone: () => void }) {
  const [token, setToken] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [enrol, setEnrol] = useState<Enrol | null>(null);
  const [code, setCode] = useState('');
  const [recovery, setRecovery] = useState<string[] | null>(null);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const t = useT();

  async function run(task: () => Promise<void>) {
    setBusy(true);
    setError('');
    try {
      await task();
    } catch (err) {
      setError(describe(err));
    } finally {
      setBusy(false);
    }
  }

  if (recovery) {
    const text = recovery.join('\n');
    return (
      <AuthFrame step={t.step(3)} title={t.recoveryTitle} lead={t.recoveryLead}>
        <ul className="grid grid-cols-2 gap-x-6 gap-y-2 rounded-xl border border-hair bg-panel p-5 text-[14px] leading-6 whitespace-nowrap tabular-nums">
          {recovery.map((c) => (
            <li key={c}>{c}</li>
          ))}
        </ul>
        <div className="mt-3 flex gap-6">
          <CopyButton text={text} label={t.copyAll} />
          <a
            className="inline-flex h-9 items-center gap-2 text-[14px] font-medium text-mid transition-colors duration-150 ease-stack hover:text-hi"
            href={`data:text/plain;charset=utf-8,${encodeURIComponent(text + '\n')}`}
            download="radar-prism-recovery-codes.txt"
          >
            <Download {...ICON} />
            {t.download}
          </a>
        </div>
        <label className="mt-8 flex w-fit cursor-pointer items-center gap-3 text-[15px] text-mid">
          <input type="checkbox" className="size-4 accent-[var(--color-accent)]" checked={saved} onChange={(e) => setSaved(e.target.checked)} />
          {t.recoverySaved}
        </label>
        <Button size="lg" className="mt-6" disabled={!saved} onClick={onDone}>
          {t.enterPanel}
          <ChevronRight {...ICON} />
        </Button>
      </AuthFrame>
    );
  }

  if (enrol) {
    return (
      <AuthFrame step={t.step(2)} title={t.enrolTitle} lead={t.enrolLead}>
        <form
          className="space-y-5"
          onSubmit={(e) => {
            e.preventDefault();
            void run(async () => {
              const res = await api<{ recoveryCodes: string[] }>('POST', '/api/setup/finish', { token, code });
              setRecovery(res.recoveryCodes);
            });
          }}
        >
          <QrCode text={enrol.uri} />
          <div>
            <p className="text-[13px] leading-5 text-low">{t.manualKey}</p>
            <div className="flex items-center gap-4">
              <code className="font-sans text-[15px] tracking-[0.04em] break-all text-hi">{enrol.secret}</code>
              <CopyButton text={enrol.secret} />
            </div>
          </div>
          <Field
            label={t.code}
            inputMode="numeric"
            autoComplete="one-time-code"
            pattern="\d{6}"
            maxLength={6}
            autoFocus
            required
            value={code}
            onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))}
          />
          <FormError>{error}</FormError>
          <Button type="submit" size="lg" disabled={busy || code.length !== 6}>
            {t.confirm}
            <ChevronRight {...ICON} />
          </Button>
        </form>
      </AuthFrame>
    );
  }

  const mismatch = confirm.length > 0 && confirm !== password;
  return (
    <AuthFrame step={t.step(1)} title={t.setupTitle} lead={t.setupLead}>
      <form
        className="space-y-5"
        onSubmit={(e) => {
          e.preventDefault();
          void run(async () => setEnrol(await api<Enrol>('POST', '/api/setup/begin', { token, password })));
        }}
      >
        {/* Lets a password manager file the entry under a name; the panel itself has a single admin. */}
        <input type="text" name="username" autoComplete="username" value="admin" readOnly hidden />
        <Field
          label={t.setupToken}
          type="password"
          autoComplete="off"
          autoFocus
          required
          value={token}
          onChange={(e) => setToken(e.target.value.trim())}
          hint={<KeyHint />}
        />
        <Field
          label={t.password}
          type="password"
          autoComplete="new-password"
          required
          minLength={12}
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          hint={t.passwordHint}
        />
        <Field
          label={t.passwordAgain}
          type="password"
          autoComplete="new-password"
          required
          value={confirm}
          onChange={(e) => setConfirm(e.target.value)}
        />
        <FormError>{mismatch ? t.mismatch : error}</FormError>
        <Button type="submit" size="lg" disabled={busy || !token || [...password].length < 12 || confirm !== password}>
          {t.next}
          <ChevronRight {...ICON} />
        </Button>
      </form>
    </AuthFrame>
  );
}
