import { useEffect, useRef } from 'react';

/*
 * Shared plumbing for the two canvases drawn dot by dot: the node map and the
 * picture on the sign-in screens. Both are stepped a few times a second
 * rather than animated smoothly.
 */

export type Draw = (ctx: CanvasRenderingContext2D, width: number, height: number, now: number) => void;

/**
 * A canvas that fills its box and calls `draw` at `fps` steps a second. It
 * stops while off screen or in a background tab, and for people who ask for
 * reduced motion it only refreshes once every two seconds. `draw` is read from
 * a ref, so it may close over fresh props without restarting the loop.
 */
export function PixelCanvas({ draw, fps, className }: { draw: Draw; fps: number; className?: string }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const drawRef = useRef(draw);

  useEffect(() => {
    drawRef.current = draw;
  });

  useEffect(() => {
    const canvas = ref.current;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx) return;

    let width = 0;
    let height = 0;
    const paint = (now: number): void => {
      if (width === 0 || height === 0) return;
      ctx.clearRect(0, 0, width, height);
      drawRef.current(ctx, width, height, now);
    };
    const resize = (): void => {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      width = canvas.clientWidth;
      height = canvas.clientHeight;
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      // Resizing a canvas clears it, so draw again at once instead of showing a blank until the next step.
      paint(performance.now());
    };
    resize();
    const sizer = new ResizeObserver(resize);
    sizer.observe(canvas);

    let visible = true;
    const watcher = new IntersectionObserver(([entry]) => (visible = entry?.isIntersecting ?? true));
    watcher.observe(canvas);

    const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const interval = still ? 2000 : 1000 / fps;
    let frame = 0;
    let last = -Infinity;
    const loop = (now: number): void => {
      frame = requestAnimationFrame(loop);
      if (!visible || document.hidden || now - last < interval) return;
      last = now;
      paint(now);
    };
    frame = requestAnimationFrame(loop);

    return () => {
      cancelAnimationFrame(frame);
      sizer.disconnect();
      watcher.disconnect();
    };
  }, [fps]);

  return <canvas ref={ref} className={className} aria-hidden="true" />;
}

/** A repeatable pseudo-random number in [0, 1) from two integers. */
export function hash2(a: number, b: number): number {
  let h = (Math.imul(a | 0, 374761393) + Math.imul(b | 0, 668265263)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}
