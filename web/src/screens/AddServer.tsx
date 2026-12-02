import { type FormEvent, type ReactNode, useMemo, useState } from 'react';
import { ApiError, type Geo, api } from '../lib/api.ts';
import { cx } from '../lib/format.ts';
import { groupChoices } from '../lib/groups.ts';
import { regionName, useLocale, useT } from '../lib/i18n.ts';
import { oneLine, verifiedLines } from '../lib/install.ts';
import { getServers, useLive } from '../lib/live.ts';
import { REGIONS, findRegion, regionLead } from '../lib/places.ts';
import { useReleaseKey } from '../lib/releaseKey.ts';
import { Combo } from '../ui/Combo.tsx';
import { CommandBox } from '../ui/CommandBox.tsx';
import { CopyButton } from '../ui/CopyButton.tsx';
import { Dialog } from '../ui/Dialog.tsx';
import { Button, Field, FormError, Tab } from '../ui/controls.tsx';
import { PlanSection, draftOf, planOf } from './PlanFields.tsx';

/**
 * The command to paste on a server: it fetches the installer, checks it against the release key, and only
 * then runs it as root. `args` is what the installer is run with: left out, it installs from this panel.
 * The key is set in another colour than the command around it, and the line under it says what it is.
 */
export function VerifiedCommand({ label, args, className }: { label: string; args?: string; className?: string }) {
  const t = useT();
  const key = useReleaseKey();
  // Not known yet. The room the command will take is held, so the dialog does not jump when it arrives.
  if (key === undefined) return <div className={cx('h-[260px] rounded-[10px] border border-hair bg-raised', className)} aria-busy="true" />;
  if (key === null) return <p className={cx('text-[15px] leading-6 text-mid', className)}>{t.noInstaller}</p>;
  const lines = verifiedLines(location.origin, key, args);
  return (
    <>
      {/* Shown in lines, to be read; copied as one, so that no terminal can break it up. */}
      <CommandBox className={className} label={label} lines={lines} copy={oneLine(lines)} mark={key} />
      {/* Where the words give each sentence a line of its own, it is kept; a line too long for the box still wraps. */}
      <p className="mt-2 text-[13px] leading-5 text-pretty whitespace-pre-line text-mid">
        <span className="text-hi">{t.keyHintLead}</span>
        {t.keyHint}
      </p>
    </>
  );
}

/** One step of the few a dialog asks for on a server: its number, what to do, and under it what that is done with. */
export function Step({ n, title, children }: { n: number; title: string; children: ReactNode }) {
  return (
    <li className="mt-6 first:mt-0">
      <h3 className="flex items-center gap-2 text-[15px] leading-6 font-medium">
        <span className="flex size-5 shrink-0 items-center justify-center rounded-full border border-hair-2 text-[12px] leading-none font-normal text-mid tabular-nums">{n}</span>
        {title}
      </h3>
      {children}
    </li>
  );
}

/** A token set out to be copied: in the colour of the words, where a command is in the accent, since it is pasted in and not run. */
function TokenBox({ token }: { token: string }) {
  const t = useT();
  // A token is the server's id and its secret with a dot between. Where it has to go onto two rows, it parts there.
  const dot = token.indexOf('.') + 1;
  return (
    <div className="mt-3 flex items-center gap-1 rounded-[10px] border border-hair bg-raised py-1 pr-1 pl-4">
      <code className="min-w-0 flex-1 py-2 font-mono text-[13px] leading-5 wrap-anywhere">
        {token.slice(0, dot)}
        <wbr />
        {token.slice(dot)}
      </code>
      <CopyButton text={token} label={t.copyToken} className="shrink-0" bare />
    </div>
  );
}

/** Shows a freshly issued token with the command that starts the agent. It cannot be shown again. */
export function TokenReveal({ token, onDone }: { token: string; onDone: () => void }) {
  const t = useT();
  const [way, setWay] = useState<'install' | 'manual'>('install');
  const manual = `PRISM_SERVER=${location.origin} \\\nPRISM_TOKEN=${token} \\\n./prism-agent`;
  return (
    <>
      <div className="-mx-3 mb-5 flex gap-1" role="tablist">
        <Tab selected={way === 'install'} onClick={() => setWay('install')}>
          {t.tabInstall}
        </Tab>
        <Tab selected={way === 'manual'} onClick={() => setWay('manual')}>
          {t.tabManual}
        </Tab>
      </div>
      {way === 'install' ? (
        <ol>
          <Step n={1} title={t.stepRun}>
            <p className="mt-1 text-[14px] leading-6 text-pretty whitespace-pre-line text-mid">{t.stepRunNote}</p>
            <VerifiedCommand className="mt-3" label={t.installCommand} />
          </Step>
          <Step n={2} title={t.stepToken}>
            <TokenBox token={token} />
            {/* The one thing here that cannot be undone by reading on, so it is not set back like the notes. */}
            <p className="mt-2 text-[14px] leading-6 text-pretty">{t.tokenOnce}</p>
          </Step>
        </ol>
      ) : (
        <>
          <p className="text-[15px] leading-6 text-mid">{t.tokenHelp}</p>
          {/* Shown with line ends and the mark that continues a line; copied as the one line that is. */}
          <CommandBox className="mt-4" label={t.runCommand} lines={manual} copy={manual.replaceAll('\\\n', '')} />
        </>
      )}
      <div className="mt-6 flex justify-end">
        <Button size="sm" onClick={onDone}>
          {t.done}
        </Button>
      </div>
    </>
  );
}

/**
 * What a server is called and where it is filed: its region, its name and its
 * category. The same three fields add a server and edit one.
 *
 * The region is a country from the list, or empty to have it looked up from
 * the server's connection. It is written in front of the name everywhere the
 * server is shown, so the name field shows it there too, as it will read.
 */
export function ServerFields({
  name,
  onName,
  place,
  onPlace,
  group,
  onGroup,
  geo = null,
  startAt = 'name',
}: {
  name: string;
  onName: (v: string) => void;
  /** A country's name, or '' for the automatic lookup. */
  place: string;
  onPlace: (v: string) => void;
  group: string;
  onGroup: (v: string) => void;
  /** Where the server being edited is now. */
  geo?: Geo | null;
  /** A new server starts at the region, which its name then carries; an edit starts at the name. */
  startAt?: 'place' | 'name' | 'none';
}) {
  const t = useT();
  const locale = useLocale();
  const groups = groupChoices(useLive(getServers));
  // What the field held when the form opened: '' when the place was looked up, not picked.
  const [first] = useState(place);
  // The names are in the reader's language. A country set by hand stays on offer even if the list does not carry it.
  const places = useMemo(() => {
    const labels = REGIONS.map((r) => regionName(r.country));
    return first && !labels.includes(first) ? [first, ...labels] : labels;
  }, [first, locale]);

  // The country the name will carry: the picked one, or the server's own while its region is left as it was.
  const country = (place ? findRegion(place)?.country : undefined) ?? (place === first ? geo?.country : undefined);
  const looked = geo && !geo.manual && geo.country ? regionName(geo.country) : '';
  return (
    <div className="grid gap-5 sm:grid-cols-2">
      {/* Region and category share a line where there is room, so the whole form, plan and all, fits a laptop screen. */}
      <Combo
        label={t.location}
        strict
        autoFocus={startAt === 'place'}
        value={place}
        onChange={onPlace}
        choices={places}
        placeholder={looked ? t.placeAutoIs(looked) : t.placeAuto}
      />
      <Combo label={t.group} maxLength={32} value={group} onChange={onGroup} choices={groups} placeholder={t.groupNone} />
      <div className="sm:col-span-2">
        <Field
          label={t.name}
          lead={regionLead(name, country)}
          autoFocus={startAt === 'name'}
          required
          maxLength={64}
          placeholder={t.namePlaceholder}
          value={name}
          onChange={(e) => onName(e.target.value)}
        />
      </div>
    </div>
  );
}

export function AddServer({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [name, setName] = useState('');
  const [group, setGroup] = useState('');
  const [place, setPlace] = useState('');
  const [token, setToken] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  // Traffic allowance and renewal are optional, so their fields stay folded until asked for.
  const [draft, setDraft] = useState(() => draftOf(null));
  const [more, setMore] = useState(false);
  const t = useT();
  const plan = planOf(draft);

  function close() {
    setName('');
    setGroup('');
    setPlace('');
    setDraft(draftOf(null));
    setMore(false);
    setToken('');
    setError('');
    onClose();
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      // An empty region is left to the lookup, which runs when the agent first connects.
      const region = findRegion(place);
      const res = await api<{ token: string }>('POST', '/api/servers', {
        name,
        group,
        ...(region ? { place: { ...region, city: '' } } : {}),
        ...(plan ? { plan } : {}),
      });
      setToken(res.token);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : t.genericError);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open={open} onClose={close} title={token ? t.added(name) : t.addServer}>
      {token ? (
        <TokenReveal token={token} onDone={close} />
      ) : (
        <form onSubmit={submit}>
          <ServerFields
            startAt="place"
            name={name}
            onName={setName}
            place={place}
            onPlace={setPlace}
            group={group}
            onGroup={setGroup}
          />
          <PlanSection draft={draft} onChange={setDraft} open={more} onToggle={() => setMore(!more)} />
          <div className="mt-2">
            <FormError>{error}</FormError>
          </div>
          <div className="mt-3 flex justify-end gap-2">
            <Button variant="ghost" size="sm" onClick={close}>
              {t.cancel}
            </Button>
            <Button type="submit" size="sm" disabled={busy || !name.trim()}>
              {t.add}
            </Button>
          </div>
        </form>
      )}
    </Dialog>
  );
}
