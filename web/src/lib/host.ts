/*
 * Where the panel runs: on Cloudflare, or on a server of one's own. The panel
 * says which as the page loads, before anything that depends on it is drawn.
 *
 * On a server of one's own there is no Cloudflare allowance to show, and
 * nothing looks up a server's country from its address.
 */
let own = false;

export function setSelfHosted(value: boolean): void {
  own = value;
}

export const selfHosted = (): boolean => own;
