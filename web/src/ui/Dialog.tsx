import { type ReactNode, useEffect, useRef } from 'react';

/** A modal on the native dialog element, which handles focus and the Escape key. */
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
      className="m-auto w-[min(520px,calc(100vw-32px))] pop rounded-2xl border border-hair bg-sheet p-0 text-hi"
    >
      {open && (
        <div className="rise p-6">
          <h2 className="mb-5 text-[20px] leading-7 font-medium">{title}</h2>
          {children}
        </div>
      )}
    </dialog>
  );
}
