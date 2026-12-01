/**
 * Who is looking: the admin, or a visitor to the public page.
 *
 * The public page is the panel's own pages, read-only. A visitor is sent less
 * than the admin, and how much less is the admin's choice (see public.ts in
 * the worker, which does the leaving out). The pages ask here what they were
 * sent, so that they do not draw a label over something that is not there.
 */
export interface Shown {
  /** Nowhere, at /status only, or as the front page as well. */
  at: 'off' | 'status' | 'root';
  sizes: boolean;
  system: boolean;
  traffic: boolean;
  plan: boolean;
  ip: boolean;
  server: boolean;
  nodes: boolean;
  wall: boolean;
}

export type Part = Exclude<keyof Shown, 'at'>;
export const PARTS: Part[] = ['sizes', 'system', 'traffic', 'plan', 'ip', 'server', 'nodes', 'wall'];

let visitor: Shown | null = null;

/** Set by the app before it draws anything: what a visitor is shown, or null for the admin. */
export function setVisitor(shown: Shown | null): void {
  visitor = shown;
}

export const isVisitor = (): boolean => visitor !== null;

/** Whether the one looking was sent this part. The admin is sent all of them. */
export const shows = (part: Part): boolean => visitor === null || visitor[part];

/** Where the pages' data is asked for. Visitors have their own copies of it, with less in them. */
export const dataPath = (path: string): string => (visitor ? path.replace(/^\/api\//, '/api/public/') : path);
