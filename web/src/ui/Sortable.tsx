import { GripVertical } from 'lucide-react';
import { type KeyboardEvent, type MouseEvent, type PointerEvent, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { cx } from '../lib/format.ts';

/*
 * Putting the items of a list in another order by hand.
 *
 * An item is dragged by its handle, or moved with the arrow keys while the
 * handle has focus. It works on whatever the page lays the items out as: rows
 * under one another, or cards in a grid that wraps. Nothing is measured from
 * a model of the layout; an item goes where the pointer is over another
 * item's place, the list is drawn in the new order, and the page's own layout
 * says where everything now belongs. The items that had to make room slide
 * there from where they were.
 */

type Box = { left: number; top: number; width: number; height: number };

/** The app's short duration and its one easing curve. */
const SLIDE = 'transform 150ms cubic-bezier(0.5, 0, 0, 1)';
/** How near the top or bottom of the window the pointer makes the page scroll, and how fast. */
const EDGE = 96;
const SCROLL = 14;

const still = (): boolean => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/**
 * Where the layout puts an element, in the window, whatever transform is on
 * it at the moment: a dragged item has one, and so has an item on its way to
 * a new place, and neither may count as being where it is drawn.
 */
function box(el: HTMLElement): Box {
  const parent = el.offsetParent as HTMLElement | null;
  const origin = parent?.getBoundingClientRect();
  return {
    left: (origin?.left ?? 0) + (parent?.clientLeft ?? 0) + el.offsetLeft,
    top: (origin?.top ?? 0) + (parent?.clientTop ?? 0) + el.offsetTop,
    width: el.offsetWidth,
    height: el.offsetHeight,
  };
}

/** Lets an element slide to where it now belongs, and then leaves its style as it was found. */
function slide(el: HTMLElement): void {
  if (still()) {
    el.style.transition = '';
    el.style.transform = '';
    return;
  }
  el.style.transition = SLIDE;
  el.style.transform = '';
  el.addEventListener('transitionend', () => (el.style.transition = ''), { once: true });
}

interface Drag {
  id: string;
  /** Which pointer has hold of it: a second finger is not part of this. */
  pointer: number;
  /** Where the pointer is. */
  x: number;
  y: number;
  /** Where on the item it took hold. */
  grabX: number;
  grabY: number;
  /** The order when it took hold, to go back to. */
  start: string[];
  /** Stops listening for what the pointer does. */
  release: () => void;
}

export interface Handle {
  onPointerDown: (e: PointerEvent<HTMLElement>) => void;
  onKeyDown: (e: KeyboardEvent<HTMLElement>) => void;
  onClick: (e: MouseEvent<HTMLElement>) => void;
}

export interface Sortable {
  /** The ids in the order to draw them: the one given, or the one being dragged into. */
  order: string[];
  /** The item being dragged, if one is. */
  dragging: string | null;
  /** For the element of an item: the thing that moves. */
  item: (id: string) => (el: HTMLElement | null) => void;
  /** For the handle of an item: the thing that is pressed and dragged, or focused and moved with the arrow keys. */
  handle: (id: string) => Handle;
}

/**
 * `ids` is the list in its present order. `onDrop` is told the new order once
 * an item has been let go somewhere else, or moved a place with the keys, and
 * is expected to give that order back as `ids` at once: the list is drawn
 * from `ids` again from then on.
 */
export function useSortable(ids: string[], onDrop: (ids: string[]) => void): Sortable {
  const [moved, setMoved] = useState<string[] | null>(null);
  const [dragging, setDragging] = useState<string | null>(null);
  // An order being dragged into holds what is still in the list, and what has joined it since goes last.
  const order = moved ? [...moved.filter((id) => ids.includes(id)), ...ids.filter((id) => !moved.includes(id))] : ids;

  const nodes = useRef(new Map<string, HTMLElement>());
  /** Where the items were laid out just before the order changed. */
  const was = useRef(new Map<string, Box>());
  const drag = useRef<Drag | null>(null);
  const timer = useRef(0);
  const now = useRef({ order, onDrop });
  now.current = { order, onDrop };

  const remember = (): void => {
    was.current = new Map([...nodes.current].map(([id, el]) => [id, box(el)]));
  };

  /** Keeps the dragged item under the pointer, and gives it the place of the item the pointer is over. */
  const follow = useCallback((): void => {
    const d = drag.current;
    const el = d && nodes.current.get(d.id);
    if (!d || !el) return;
    const own = box(el);
    el.style.transform = `translate(${d.x - d.grabX - own.left}px, ${d.y - d.grabY - own.top}px)`;
    const { order } = now.current;
    for (const other of order) {
      const node = other === d.id ? undefined : nodes.current.get(other);
      if (!node) continue;
      const b = box(node);
      if (d.x < b.left || d.x >= b.left + b.width || d.y < b.top || d.y >= b.top + b.height) continue;
      // Taken out and put back at the other's index: past it when coming from before it, before it when coming from after.
      const next = order.filter((id) => id !== d.id);
      next.splice(order.indexOf(other), 0, d.id);
      remember();
      setMoved(next);
      return;
    }
  }, []);

  const stop = useCallback((keep: boolean): void => {
    const d = drag.current;
    if (!d) return;
    drag.current = null;
    d.release();
    window.clearInterval(timer.current);
    // The press that ends a drag is not a press on whatever it ends over: a row that opens a page, for one.
    const swallow = (e: globalThis.MouseEvent): void => {
      e.stopPropagation();
      e.preventDefault();
    };
    window.addEventListener('click', swallow, { capture: true, once: true });
    window.setTimeout(() => window.removeEventListener('click', swallow, true), 0);
    document.body.style.removeProperty('user-select');
    document.body.style.removeProperty('cursor');
    const el = nodes.current.get(d.id);
    if (el) slide(el);
    const { order, onDrop } = now.current;
    setDragging(null);
    if (keep) {
      if (order.join() !== d.start.join()) onDrop(order);
    } else {
      // The others go back where they were.
      remember();
    }
    setMoved(null);
  }, []);

  // After the order has changed: every item that the layout moved starts from where it was and slides to where it is.
  const key = order.join();
  useLayoutEffect(() => {
    const held = drag.current?.id;
    for (const [id, el] of nodes.current) {
      const from = id === held ? undefined : was.current.get(id);
      if (!from) continue;
      const to = box(el);
      if ((from.left === to.left && from.top === to.top) || still()) continue;
      el.style.transition = 'none';
      el.style.transform = `translate(${from.left - to.left}px, ${from.top - to.top}px)`;
      // Read back, so the browser takes this as the place to start from.
      void el.offsetWidth;
      slide(el);
    }
    was.current = new Map();
    follow();
  }, [key, follow]);

  // Escape puts everything back. The handle does not take focus when it is pressed, so the key is listened for on the window.
  useEffect(() => {
    if (!dragging) return;
    const onKey = (e: globalThis.KeyboardEvent): void => {
      if (e.key === 'Escape') stop(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [dragging, stop]);
  useEffect(() => () => stop(false), [stop]);

  const item = (id: string) => (el: HTMLElement | null) => {
    if (el) nodes.current.set(id, el);
    else nodes.current.delete(id);
  };

  const handle = (id: string): Handle => ({
    onPointerDown: (e) => {
      const el = nodes.current.get(id);
      if (e.button !== 0 || drag.current || !el) return;
      // No text is selected and no page is scrolled by what follows.
      e.preventDefault();
      // The pointer is followed from the window and not from the handle. As the list is drawn in each new order the
      // handle's element can be taken out of the page and put back, and an element that has been out of the page is
      // no longer told where the pointer goes, captured or not.
      const pointer = e.pointerId;
      const move = (ev: globalThis.PointerEvent): void => {
        const d = drag.current;
        if (!d || ev.pointerId !== pointer) return;
        d.x = ev.clientX;
        d.y = ev.clientY;
        follow();
      };
      const up = (ev: globalThis.PointerEvent): void => void (ev.pointerId === pointer && stop(true));
      const cancel = (ev: globalThis.PointerEvent): void => void (ev.pointerId === pointer && stop(false));
      window.addEventListener('pointermove', move);
      window.addEventListener('pointerup', up);
      window.addEventListener('pointercancel', cancel);
      const release = (): void => {
        window.removeEventListener('pointermove', move);
        window.removeEventListener('pointerup', up);
        window.removeEventListener('pointercancel', cancel);
      };
      const own = box(el);
      drag.current = { id, pointer, x: e.clientX, y: e.clientY, grabX: e.clientX - own.left, grabY: e.clientY - own.top, start: now.current.order, release };
      el.style.transition = 'none';
      document.body.style.userSelect = 'none';
      document.body.style.cursor = 'grabbing';
      setMoved(now.current.order);
      setDragging(id);
      // Held near the top or the bottom of the window, the page moves under the item.
      timer.current = window.setInterval(() => {
        const d = drag.current;
        if (!d) return;
        const by = d.y < EDGE ? -SCROLL : d.y > window.innerHeight - EDGE ? SCROLL : 0;
        if (!by) return;
        window.scrollBy(0, by);
        follow();
      }, 16);
    },
    onKeyDown: (e) => {
      const step = e.key === 'ArrowUp' || e.key === 'ArrowLeft' ? -1 : e.key === 'ArrowDown' || e.key === 'ArrowRight' ? 1 : 0;
      if (!step || drag.current) return;
      e.preventDefault();
      const { order, onDrop } = now.current;
      const from = order.indexOf(id);
      const to = from + step;
      if (to < 0 || to >= order.length) return;
      const next = order.filter((other) => other !== id);
      next.splice(to, 0, id);
      remember();
      onDrop(next);
    },
    // A press on the handle is not a press on what the handle sits in, a row that opens a page for one.
    onClick: (e) => e.stopPropagation(),
  });

  return { order, dragging, item, handle };
}

/**
 * The handle: six dots, large enough to see and to take hold of, quiet until
 * the item it moves is pointed at. Its size, where it sits and when it shows
 * are the caller's to say.
 */
export function Grip({ label, className, ...handle }: Handle & { label: string; className?: string }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      // The browser's own answer to a finger on this is to scroll the page, which is not what the finger means.
      style={{ touchAction: 'none' }}
      className={cx(
        'inline-flex cursor-grab items-center justify-center rounded-lg text-mid transition-[color,background-color,opacity] duration-150 ease-stack hover:bg-raised hover:text-hi focus-visible:bg-raised focus-visible:text-hi focus-visible:opacity-100 active:cursor-grabbing',
        className,
      )}
      {...handle}
    >
      <GripVertical size={24} strokeWidth={1.5} />
    </button>
  );
}
