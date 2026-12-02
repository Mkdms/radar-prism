import { useEffect, useState } from 'react';
import { KEY_LINE } from './install.ts';

/*
 * The key this panel's installer is signed with. The build leaves it beside
 * the installer, and the panel writes it into the install command.
 *
 * A server never asks the panel for the key: it has the one from the command
 * it was installed with. So this is only how the panel knows what to show.
 */

let asked: Promise<string | null> | undefined;

function releaseKey(): Promise<string | null> {
  asked ??= fetch('/agent/release.pub')
    .then((res) => (res.ok ? res.text() : ''))
    // A panel built without the agent has no such file, and answers with its own page instead.
    .then((text) => (KEY_LINE.test(text.trim()) ? text.trim() : null))
    .catch(() => {
      // Not reached this time: ask again the next time it is wanted.
      asked = undefined;
      return null;
    });
  return asked;
}

/** The key as one line, null when this panel has no installer to offer, undefined until that is known. */
export function useReleaseKey(): string | null | undefined {
  const [key, setKey] = useState<string | null>();
  useEffect(() => {
    let showing = true;
    void releaseKey().then((found) => showing && setKey(found));
    return () => {
      showing = false;
    };
  }, []);
  return key;
}
