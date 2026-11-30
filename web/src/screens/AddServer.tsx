import { type FormEvent, useMemo, useState } from 'react';
import { ApiError, type Geo, api } from '../lib/api.ts';
import { groupChoices } from '../lib/groups.ts';
import { selfHosted } from '../lib/host.ts';
import { regionName, useLocale, useT } from '../lib/i18n.ts';
import { getServers, useLive } from '../lib/live.ts';
import { REGIONS, findRegion, regionLead } from '../lib/places.ts';
import { Combo } from '../ui/Combo.tsx';
import { CopyButton } from '../ui/CopyButton.tsx';
import { Dialog } from '../ui/Dialog.tsx';
import { Button, Field, FormError, Tab } from '../ui/controls.tsx';
import { PlanSection, draftOf, planOf } from './PlanFields.tsx';

/** A command or a token, set out to be read and copied. */
export const CODE = 'rounded-[10px] border border-hair bg-raised p-4 font-mono text-[13px] leading-5 wrap-anywhere whitespace-pre-wrap text-hi';

/** Shows a freshly issued token with the command that starts the agent. It cannot be shown again. */
export function TokenReveal({ token, onDone }: { token: string; onDone: () => void }) {
  const t = useT();
  const [way, setWay] = useState<'install' | 'manual'>('install');
  const install = `curl -fsSL ${location.origin}/install.sh | sudo sh -s -- ${location.origin}`;
  const manual = `PRISM_SERVER=${location.origin} \\\nPRISM_TOKEN=${token} \\\n./prism-agent`;
  return (
    <>
      <div className="-mx-3 mb-4 flex gap-1" role="tablist">
        <Tab selected={way === 'install'} onClick={() => setWay('install')}>
          {t.tabInstall}
        </Tab>
        <Tab selected={way === 'manual'} onClick={() => setWay('manual')}>
          {t.tabManual}
        </Tab>
      </div>
      {way === 'install' ? (
        <>
          <p className="text-[15px] leading-6 text-mid">{t.installHelp}</p>
          <pre className={`mt-4 ${CODE}`}>{install}</pre>
          <div className="mt-1">
            <CopyButton text={install} label={t.copyCommand} />
          </div>
          <pre className={`mt-3 ${CODE}`}>{token}</pre>
        </>
      ) : (
        <>
          <p className="text-[15px] leading-6 text-mid">{t.tokenHelp}</p>
          <pre className={`mt-4 ${CODE}`}>{manual}</pre>
        </>
      )}
      <div className="mt-1 flex items-center justify-between">
        {way === 'install' ? <CopyButton text={token} label={t.copyToken} /> : <CopyButton text={manual.replaceAll('\\\n', '')} label={t.copyCommand} />}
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
 * The region is a country from the list. Left empty, Cloudflare looks it up
 * from the server's connection; a panel on its own server leaves it unset. It is written in front of the name everywhere the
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
        placeholder={looked ? t.placeAutoIs(looked) : selfHosted() ? t.placeNone : t.placeAuto}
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
