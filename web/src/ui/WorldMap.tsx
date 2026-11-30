import { useEffect, useRef, useState } from 'react';
import { cx } from '../lib/format.ts';
import { LAND_COLS, LAND_ROWS, isLand, project } from '../lib/land.ts';
import { C } from '../lib/theme.ts';
import { type Draw, PixelCanvas, hash2 } from './pixels.tsx';

/** One marker on the map: every server that falls in the same cell shares it. */
export interface MapNode {
  key: string;
  /** The servers at this marker. */
  ids: string[];
  lat: number;
  lon: number;
  /** ok: reporting. alert: offline or near a limit. idle: never connected. */
  tone: 'ok' | 'alert' | 'idle';
  /** Their names, one per line. */
  label: string;
  /** Framed, to mark the selection. */
  active?: boolean;
  /** Time of the newest reading; a new value makes the marker ping once. */
  stamp?: number;
}

interface Frame {
  pitch: number;
  left: number;
  top: number;
}

/** The largest grid that shows the whole world inside the box, centred. */
function frameFor(width: number, height: number): Frame {
  const pitch = Math.min(width / LAND_COLS, height / LAND_ROWS);
  return { pitch, left: (width - pitch * LAND_COLS) / 2, top: (height - pitch * LAND_ROWS) / 2 };
}

const cellOf = (lat: number, lon: number): [number, number] => {
  const [fx, fy] = project(lat, lon);
  return [Math.min(LAND_COLS - 1, Math.floor(fx * LAND_COLS)), Math.min(LAND_ROWS - 1, Math.floor(fy * LAND_ROWS))];
};

/** The key of the map cell a coordinate falls in. Servers with the same key share one marker. */
export function cellKey(lat: number, lon: number): string {
  return cellOf(lat, lon).join(':');
}

const LAND: [col: number, row: number][] = [];
for (let r = 0; r < LAND_ROWS; r++) for (let c = 0; c < LAND_COLS; c++) if (isLand(c, r)) LAND.push([c, r]);

const TONE = { ok: 'text-accent', alert: 'text-alert', idle: 'text-low' } as const;

/**
 * The world as a grid of dots, with servers marked on it. The land is drawn on
 * a canvas; the markers are ordinary elements on top, so they can be focused,
 * clicked and read by a screen reader.
 */
export function WorldMap({ nodes, onPick, className }: { nodes: MapNode[]; onPick?: (node: MapNode) => void; className?: string }) {
  const box = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState<[number, number]>([0, 0]);

  useEffect(() => {
    const node = box.current;
    if (!node) return;
    const measure = (): void => setSize([node.clientWidth, node.clientHeight]);
    measure();
    const sizer = new ResizeObserver(measure);
    sizer.observe(node);
    return () => sizer.disconnect();
  }, []);

  const draw: Draw = (ctx, width, height, now) => {
    const frame = frameFor(width, height);
    const dot = Math.max(2, Math.round(frame.pitch * 0.46));
    const step = Math.floor(now / 400);
    ctx.fillStyle = `rgb(${C.land})`;
    for (let i = 0; i < LAND.length; i++) {
      const x = frame.left + (LAND[i]![0] + 0.5) * frame.pitch;
      const y = frame.top + (LAND[i]![1] + 0.5) * frame.pitch;
      // A few dots catch the light now and then, so the map is never quite still.
      ctx.globalAlpha = hash2(i, step) > 0.996 ? 0.45 : 0.2;
      ctx.fillRect(Math.round(x - dot / 2), Math.round(y - dot / 2), dot, dot);
    }
  };

  const frame = frameFor(size[0], size[1]);
  return (
    <div ref={box} className={cx('relative', className)}>
      <PixelCanvas draw={draw} fps={5} className="absolute inset-0 size-full" />
      {size[0] > 0 &&
        nodes.map((n) => {
          const [col, row] = cellOf(n.lat, n.lon);
          const side = 8 + Math.min(3, n.ids.length - 1) * 2;
          const gap = 10 - side / 2;
          const mark = (
            <>
              <span className="block bg-current" style={{ width: side, height: side }} />
              {n.active && <span className="absolute border border-current" style={{ inset: gap - 5 }} />}
              {n.stamp !== undefined && n.tone !== 'idle' && (
                <span key={n.stamp} className="node-ping absolute border border-current" style={{ inset: gap }} />
              )}
            </>
          );
          const shared = {
            title: n.label,
            style: { left: frame.left + (col + 0.5) * frame.pitch, top: frame.top + (row + 0.5) * frame.pitch },
            className: cx('absolute grid size-5 -translate-x-1/2 -translate-y-1/2 place-items-center', TONE[n.tone], n.active && 'z-10'),
          };
          return onPick ? (
            <button key={n.key} type="button" aria-label={n.label} aria-pressed={n.active} onClick={() => onPick(n)} {...shared}>
              {mark}
            </button>
          ) : (
            <span key={n.key} {...shared}>
              {mark}
            </span>
          );
        })}
    </div>
  );
}
