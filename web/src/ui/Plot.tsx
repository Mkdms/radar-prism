import { useEffect, useRef } from 'react';
import uPlot from 'uplot';
import { subscribe } from '../lib/live.ts';
import { useTheme } from '../lib/theme.ts';

export type Build = (width: number, height: number) => uPlot.Options;

/**
 * A uPlot chart that fills its container. Give it either `data`, or a `live`
 * source that is re-read whenever a reading arrives; live charts redraw
 * straight from the store, at most once per frame, without re-rendering React.
 * `build` must be a stable reference: changing it rebuilds the chart.
 */
export function Plot({
  build,
  data,
  live,
  onHover,
  className,
}: {
  build: Build;
  data?: uPlot.AlignedData;
  live?: () => uPlot.AlignedData;
  onHover?: (index: number | null) => void;
  className?: string;
}) {
  const host = useRef<HTMLDivElement>(null);
  const plot = useRef<uPlot | null>(null);
  // A chart keeps the colours it was built with, so it is built again when the theme changes.
  const theme = useTheme();
  const latest = useRef({ data, live, onHover });

  useEffect(() => {
    latest.current = { data, live, onHover };
  });

  useEffect(() => {
    const node = host.current;
    if (!node) return;
    const options = build(node.clientWidth || 600, node.clientHeight || 300);
    options.hooks = { ...options.hooks, setCursor: [(u) => latest.current.onHover?.(u.cursor.idx ?? null)] };
    const u = new uPlot(options, latest.current.live?.() ?? latest.current.data ?? [[]], node);
    plot.current = u;

    const sizer = new ResizeObserver(() => {
      if (node.clientWidth && node.clientHeight) u.setSize({ width: node.clientWidth, height: node.clientHeight });
    });
    sizer.observe(node);

    let frame = 0;
    const unsubscribe = subscribe(() => {
      if (frame || !latest.current.live) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        const source = latest.current.live;
        if (source) u.setData(source());
      });
    });

    return () => {
      unsubscribe();
      cancelAnimationFrame(frame);
      sizer.disconnect();
      u.destroy();
      plot.current = null;
    };
  }, [build, theme]);

  useEffect(() => {
    if (data) plot.current?.setData(data);
  }, [data]);

  return <div ref={host} className={className} />;
}
