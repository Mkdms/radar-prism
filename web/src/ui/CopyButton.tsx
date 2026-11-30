import { Check, Copy } from 'lucide-react';
import { useState } from 'react';
import { useT } from '../lib/i18n.ts';
import { Button } from './controls.tsx';

export function CopyButton({ text, label }: { text: string; label?: string }) {
  const [copied, setCopied] = useState(false);
  const t = useT();
  return (
    <Button
      variant="ghost"
      size="sm"
      className="-mx-3.5"
      onClick={async () => {
        await navigator.clipboard.writeText(text);
        setCopied(true);
        setTimeout(() => setCopied(false), 1600);
      }}
    >
      {copied ? <Check size={18} strokeWidth={1.5} /> : <Copy size={18} strokeWidth={1.5} />}
      {copied ? t.copied : (label ?? t.copy)}
    </Button>
  );
}
