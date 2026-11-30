import { useRef } from 'react';
import { getTheme } from '../lib/theme.ts';
import { type Draw, PixelCanvas, hash2 } from './pixels.tsx';

/*
 * The picture on the sign-in screens, in isometric pixel art: the Radar Prism
 * building on its own block. The name runs along the top of its two street
 * fronts, one word on each. At night the windows come on one by one and the
 * street lamps throw pools of light; by day, in the light theme, the same
 * block stands under drifting clouds. It is drawn pixel by pixel into a small
 * buffer and scaled up without smoothing, and shows nothing about real servers.
 */

const W = 280;
const H = 210;
// Screen position of the world's origin, the back corner of the block.
const OX = 140;
const OY = 92;

/** A colour as the 32-bit value an ImageData buffer stores (little-endian RGBA). */
const hex = (rgb: number): number => 0xff000000 | ((rgb & 0xff) << 16) | (rgb & 0xff00) | ((rgb >> 16) & 0xff);

const NIGHT = {
  star: 0x8d90a8,
  moon: 0xe6e9f5,
  cloud: 0,
  cloudShade: 0,
  pave: 0x1d2036,
  paveSpeck: 0x23263f,
  road: 0x131524,
  roadLine: 0x4b5078,
  curb: 0x30345a,
  lawn: 0x17332f,
  lawnSpeck: 0x1f443c,
  earthL: 0x191b30,
  earthR: 0x111326,
  earthBand: 0x22254a,
  rim: 0x454a7c,
  wallL: 0x2e3256,
  wallR: 0x1f2240,
  ledge: 0x3d4270,
  roof: 0x3a3f6b,
  roofRim: 0x565c94,
  towerL: 0x363b66,
  towerR: 0x25294a,
  towerRoof: 0x444a7a,
  cap: 0x4d5388,
  signBack: 0x0b0c16,
  signOff: 0x22253e,
  signA: 0xf5f5f7,
  signB: 0x8fb0ff,
  glowA: 0x2b2c3a,
  glowB: 0x1b2444,
  winWarm: 0xffd98a,
  winCool: 0x9fd4ff,
  winOff: 0x14162a,
  sill: 0x191b33,
  door: 0xffcf7a,
  doorFrame: 0x14162a,
  spill: 0x3a3848,
  spillHot: 0x5b5560,
  skylight: 0x6f9be0,
  skylightDim: 0x3f5a94,
  metal: 0x6a70a0,
  metalDark: 0x31355a,
  dark: 0x0f1020,
  dish: 0xd5d8ea,
  dishBack: 0x74789a,
  beacon: 0xffb347,
  led: 0x8fb0ff,
  leaf: 0x2f6b58,
  leafLight: 0x41906f,
  leafDark: 0x1e4a40,
  trunk: 0x4a3a30,
  lamp: 0xffe2a0,
};

const DAY: typeof NIGHT = {
  star: 0,
  moon: 0,
  cloud: 0xe9edf6,
  cloudShade: 0xd6dcea,
  pave: 0xe3e6ef,
  paveSpeck: 0xd8dce8,
  road: 0xb4b9c9,
  roadLine: 0xf3f4f8,
  curb: 0xcdd1de,
  lawn: 0x9fd3a2,
  lawnSpeck: 0x8bc591,
  earthL: 0xa8adc1,
  earthR: 0x8f94aa,
  earthBand: 0xbdc2d3,
  rim: 0xf4f5f9,
  wallL: 0xdde2ef,
  wallR: 0xbcc3d8,
  ledge: 0xc3c9dc,
  roof: 0xebeef6,
  roofRim: 0xc2c8dc,
  towerL: 0xd0d7ea,
  towerR: 0xaeb7d0,
  towerRoof: 0xe2e6f1,
  cap: 0xb9c0d6,
  signBack: 0x20244a,
  signOff: 0x3a3f66,
  signA: 0xffffff,
  signB: 0x9dbaff,
  glowA: 0x20244a,
  glowB: 0x20244a,
  winWarm: 0x9dbdf0,
  winCool: 0x7ea4e4,
  winOff: 0x6f95d8,
  sill: 0xa9b1c9,
  door: 0x55699f,
  doorFrame: 0x8b93b0,
  spill: 0,
  spillHot: 0,
  skylight: 0x9dbdf0,
  skylightDim: 0x7ea4e4,
  metal: 0x9aa1ba,
  metalDark: 0x7d849f,
  dark: 0x5b6180,
  dish: 0xc9cfe0,
  dishBack: 0x8f97b3,
  beacon: 0xff9f43,
  led: 0x2c5fd6,
  leaf: 0x58b074,
  leafLight: 0x80cb93,
  leafDark: 0x3d8c5a,
  trunk: 0x8a6a50,
  lamp: 0xf4f5f9,
};

type Palette = typeof NIGHT;
const encode = (p: Palette): Palette => Object.fromEntries(Object.entries(p).map(([k, v]) => [k, v === 0 ? 0 : hex(v)])) as Palette;
const PALETTES = { dark: encode(NIGHT), light: encode(DAY) };

const BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5].map((v) => (v + 0.5) / 16);

// A 5 by 7 dot alphabet: just the letters of the name. Every stroke meets the
// next along a full edge. On a slanted wall each column sits half a dot lower
// or higher than the last, and dots that only touch at a corner come apart.
const GLYPHS: Record<string, number[]> = {
  R: [0b11110, 0b10011, 0b10001, 0b10011, 0b11110, 0b10011, 0b10001],
  A: [0b01110, 0b11011, 0b10001, 0b11111, 0b10001, 0b10001, 0b10001],
  D: [0b11110, 0b10011, 0b10001, 0b10001, 0b10001, 0b10011, 0b11110],
  P: [0b11110, 0b10011, 0b10001, 0b10011, 0b11110, 0b10000, 0b10000],
  I: [0b11111, 0b00100, 0b00100, 0b00100, 0b00100, 0b00100, 0b11111],
  S: [0b11111, 0b10000, 0b10000, 0b11111, 0b00001, 0b00001, 0b11111],
  M: [0b10001, 0b11011, 0b11111, 0b10101, 0b10001, 0b10001, 0b10001],
};

/**
 * Which letter of a five-letter word covers this pixel of its sign, or -1.
 * Each dot of a glyph is two pixels square; letters are ten wide with a gap of two.
 */
function letterAt(word: string, col: number, row: number): number {
  const c = col - 3;
  const r = row - 2;
  if (c < 0 || r < 0 || r >= 14) return -1;
  const letter = Math.floor(c / 12);
  if (letter > 4 || c % 12 >= 10) return -1;
  const glyph = GLYPHS[word[letter]!]!;
  return (glyph[r >> 1]! >> (4 - ((c % 12) >> 1))) & 1 ? letter : -1;
}

type Paint = (a: number, b: number) => number;

interface Box {
  x: number;
  y: number;
  z: number;
  w: number;
  d: number;
  h: number;
  /** Colour of the top at local (x, y), of the left face at (x, z) and of the right face at (y, z). 0 leaves a hole. */
  top: Paint;
  left: Paint;
  right: Paint;
}

const flat = (colour: number): Paint => () => colour;
/** A top face with a rim along its two front edges, the way light catches a roof. */
const rimmed = (w: number, d: number, colour: number, rim: number): Paint => (a, b) => (a > w - 0.5 || b > d - 0.5 ? rim : colour);

// Street lamps on the pavement, and the centres of the pools of light they throw.
const LAMPS: [number, number][] = [
  [16.5, 38.75],
  [27.5, 38.75],
];

export function IsoScene({ className }: { className?: string }) {
  const buffer = useRef<{ canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D; image: ImageData; px: Uint32Array } | null>(null);
  const born = useRef(0);

  const draw: Draw = (ctx, width, height, now) => {
    if (!buffer.current) {
      const canvas = document.createElement('canvas');
      canvas.width = W;
      canvas.height = H;
      const bctx = canvas.getContext('2d');
      if (!bctx) return;
      const image = bctx.createImageData(W, H);
      buffer.current = { canvas, ctx: bctx, image, px: new Uint32Array(image.data.buffer) };
    }
    if (!born.current) born.current = now;
    const { canvas, ctx: bctx, image, px } = buffer.current;
    px.fill(0);

    const night = getTheme() === 'dark';
    const P = PALETTES[night ? 'dark' : 'light'];
    const step = Math.floor(now / 100);
    const age = now - born.current;
    /** At night the lights come on one after another when the scene first appears. By day everything is simply there. */
    const on = (order: number): boolean => !night || age > 300 + order * 90;

    const set = (x: number, y: number, colour: number): void => {
      if (colour !== 0 && x >= 0 && y >= 0 && x < W && y < H) px[y * W + x] = colour;
    };
    const at = (x: number, y: number, z: number): [number, number] => [Math.round(OX + 2 * (x - y)), Math.round(OY + x + y - 2 * z)];

    /** Draws a box by asking, for each pixel it might cover, which point of which face lies under it. */
    const box = (b: Box): void => {
      const x1 = b.x + b.w;
      const y1 = b.y + b.d;
      const z1 = b.z + b.h;
      const minX = OX + 2 * (b.x - y1);
      const maxX = OX + 2 * (x1 - b.y);
      const minY = OY + b.x + b.y - 2 * z1;
      const maxY = OY + x1 + y1 - 2 * b.z;
      for (let py = Math.floor(minY); py <= maxY; py++) {
        for (let pxl = Math.floor(minX); pxl <= maxX; pxl++) {
          const u = (pxl + 0.5 - OX) / 2;
          const v = py + 0.5 - OY;
          // Top: x - y = u and x + y = v + 2z.
          let x = (v + 2 * z1 + u) / 2;
          let y = (v + 2 * z1 - u) / 2;
          if (x >= b.x && x < x1 && y >= b.y && y < y1) {
            set(pxl, py, b.top(x - b.x, y - b.y));
            continue;
          }
          // Left face, on the plane y = y1.
          x = u + y1;
          let z = (x + y1 - v) / 2;
          if (x >= b.x && x < x1 && z >= b.z && z < z1) {
            set(pxl, py, b.left(x - b.x, z - b.z));
            continue;
          }
          // Right face, on the plane x = x1.
          y = x1 - u;
          z = (x1 + y - v) / 2;
          if (y >= b.y && y < y1 && z >= b.z && z < z1) set(pxl, py, b.right(y - b.y, z - b.z));
        }
      }
    };

    /** A lit window's colour: mostly warm, some the cold light of a screen. A few go dark and come back, slowly. */
    const windowLight = (seed: number, order: number): number => {
      if (!night) return [P.winWarm, P.winCool, P.winOff][seed % 3]!;
      if (!on(order) || hash2(seed, 7) < 0.3) return P.winOff;
      if (hash2(seed, step >> 6) > 0.93) return P.winOff;
      return hash2(seed, 3) > 0.78 ? P.winCool : P.winWarm;
    };

    // ------------------------------------------------------------- sky
    if (night) {
      for (let i = 0; i < 54; i++) {
        const sx = Math.floor(hash2(i, 11) * W);
        const sy = Math.floor(hash2(i, 29) * 120);
        if (hash2(i, step >> 3) > 0.22) set(sx, sy, P.star);
      }
      for (let y = 0; y < 9; y++) {
        for (let x = 0; x < 9; x++) {
          const lit = (x - 4) ** 2 + (y - 4) ** 2 < 17;
          const cut = (x - 6.2) ** 2 + (y - 2.8) ** 2 < 13;
          if (lit && !cut) set(238 + x, 22 + y, P.moon);
        }
      }
    } else {
      // Three clouds drift across, each a few overlapping humps with a shaded underside.
      const clouds: [number, number, number][] = [
        [30, 34, 1],
        [170, 20, 1.3],
        [260, 58, 0.8],
      ];
      for (const [x0, y0, size] of clouds) {
        const cx = ((x0 + now / 900) % (W + 60)) - 30;
        for (let y = -7; y <= 4; y++) {
          for (let x = -18; x <= 18; x++) {
            const inside =
              (x / (16 * size)) ** 2 + ((y - 1) / (3.5 * size)) ** 2 < 1 ||
              ((x + 6 * size) / (7 * size)) ** 2 + ((y + 2) / (4.5 * size)) ** 2 < 1 ||
              ((x - 5 * size) / (8 * size)) ** 2 + ((y + 3) / (5 * size)) ** 2 < 1;
            if (inside && y <= 3) set(Math.round(cx + x), y0 + y, y >= 2 ? P.cloudShade : P.cloud);
          }
        }
      }
    }

    // ----------------------------------------------------------- block
    box({
      x: 0,
      y: 0,
      z: -5,
      w: 46,
      d: 46,
      h: 5,
      top: (a, b) => {
        if (a > 45.5 || b > 45.5) return P.rim;
        let colour: number;
        if (b >= 40 && b < 45) {
          // The street, with a broken line down its middle.
          colour = b >= 42.25 && b < 42.75 && Math.floor(a / 3) % 2 === 0 ? P.roadLine : P.road;
        } else if (b >= 39.5 && b < 40) colour = P.curb;
        else if (a >= 38.75 && b < 38) {
          // The lawn beside the building, with a paved path to its side door.
          const path = b >= 26 && b < 28.5;
          colour = path ? P.pave : (Math.floor(a * 2) * 7 + Math.floor(b * 2) * 13) % 9 === 0 ? P.lawnSpeck : P.lawn;
        } else colour = (Math.floor(a) * 7 + Math.floor(b) * 13) % 11 === 0 ? P.paveSpeck : P.pave;
        if (!night) return colour;
        // Light on the ground: from the doorway, and under each lamp. Ordered dither, so it thins out evenly.
        const pxKey = (Math.floor(a * 2) & 3) + ((Math.floor(b * 2) & 3) << 2);
        if (on(2) && a > 20 && a < 24 && b >= 38 && b < 40.5) {
          if (b < 38.75) return P.spillHot;
          if (BAYER[pxKey]! < 0.8 - (b - 38.75) * 0.4) return P.spill;
        }
        for (let i = 0; i < LAMPS.length; i++) {
          const d = Math.hypot(a - LAMPS[i]![0], b - LAMPS[i]![1] - 1.5);
          if (d >= 3.4 || !on(3 + i)) continue;
          if (d < 1) return P.spillHot;
          if (BAYER[pxKey]! < 0.85 * (1 - (d - 1) / 2.4)) return P.spill;
        }
        return colour;
      },
      left: (a, b) => (b > 4.5 ? P.rim : b > 2 && b < 2.5 ? P.earthBand : (Math.floor(a) * 5 + Math.floor(b * 2) * 3) % 13 === 0 ? P.earthBand : P.earthL),
      right: (a, b) => (b > 4.5 ? P.rim : b > 2 && b < 2.5 ? P.earthL : (Math.floor(a) * 5 + Math.floor(b * 2) * 3) % 13 === 0 ? P.earthL : P.earthR),
    });

    // -------------------------------------------------------- building
    /** One street front: the name along the top, the ground floor below it. `col` and `row` are pixels from the top left. */
    const front = (word: string, lit: number, glow: number, first: number, wall: number, ground: (col: number, row: number) => number): Paint => {
      return (a, b) => {
        const col = Math.floor(a * 2);
        const row = Math.floor((16 - b) * 2);
        if (row < 18) {
          const letter = letterAt(word, col, row);
          const shines = (l: number): boolean => on(first + l * 3) && !(night && hash2(first + l, step >> 2) > 0.985);
          if (letter >= 0) return shines(letter) ? lit : P.signOff;
          if (night) {
            // A faint halo one pixel around every tube that is lit.
            for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
              const near = letterAt(word, col + dx, row + dy);
              if (near >= 0 && shines(near)) return glow;
            }
          }
          return P.signBack;
        }
        if (row === 18) return P.ledge;
        return ground(col, row) || wall;
      };
    };

    const radarFront = front('RADAR', P.signA, P.glowA, 30, P.wallL, (col, row) => {
      // The entrance: two glass leaves in a frame.
      if (col >= 28 && col < 36 && row >= 21) {
        if (col === 28 || col === 35 || row === 21) return P.doorFrame;
        if (col === 31 || col === 32) return P.doorFrame;
        return on(2) ? P.door : P.winOff;
      }
      const bay = [6, 16, 40, 50].findIndex((c) => col >= c && col < c + 8);
      if (bay >= 0 && row >= 22 && row < 28) return night ? (on(4 + bay) ? P.winWarm : P.winOff) : windowLight(100 + bay, 0);
      if (bay >= 0 && row === 28) return P.sill;
      return 0;
    });
    const prismFront = front('PRISM', P.signB, P.glowB, 46, P.wallR, (col, row) => {
      // A loading bay with a rolled shutter, then the side door and two windows.
      if (col >= 6 && col < 22 && row >= 20) return row === 20 || col === 6 || col === 21 ? P.doorFrame : row % 2 ? P.metalDark : P.dark;
      if (col >= 40 && col < 45 && row >= 22) return col === 40 || col === 44 || row === 22 ? P.doorFrame : on(6) ? P.door : P.winOff;
      const bay = [27, 50].findIndex((c) => col >= c && col < c + 8);
      if (bay >= 0 && row >= 22 && row < 28) return windowLight(120 + bay, 8 + bay);
      if (bay >= 0 && row === 28) return P.sill;
      return 0;
    });
    box({
      x: 6,
      y: 6,
      z: 0,
      w: 32,
      d: 32,
      h: 16,
      top: (a, b) => {
        if (a > 31.5 || b > 31.5) return P.roofRim;
        // A skylight over the hall: panes in a frame, lit from below at night.
        if (a >= 19 && a < 28 && b >= 19 && b < 28) {
          if ((a - 19) % 3 < 0.5 || (b - 19) % 3 < 0.5) return P.metalDark;
          return on(8) && hash2(Math.floor((a - 19) / 3), Math.floor((b - 19) / 3) + (step >> 5)) > 0.25 ? P.skylight : P.skylightDim;
        }
        return P.roof;
      },
      left: radarFront,
      // On this front the pixels run the other way: the street corner is at its left edge.
      right: (a, b) => prismFront(32 - a - 0.001, b),
    });

    // The tower: six floors of offices over the back corner.
    const floors = (face: number, wall: number): Paint => (a, b) => {
      const col = Math.floor(a * 2);
      const row = Math.floor((26 - b) * 2);
      if (row < 3) return P.cap;
      const c = col - 2;
      const r = row - 5;
      if (c < 0 || r < 0 || c % 6 >= 4 || c >= 30) return wall;
      const within = r % 8;
      if (within === 5) return P.sill;
      if (within > 5) return wall;
      const floor = Math.floor(r / 8);
      return windowLight(face * 1000 + floor * 10 + Math.floor(c / 6), 10 + (5 - floor) * 3 + Math.floor(c / 6));
    };
    const towerSide = floors(2, P.towerR);
    box({
      x: 6,
      y: 6,
      z: 16,
      w: 16,
      d: 16,
      h: 26,
      top: rimmed(16, 16, P.towerRoof, P.roofRim),
      left: floors(1, P.towerL),
      right: (a, b) => towerSide(16 - a - 0.001, b),
    });
    // On the tower's roof: a plant room, and a mast with a beacon.
    box({ x: 13, y: 12, z: 42, w: 6, d: 6, h: 3, top: rimmed(6, 6, P.metal, P.roofRim), left: (a) => (a > 1 && a < 5 && Math.floor(a * 2) % 2 ? P.dark : P.metalDark), right: flat(P.dark) });
    box({ x: 9, y: 9, z: 42, w: 1, d: 1, h: 9, top: flat(P.metal), left: flat(P.metal), right: flat(P.metalDark) });
    const [mx, my] = at(9.5, 9.5, 51);
    if (step % 14 < 7) set(mx, my - 1, P.beacon);

    // On the main roof: two cooling units whose fans turn, and the dish.
    for (const x of [9, 15]) {
      box({
        x,
        y: 27,
        z: 16,
        w: 4.5,
        d: 4.5,
        h: 2.5,
        top: (a, b) => {
          const r = Math.hypot(a - 2.25, b - 2.25);
          if (r > 1.9) return P.metal;
          if (r > 1.5) return P.dark;
          const blade = Math.floor(((Math.atan2(b - 2.25, a - 2.25) + step * 0.9 + x) / Math.PI) * 2);
          return blade % 2 ? P.metalDark : P.dishBack;
        },
        left: (_a, b) => (Math.floor(b * 2) % 2 ? P.metalDark : P.dark),
        right: flat(P.dark),
      });
    }
    box({ x: 29.5, y: 11.5, z: 16, w: 1, d: 1, h: 6, top: flat(P.metal), left: flat(P.metal), right: flat(P.metalDark) });
    const [dx, dy] = at(30, 12, 25);
    const turn = (step / 30) * Math.PI * 2;
    const facing = Math.cos(turn);
    const rx = Math.max(1, Math.round(Math.abs(facing) * 6));
    for (let y = -5; y <= 5; y++) {
      for (let x = -rx; x <= rx; x++) {
        const d = (x / rx) ** 2 + (y / 5) ** 2;
        if (d > 1) continue;
        // Seen from the front the dish is bright with a darker bowl; from behind it is a dull shell.
        set(dx + x, dy + y, facing > 0 ? (d > 0.6 ? P.dish : P.dishBack) : d > 0.6 ? P.dishBack : P.metalDark);
      }
    }
    set(dx, dy + 6, P.metal);

    // ---------------------------------------------------------- street
    const tree = (wx: number, wy: number, size: number): void => {
      const [bx, by] = at(wx, wy, 0);
      for (let i = 0; i < 4; i++) set(bx, by - i, P.trunk);
      const r = 4.4 + size;
      const cy = by - 4 - Math.round(r);
      for (let y = -7; y <= 7; y++) {
        for (let x = -7; x <= 7; x++) {
          if (Math.hypot(x, y * 1.08) > r) continue;
          // Lit from the upper left; the far side is in shade. The boundaries are dithered.
          const shade = (x + y * 1.2) / r + (((x + y) & 1) ? 0.12 : -0.12);
          set(bx + x, cy + y, shade < -0.5 ? P.leafLight : shade > 0.55 ? P.leafDark : P.leaf);
        }
      }
    };

    // Beside the building: three trees on the lawn and a cabinet with a status light.
    tree(42.5, 9, 0.4);
    box({ x: 41, y: 15, z: 0, w: 3, d: 3, h: 3.5, top: rimmed(3, 3, P.metal, P.roofRim), left: (a, b) => (a > 1 && a < 2 && b > 2 && b < 3 && step % 10 < 6 ? P.led : P.metalDark), right: flat(P.dark) });
    tree(42.5, 21.5, 0);
    tree(42.5, 33.5, 0.8);

    // Along the pavement: trees, and the two lamps either side of the entrance.
    tree(3.5, 38.75, 0.6);
    tree(10.5, 38.75, 0);
    LAMPS.forEach(([lx, ly], i) => {
      const [bx, by] = at(lx, ly, 0);
      for (let k = 0; k < 11; k++) set(bx, by - k, P.metal);
      set(bx - 1, by - 11, P.metal);
      set(bx - 2, by - 11, P.metal);
      set(bx - 3, by - 10, P.metal);
      set(bx - 3, by - 9, night && on(3 + i) ? P.lamp : P.metalDark);
    });
    tree(33.5, 38.75, 0.3);
    tree(41.5, 38.75, 0.9);

    bctx.putImageData(image, 0, 0);
    const scale = Math.max(1, Math.floor(Math.min(width / W, height / H)));
    ctx.imageSmoothingEnabled = false;
    ctx.globalAlpha = 1;
    ctx.drawImage(canvas, Math.round((width - W * scale) / 2), Math.round((height - H * scale) / 2), W * scale, H * scale);
  };

  return <PixelCanvas draw={draw} fps={10} className={className} />;
}
