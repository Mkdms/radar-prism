import { ChevronRight } from 'lucide-react';
import type { Plan } from '../lib/api.ts';
import { cx } from '../lib/format.ts';
import { useT } from '../lib/i18n.ts';
import { Menu } from '../ui/Menu.tsx';
import { Field } from '../ui/controls.tsx';
import { RENEW_TERMS } from './shared.tsx';

const GB = 2 ** 30;

/** A plan while it is being typed: text, the way the fields hold it. */
export interface PlanDraft {
  quota: string;
  cycleDay: string;
  mode: Plan['mode'];
  expires: string;
  /** Months a renewal pays for, as the menu holds it: '0' for none. */
  renew: string;
  note: string;
}

export const draftOf = (plan: Plan | null | undefined): PlanDraft => ({
  quota: plan?.quota ? String(Math.round((plan.quota / GB) * 100) / 100) : '',
  cycleDay: plan?.cycleDay ? String(plan.cycleDay) : '',
  mode: plan?.mode ?? 'sum',
  expires: plan?.expires ?? '',
  renew: String(plan?.renew ?? 0),
  note: plan?.note ?? '',
});

/** The plan a draft stands for, or null when nothing was filled in: a server need not have one. */
export function planOf(draft: PlanDraft): Plan | null {
  const quota = Math.round((Number(draft.quota) || 0) * GB);
  const cycleDay = Math.round(Number(draft.cycleDay)) || 0;
  const note = draft.note.trim();
  // A term means nothing without a date to count it from.
  const renew = draft.expires ? Number(draft.renew) || 0 : 0;
  return quota || cycleDay || draft.expires || note ? { cycleDay, quota, mode: draft.mode, expires: draft.expires, renew, note } : null;
}

/**
 * Traffic allowance and renewal: what the provider bills by, so the panel can
 * count what is left and warn. Every field may stay empty. The same fields
 * serve a new server and one that is being edited.
 */
export function PlanFields({ draft, onChange, autoFocus = false }: { draft: PlanDraft; onChange: (draft: PlanDraft) => void; autoFocus?: boolean }) {
  const t = useT();
  const set = <K extends keyof PlanDraft>(key: K, value: PlanDraft[K]) => onChange({ ...draft, [key]: value });
  return (
    <div className="grid items-start gap-5 sm:grid-cols-2">
      <Field label={t.quota} type="number" min={0} step="any" inputMode="decimal" autoFocus={autoFocus} value={draft.quota} onChange={(e) => set('quota', e.target.value)} />
      <Field
        label={t.cycleDay}
        hint={t.cycleDayHint}
        type="number"
        min={1}
        max={31}
        step={1}
        inputMode="numeric"
        value={draft.cycleDay}
        onChange={(e) => set('cycleDay', e.target.value)}
      />
      <Menu
        field
        label={t.countMode}
        value={draft.mode}
        onChange={(mode) => set('mode', mode)}
        choices={[
          { value: 'sum', label: t.modeSum },
          { value: 'max', label: t.modeMax },
          { value: 'down', label: t.modeDown },
          { value: 'up', label: t.modeUp },
        ]}
      />
      <Field label={t.expires} type="date" value={draft.expires} onChange={(e) => set('expires', e.target.value)} />
      <Menu
        field
        label={t.renewTermLabel}
        value={draft.renew}
        onChange={(renew) => set('renew', renew)}
        // The usual terms, and the one this server has if it is none of them: it was typed in at a renewal.
        choices={[0, ...RENEW_TERMS, ...(RENEW_TERMS.includes(Number(draft.renew)) || !Number(draft.renew) ? [] : [Number(draft.renew)])].map((months) => ({
          value: String(months),
          label: months ? t.renewEvery(months) : t.renewNone,
        }))}
      />
      <div className="sm:col-span-2">
        <Field label={t.note} maxLength={120} value={draft.note} onChange={(e) => set('note', e.target.value)} />
      </div>
    </div>
  );
}

/**
 * The plan fields behind one line that opens them, for the forms where they are optional company:
 * adding a server and editing one. Folded with something in it, the line says what, so that it is
 * not saved unseen.
 */
export function PlanSection({
  draft,
  onChange,
  open,
  onToggle,
  autoFocus = false,
}: {
  draft: PlanDraft;
  onChange: (draft: PlanDraft) => void;
  open: boolean;
  onToggle: () => void;
  autoFocus?: boolean;
}) {
  const t = useT();
  const filled = [draft.quota && `${draft.quota} GB`, draft.expires, draft.note.trim()].filter(Boolean).join(' · ') || `${t.cycleDay} ${draft.cycleDay}`;
  return (
    <div className="mt-6 border-t border-hair pt-2">
      <button type="button" aria-expanded={open} onClick={onToggle} className="flex h-11 w-full items-center gap-2 text-left text-[15px] text-hi">
        <ChevronRight size={18} strokeWidth={1.5} className={cx('shrink-0 text-mid transition-transform duration-150 ease-stack', open && 'rotate-90')} />
        {t.plan}
        <span className="ml-auto min-w-0 truncate pl-4 text-[13px] text-low">{planOf(draft) && !open ? filled : t.optional}</span>
      </button>
      {open && (
        <div className="pt-3 pb-2">
          <PlanFields draft={draft} onChange={onChange} autoFocus={autoFocus} />
        </div>
      )}
    </div>
  );
}
