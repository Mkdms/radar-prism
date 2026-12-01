import uPlot from 'uplot';
import type { Build } from '../ui/Plot.tsx';
import { clock, countText, monthDay, rate } from './format.ts';
import { LIVE_WINDOW, hubNow } from './live.ts';
import { C, CHART_FONT, CI } from './theme.ts';

// Monotone curves: smooth, and they never overshoot below zero.
const curve = uPlot.paths.spline!();
const noPoints = { show: false } as const;

const liveRange = (): uPlot.Range.MinMax => {
  const now = hubNow() / 1000;
  return [now - LIVE_WINDOW, now];
};

// Colours are read when a chart is built, so a chart built after a theme change gets the new ones.
const timeAxis = (): uPlot.Axis => ({
  stroke: C.low,
  font: CHART_FONT,
  grid: { show: false },
  ticks: { show: false },
  gap: 10,
  size: 30,
  space: 88,
  values: (u, splits) => {
    const span = (u.scales.x?.max ?? 0) - (u.scales.x?.min ?? 0);
    return splits.map((s) => (span > 2 * 86400 ? monthDay(s) : clock(s, span <= 600)));
  },
});

/**
 * The room every chart on a server's page gives its value labels. It is the
 * same for all of them, whatever they count, so that their lines begin at one
 * edge down the page and charts above one another share their time axis.
 */
const AXIS = 84;

const valueAxis = (label: (v: number) => string, size: number): uPlot.Axis => ({
  stroke: C.low,
  font: CHART_FONT,
  grid: { stroke: C.grid, width: 1 },
  ticks: { show: false },
  gap: 12,
  size,
  space: 48,
  values: (_u, splits) => splits.map(label),
});

const cursor = (): uPlot.Cursor => ({
  y: false,
  drag: { x: false, y: false, setScale: false },
  points: { size: 7, width: 2, fill: C.ink },
});

const rateLabel = (v: number): string => {
  if (v === 0) return '0';
  const f = rate(Math.abs(v));
  return `${Number(f.value)} ${f.unit}`;
};

// The least the quieter direction gets, as a share of the busier one: a fifth of the chart's height.
const QUIET_SHARE = 0.25;

/**
 * Both directions on one scale, so their heights compare, with the zero line
 * placed by their peaks. A line fixed at the middle leaves half the chart
 * empty whenever one direction carries most of the traffic, which is the usual case.
 */
const mirrorRange = (min: number | null, max: number | null, least = 2048): uPlot.Range.MinMax => {
  const down = Math.max(max ?? 0, least);
  const up = Math.max(-(min ?? 0), least);
  return [-Math.max(up, down * QUIET_SHARE) * 1.18, Math.max(down, up * QUIET_SHARE) * 1.18];
};

const countLabel = (v: number): string => (v === 0 ? '0' : countText(Math.abs(v)));

/**
 * Two rates that go together, as a mirrored pair on a smaller chart: what the
 * disks read and wrote, or the packets in and out. The second series is
 * passed in negated. `unit` says whether they are bytes a second or a count a second.
 */
export function flowChart({ live = false, unit }: { live?: boolean; unit: 'bytes' | 'count' }): Build {
  const bytes = unit === 'bytes';
  return (width, height) => ({
    width,
    height,
    padding: [12, 28, 0, 0],
    legend: { show: false },
    cursor: cursor(),
    scales: {
      x: live ? { time: true, range: liveRange } : { time: true },
      y: { range: (_u, min, max) => mirrorRange(min, max, bytes ? 2048 : 10) },
    },
    axes: [timeAxis(), valueAxis(bytes ? rateLabel : countLabel, AXIS)],
    series: [
      {},
      { stroke: C.accent, width: 1.5, fill: C.accentFill, fillTo: 0, paths: curve, points: noPoints },
      { stroke: C.up, width: 1.5, fill: C.upFill, fillTo: 0, paths: curve, points: noPoints },
    ],
  });
}

/**
 * Bandwidth as a mirrored pair: download rises from the zero line, upload
 * hangs below it. The upload series is passed in negated.
 */
export function netChart({ live = false, bare = false, flip = false }: { live?: boolean; bare?: boolean; flip?: boolean } = {}): Build {
  // Flip: for a panel in the opposite theme, so the lines are drawn in that theme's colours.
  const palette = flip ? CI : C;
  return (width, height) => ({
    width,
    height,
    // Bare: no axes, padding or cursor, for the band at the top of the overview.
    padding: bare ? [0, 0, 0, 0] : [12, 28, 0, 0],
    legend: { show: false },
    cursor: bare ? { show: false } : cursor(),
    scales: {
      x: live ? { time: true, range: liveRange } : { time: true },
      y: { range: (_u, min, max) => mirrorRange(min, max) },
    },
    axes: bare ? [{ show: false }, { show: false }] : [timeAxis(), valueAxis(rateLabel, AXIS)],
    series: [
      {},
      { stroke: palette.accent, width: 1.5, fill: palette.accentFill, fillTo: 0, paths: curve, points: noPoints },
      { stroke: palette.up, width: 1.5, fill: palette.upFill, fillTo: 0, paths: curve, points: noPoints },
    ],
  });
}

/** One or two series on a fixed 0 to 100 percent scale. The second, if any, is a faint peak line. */
export function percentChart({ live = false, peak = false }: { live?: boolean; peak?: boolean } = {}): Build {
  return (width, height) => ({
    width,
    height,
    padding: [12, 28, 0, 0],
    legend: { show: false },
    cursor: cursor(),
    scales: {
      x: live ? { time: true, range: liveRange } : { time: true },
      y: { range: [0, 100] },
    },
    axes: [timeAxis(), { ...valueAxis((v) => `${v}%`, AXIS), splits: () => [0, 25, 50, 75, 100] }],
    series: [
      {},
      { stroke: C.hi, width: 1.5, fill: C.hiFill, fillTo: 0, paths: curve, points: noPoints },
      ...(peak ? [{ stroke: C.low, width: 1, dash: [2, 4], paths: curve, points: noPoints }] : []),
    ],
  });
}

/** One line per latency target: the first in the accent, the rest in steps of grey. */
export const latencyStrokes = (): { stroke: string; dash?: number[] }[] => [
  { stroke: C.accent },
  { stroke: C.hi },
  { stroke: C.low },
  { stroke: C.mid, dash: [3, 4] },
];

const latencyBuilds = new Map<string, Build>();

/** Latency in ms for up to four targets. The same count and mode give the same function, so charts are not rebuilt. */
export function latencyChart(count: number, live = false): Build {
  const key = `${count}:${live}`;
  let build = latencyBuilds.get(key);
  if (!build) {
    build = (width, height) => ({
      width,
      height,
      padding: [12, 28, 0, 0],
      legend: { show: false },
      cursor: cursor(),
      scales: {
        x: live ? { time: true, range: liveRange } : { time: true },
        y: { range: (_u, _min, max) => [0, Math.max(10, (max ?? 0) * 1.25)] },
      },
      axes: [timeAxis(), valueAxis((v) => `${Math.round(v)} ms`, AXIS)],
      series: [
        {},
        ...latencyStrokes().slice(0, count).map((s) => ({ ...s, width: 1.5, paths: curve, points: noPoints, spanGaps: false })),
      ],
    });
    latencyBuilds.set(key, build);
  }
  return build;
}
