import { type ReactNode, useEffect, useRef } from 'react';

/**
 * A modal on the native dialog element, which handles focus and the Escape key.
 *
 * A dialog scrolls when what is in it is taller than the window. So the entrance
 * moves the sheet itself and never what is inside it: content that starts a few
 * pixels low counts as overflow, and a scrollbar would show for as long as it
 * took to rise into place.
 */
export function Dialog({
  open,
  onClose,
  title,
  children,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      dialog.showModal();
      // Opening puts the cursor in the first field. A form that asks for it elsewhere marks that field.
      dialog.querySelector<HTMLElement>('[data-autofocus]')?.focus();
    }
    if (!open && dialog.open) dialog.close();
  }, [open]);

  return (
    <dialog
      ref={ref}
      onClose={onClose}
      onClick={(e) => {
        if (e.target === ref.current) onClose();
      }}
      className="sheet-in m-auto w-[min(520px,calc(100vw-32px))] pop rounded-2xl border border-hair bg-sheet p-0 text-hi [scrollbar-color:var(--color-hair-2)_transparent] [scrollbar-width:thin]"
    >
      {open && (
        <div className="p-6">
          <h2 className="mb-5 text-[20px] leading-7 font-medium">{title}</h2>
          {children}
        </div>
      )}
    </dialog>
  );
}
