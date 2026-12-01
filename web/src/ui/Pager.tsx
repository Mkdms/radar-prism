import { ChevronLeft, ChevronRight, ChevronsLeft, ChevronsRight } from 'lucide-react';
import type { ReactNode } from 'react';
import { useT } from '../lib/i18n.ts';

const ICON = { size: 18, strokeWidth: 1.5 } as const;

/** Turning the pages of a long list: to the first, back one, on one, to the last, around where it stands. */
export function Pager({ page, pages, onTurn }: { page: number; pages: number; onTurn: (page: number) => void }) {
  const t = useT();
  return (
    <>
      <Turn label={t.pageFirst} disabled={page <= 1} onClick={() => onTurn(1)}>
        <ChevronsLeft {...ICON} />
      </Turn>
      <Turn label={t.pagePrevious} disabled={page <= 1} onClick={() => onTurn(page - 1)}>
        <ChevronLeft {...ICON} />
      </Turn>
      <span className="min-w-16 px-1 text-center text-[14px] tabular-nums">
        {page} <span className="text-low">/ {pages}</span>
      </span>
      <Turn label={t.pageNext} disabled={page >= pages} onClick={() => onTurn(page + 1)}>
        <ChevronRight {...ICON} />
      </Turn>
      <Turn label={t.pageLast} disabled={page >= pages} onClick={() => onTurn(pages)}>
        <ChevronsRight {...ICON} />
      </Turn>
    </>
  );
}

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
