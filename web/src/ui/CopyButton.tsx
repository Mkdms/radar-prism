import { Check, Copy } from 'lucide-react';
import { useState } from 'react';
import { useT } from '../lib/i18n.ts';
import { Button } from './controls.tsx';

/**
 * Copies a text and says so for a moment.
 *
 * On a line of its own it is set out by its words, so it is pulled left by its padding to line its
 * icon up with the text above; inside a box, the caller gives its place with `className` instead.
 * `bare` leaves the words out where there is no room for them, and the label is then what a screen
 * reader and a pointer held over it are told.
 */
export function CopyButton({ text, label, className = '-mx-3.5', bare = false }: { text: string; label?: string; className?: string; bare?: boolean }) {
  const [copied, setCopied] = useState(false);
  const t = useT();
  const says = copied ? t.copied : (label ?? t.copy);
  return (
    <Button
      variant="ghost"
      size={bare ? 'icon' : 'sm'}
      className={className}
      aria-label={bare ? says : undefined}
      title={bare ? says : undefined}
      onClick={async () => {
        await navigator.clipboard.writeText(text);
        setCopied(true);
        setTimeout(() => setCopied(false), 1600);
      }}
    >
      {copied ? <Check size={18} strokeWidth={1.5} /> : <Copy size={18} strokeWidth={1.5} />}
      {!bare && says}
    </Button>
  );
}
