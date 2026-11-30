/*
 * Which country an address is in, for a panel on its own server.
 *
 * On Cloudflare the network says where each agent connects from. Here the
 * panel looks the address up itself, in a table built into its image, so no
 * address is ever sent to anyone. The table comes from a public list of
 * address ranges and their countries (see scripts/build-selfhost.mjs), packed
 * small: what changes from one range to the next is only where it starts and
 * which country it is, so that is all that is kept.
 *
 *   "PGEO", version, number of countries, of IPv4 entries, of IPv6 entries   5 x u32
 *   the countries' two-letter codes, the first being "--" for no country     padded to 4 bytes
 *   where each IPv4 entry starts                                             u32 each
 *   where each IPv6 entry starts: the address's first 64 bits, in two halves u32 each, all the upper halves first
 *   each IPv4 entry's country, then each IPv6 entry's                        u8 each
 *
 * An entry runs until the next one starts. Numbers are little-endian, which is
 * also how every machine the panel runs on stores them, so the table is read in place.
 */

const MAGIC = 0x4f454750; // "PGEO"
const VERSION = 1;
const NONE = '--';

/** An IPv4 address as a number, or the first 64 bits of an IPv6 address as two halves. */
export type Address = { v4: number } | { hi: number; lo: number };

export function parseAddress(text: string): Address | null {
  const s = text.trim();
  const quad = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(s);
  if (quad) {
    const [a, b, c, d] = quad.slice(1).map(Number) as [number, number, number, number];
    return Math.max(a, b, c, d) > 255 ? null : { v4: ((a << 24) | (b << 16) | (c << 8) | d) >>> 0 };
  }

  let body = s.replace(/^\[|\]$/g, '').replace(/%.*$/, '');
  if (!body.includes(':') || !/^[0-9a-fA-F:.]+$/.test(body)) return null;
  // An IPv4 address written into the last 32 bits, as in ::ffff:192.0.2.1.
  const tail = body.slice(body.lastIndexOf(':') + 1);
  if (tail.includes('.')) {
    const inner = parseAddress(tail);
    if (!inner || !('v4' in inner)) return null;
    body = body.slice(0, body.lastIndexOf(':') + 1) + (inner.v4 >>> 16).toString(16) + ':' + (inner.v4 & 0xffff).toString(16);
  }
  const halves = body.split('::');
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(':') : [];
  const rest = halves[1] ? halves[1].split(':') : [];
  if (halves.length === 1 ? head.length !== 8 : head.length + rest.length > 7) return null;
  const groups = [...head, ...new Array<string>(8 - head.length - rest.length).fill('0'), ...rest].map((g) => (/^[0-9a-fA-F]{1,4}$/.test(g) ? parseInt(g, 16) : NaN));
  if (groups.some(Number.isNaN)) return null;
  const g = groups as [number, number, number, number, number, number, number, number];
  // IPv4 carried inside IPv6 is looked up as the IPv4 address it is.
  if (g[0] === 0 && g[1] === 0 && g[2] === 0 && g[3] === 0 && g[4] === 0 && g[5] === 0xffff) return { v4: ((g[6] << 16) | g[7]) >>> 0 };
  return { hi: ((g[0] << 16) | g[1]) >>> 0, lo: ((g[2] << 16) | g[3]) >>> 0 };
}

// Addresses set aside for private networks, this machine, documentation and the like: first address, bits that count.
// Lists of ranges are not to be trusted on these. The one used here files 192.168.0.0/16 under Australia.
const RESERVED_V4: [number, number][] = [
  [0x00000000, 8],
  [0x0a000000, 8],
  [0x64400000, 10],
  [0x7f000000, 8],
  [0xa9fe0000, 16],
  [0xac100000, 12],
  [0xc0000000, 24],
  [0xc0000200, 24],
  [0xc0a80000, 16],
  [0xc6120000, 15],
  [0xc6336400, 24],
  [0xcb007100, 24],
  [0xe0000000, 3],
];

/** Whether an address can belong to a machine on the internet at all. */
export function isPublic(a: Address): boolean {
  if ('v4' in a) return !RESERVED_V4.some(([first, bits]) => a.v4 >>> (32 - bits) === first >>> (32 - bits));
  // Everything handed out so far is in 2000::/3. 2001:db8::/32 is for documentation.
  return a.hi >>> 29 === 1 && a.hi !== 0x20010db8;
}

interface Table {
  codes: string[];
  v4: Uint32Array;
  v6hi: Uint32Array;
  v6lo: Uint32Array;
  v4code: Uint8Array;
  v6code: Uint8Array;
}

const opened = new WeakMap<ArrayBuffer, Table | null>();

function open(db: ArrayBuffer): Table | null {
  const known = opened.get(db);
  if (known !== undefined) return known;
  let table: Table | null = null;
  const head = db.byteLength >= 20 ? new Uint32Array(db, 0, 5) : null;
  if (head && head[0] === MAGIC && head[1] === VERSION) {
    const [, , nCodes, n4, n6] = head as unknown as [number, number, number, number, number];
    const at4 = 20 + Math.ceil((nCodes * 2) / 4) * 4;
    const atCodes = at4 + (n4 + 2 * n6) * 4;
    if (db.byteLength === atCodes + n4 + n6) {
      const letters = new Uint8Array(db, 20, nCodes * 2);
      table = {
        codes: Array.from({ length: nCodes }, (_, i) => String.fromCharCode(letters[i * 2]!, letters[i * 2 + 1]!)),
        v4: new Uint32Array(db, at4, n4),
        v6hi: new Uint32Array(db, at4 + n4 * 4, n6),
        v6lo: new Uint32Array(db, at4 + (n4 + n6) * 4, n6),
        v4code: new Uint8Array(db, atCodes, n4),
        v6code: new Uint8Array(db, atCodes + n4, n6),
      };
    }
  }
  opened.set(db, table);
  return table;
}

/** The last entry that starts at or before the address, or -1. */
function entry(count: number, startsAfter: (i: number) => boolean): number {
  let lo = 0;
  let hi = count;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (startsAfter(mid)) hi = mid;
    else lo = mid + 1;
  }
  return lo - 1;
}

/** The two-letter country an address is in, or null: not an address on the internet, not in the table, or no table. */
export function countryOf(db: ArrayBuffer | null | undefined, address: string): string | null {
  const table = db ? open(db) : null;
  const a = parseAddress(address);
  if (!table || !a || !isPublic(a)) return null;
  let code = 0;
  if ('v4' in a) {
    const i = entry(table.v4.length, (m) => table.v4[m]! > a.v4);
    if (i >= 0) code = table.v4code[i]!;
  } else {
    const i = entry(table.v6hi.length, (m) => table.v6hi[m]! > a.hi || (table.v6hi[m] === a.hi && table.v6lo[m]! > a.lo));
    if (i >= 0) code = table.v6code[i]!;
  }
  const country = table.codes[code];
  return country && country !== NONE ? country : null;
}

/** A range of addresses in one country. For IPv6, the bounds are the addresses' first 64 bits. */
export type Range = [start: bigint, end: bigint, country: string];

/**
 * Packs ranges into the table read above. The ranges must be in order and must
 * not overlap; one that starts inside the one before it is left out.
 */
export function packGeo(v4: Iterable<Range>, v6: Iterable<Range>): Uint8Array {
  const codes = [NONE];
  const index = (country: string): number => {
    if (!/^[A-Z]{2}$/.test(country)) throw new Error(`not a country code: ${country}`);
    const at = codes.indexOf(country);
    if (at >= 0) return at;
    if (codes.length === 256) throw new Error('more than 255 countries');
    return codes.push(country) - 1;
  };
  const entries = (ranges: Iterable<Range>, last: bigint): { starts: bigint[]; countries: number[] } => {
    const starts: bigint[] = [];
    const countries: number[] = [];
    const add = (at: bigint, country: number): void => {
      if (countries.at(-1) === country) return; // the same country carries on
      starts.push(at);
      countries.push(country);
    };
    let next = 0n; // the first address no range has covered yet
    for (const [start, end, country] of ranges) {
      if (start < next || end < start) continue;
      if (start > next) add(next, 0);
      add(start, index(country));
      next = end + 1n;
    }
    if (next <= last) add(next, 0);
    return { starts, countries };
  };
  const four = entries(v4, 0xffff_ffffn);
  const six = entries(v6, 0xffff_ffff_ffff_ffffn);

  const at4 = 20 + Math.ceil((codes.length * 2) / 4) * 4;
  const n4 = four.starts.length;
  const n6 = six.starts.length;
  const atCodes = at4 + (n4 + 2 * n6) * 4;
  const out = new Uint8Array(atCodes + n4 + n6);
  const view = new DataView(out.buffer);
  [MAGIC, VERSION, codes.length, n4, n6].forEach((n, i) => view.setUint32(i * 4, n, true));
  codes.forEach((c, i) => out.set([c.charCodeAt(0), c.charCodeAt(1)], 20 + i * 2));
  four.starts.forEach((s, i) => view.setUint32(at4 + i * 4, Number(s), true));
  six.starts.forEach((s, i) => {
    view.setUint32(at4 + (n4 + i) * 4, Number(s >> 32n), true);
    view.setUint32(at4 + (n4 + n6 + i) * 4, Number(s & 0xffff_ffffn), true);
  });
  out.set(four.countries, atCodes);
  out.set(six.countries, atCodes + n4);
  return out;
}
