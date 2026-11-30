// Unit tests for the pure statistics code. Node runs the TypeScript source directly.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { addSample, mergeHours, parseGeo, parseHost, parseSample, toAcc, toPoint, trafficDelta } from '../src/metrics.ts';
import { regionName, serverTitle } from '../src/regions.ts';
import { clientKey } from '../src/util.ts';

const GB = 2 ** 30;
const reading = (over = {}) =>
  parseSample(
    {
      cpu: 10,
      load: [0.5, 0.4, 0.3],
      memUsed: 2 * GB,
      memTotal: 8 * GB,
      swapUsed: 0,
      swapTotal: GB,
      diskUsed: 20 * GB,
      diskTotal: 80 * GB,
      rxRate: 1000,
      txRate: 500,
      rxTotal: 1_000_000,
      txTotal: 500_000,
      boot: 1_700_000_000,
      procs: 120,
      tcp: 30,
      udp: 4,
      ...over,
    },
    1_800_000_000_000,
  );

test('parseSample keeps a normal reading and stamps it with the hub clock', () => {
  const s = reading({ cpu: 12.34, load: [1.234, 0, 0] });
  assert.equal(s.cpu, 12.3);
  assert.deepEqual(s.load, [1.23, 0, 0]);
  assert.equal(s.memUsed, 2 * GB);
  assert.equal(s.t, 1_800_000_000_000);
});

test('parseSample turns garbage into zeros and clamps impossible values', () => {
  const s = parseSample({ cpu: 'NaN', load: 'x', memUsed: -5, memTotal: Infinity, procs: {}, rxTotal: null }, 1);
  assert.deepEqual(
    { cpu: s.cpu, load: s.load, memUsed: s.memUsed, memTotal: s.memTotal, procs: s.procs, rxTotal: s.rxTotal },
    { cpu: 0, load: [0, 0, 0], memUsed: 0, memTotal: 0, procs: 0, rxTotal: 0 },
  );
  assert.equal(reading({ cpu: 450 }).cpu, 100);
  assert.equal(reading({ memUsed: 99 * GB }).memUsed, 8 * GB, 'used memory cannot exceed the total');
  assert.equal(reading({ diskUsed: 999 * GB }).diskUsed, 80 * GB);
});

test('parseHost bounds strings and strips control characters', () => {
  const h = parseHost({ platform: 'debian\u0000 12\n', cpu: 'x'.repeat(500), cores: 4, kernel: 42 });
  assert.equal(h.platform, 'debian 12');
  assert.equal(h.cpu.length, 96);
  assert.equal(h.cores, 4);
  assert.equal(h.kernel, '');
});

test('trafficDelta counts from running totals', () => {
  const prev = { rx: 1_000_000, tx: 500_000, boot: 1_700_000_000 };
  assert.deepEqual(trafficDelta(undefined, reading()), { rx: 0, tx: 0 }, 'first reading has nothing to compare to');
  assert.deepEqual(trafficDelta(prev, reading({ rxTotal: 1_004_000, txTotal: 500_700 })), { rx: 4000, tx: 700 });
  assert.deepEqual(
    trafficDelta(prev, reading({ rxTotal: 1_004_000, txTotal: 500_700, boot: 1_700_000_001 })),
    { rx: 4000, tx: 700 },
    'a boot time that wobbles by a second is the same boot',
  );
});

test('trafficDelta handles a reboot and a shrinking counter', () => {
  const prev = { rx: 9_000_000, tx: 8_000_000, boot: 1_700_000_000 };
  assert.deepEqual(
    trafficDelta(prev, reading({ rxTotal: 3000, txTotal: 2000, boot: 1_700_090_000 })),
    { rx: 3000, tx: 2000 },
    'after a reboot everything since boot is new traffic',
  );
  assert.deepEqual(
    trafficDelta(prev, reading({ rxTotal: 100, txTotal: 8_000_500 })),
    { rx: 0, tx: 0 },
    'same boot, counter went backwards: the interval is skipped, not counted as a huge jump',
  );
  assert.deepEqual(
    trafficDelta(prev, reading({ rxTotal: 9_004_000, txTotal: 8_000_700, boot: 1_700_000_045 })),
    { rx: 4000, tx: 700 },
    'a clock correction moves the boot time: the totals carry on, they are not counted a second time',
  );
});

test('a minute summary averages CPU, keeps the peak, sums traffic and takes the last gauges', () => {
  let acc;
  acc = addSample(acc, reading({ cpu: 10, memUsed: 2 * GB, rxTotal: 1000, txTotal: 100 }), { rx: 0, tx: 0 });
  acc = addSample(acc, reading({ cpu: 50, memUsed: 3 * GB, rxTotal: 5000, txTotal: 400 }), { rx: 4000, tx: 300 });
  acc = addSample(acc, reading({ cpu: 15, memUsed: 4 * GB, rxTotal: 6000, txTotal: 900 }), { rx: 1000, tx: 500 });
  const p = toPoint(acc);
  assert.equal(p.n, 3);
  assert.equal(p.c, 25);
  assert.equal(p.cx, 50);
  assert.equal(p.m, 4 * GB);
  assert.deepEqual([p.rx, p.tx], [5000, 800]);
  assert.deepEqual([p.rt, p.tt], [6000, 900]);
  assert.equal('cpuSum' in p, false);
});

test('a stored minute can be resumed without changing its average', () => {
  let acc = addSample(undefined, reading({ cpu: 20 }), { rx: 10, tx: 10 });
  acc = addSample(acc, reading({ cpu: 40 }), { rx: 10, tx: 10 });
  const resumed = addSample(toAcc(toPoint(acc)), reading({ cpu: 90 }), { rx: 5, tx: 5 });
  const p = toPoint(resumed);
  assert.equal(p.n, 3);
  assert.equal(p.c, 50);
  assert.equal(p.rx, 25);
});

test('mergeHours summarises each hour per server', () => {
  const point = (over) => ({ n: 30, c: 0, cx: 0, m: 0, s: 0, d: 0, l: 0, rx: 0, tx: 0, p: 0, tcp: 0, udp: 0, rt: 0, tt: 0, b: 1, ...over });
  const hour = 500_000;
  const rows = [
    { t: hour * 3600, data: JSON.stringify({ a: point({ n: 30, c: 10, cx: 20, m: 100, l: 1, rx: 1000, tx: 10, d: 5, rt: 1 }), b: point({ c: 80 }) }) },
    { t: hour * 3600 + 60, data: JSON.stringify({ a: point({ n: 10, c: 50, cx: 90, m: 300, l: 3, rx: 500, tx: 20, d: 7, rt: 2 }) }) },
    { t: (hour + 1) * 3600, data: JSON.stringify({ a: point({ n: 30, c: 5, cx: 6, m: 50, rx: 1, tx: 1, d: 9, rt: 3 }) }) },
  ];
  const out = mergeHours(rows);
  assert.deepEqual([...out.keys()], [hour, hour + 1]);
  const a = out.get(hour).a;
  assert.equal(a.n, 40);
  assert.equal(a.c, 20, 'CPU average is weighted by samples: (10*30 + 50*10) / 40');
  assert.equal(a.cx, 90);
  assert.equal(a.m, 200, 'memory is averaged over minutes');
  assert.equal(a.l, 2);
  assert.deepEqual([a.rx, a.tx], [1500, 30]);
  assert.deepEqual([a.d, a.rt], [7, 2], 'gauges and running totals take the last minute');
  assert.equal(out.get(hour).b.c, 80, 'a server seen in only one minute is still summarised');
  assert.equal(out.get(hour + 1).a.c, 5);
  assert.equal(out.get(hour + 1).b, undefined);
});

test('parseGeo keeps a city-level position and refuses nonsense', () => {
  assert.deepEqual(parseGeo({ lat: 35.6895, lon: 139.69171, country: 'jp', city: 'Tokyo' }, false), {
    lat: 35.69,
    lon: 139.69,
    country: 'JP',
    city: 'Tokyo',
    manual: false,
  });
  assert.equal(parseGeo({ lat: 51.5, lon: -0.12, country: 'Britain', city: 7 }, true)?.country, '', 'a country that is not a two-letter code is dropped');
  assert.equal(parseGeo({ lat: 51.5, lon: -0.12 }, true)?.manual, true);
  for (const bad of [null, 'x', {}, { lat: '35', lon: 139 }, { lat: 91, lon: 0 }, { lat: 0, lon: 181 }, { lat: 0, lon: 0 }, { lat: NaN, lon: 1 }]) {
    assert.equal(parseGeo(bad, false), null, JSON.stringify(bad));
  }
});

test('clientKey throttles IPv4 by address and IPv6 by /64', () => {
  const from = (ip) => clientKey(new Request('http://x/', { headers: { 'CF-Connecting-IP': ip } }));
  assert.equal(from('203.0.113.7'), '203.0.113.7');
  assert.equal(from('2001:db8:1:2:3:4:5:6'), '2001:db8:1:2::/64');
  assert.equal(from('2001:db8:1:2::9'), from('2001:db8:1:2:ffff::1'));
  assert.equal(from('2001:db8::1'), '2001:db8:0:0::/64');
  assert.notEqual(from('2001:db8:1:2::9'), from('2001:db8:1:3::9'));
});

test('latency probes are checked, averaged per minute and merged per hour', () => {
  const s = reading({ ping: [{ n: ' edge ', ms: 12.34 }, { n: 'edge', ms: 1 }, { n: 'far', ms: -1 }, { n: '', ms: 5 }, 'x', { n: 'slow', ms: 9e9 }, { n: 'fifth', ms: 1 }] });
  assert.deepEqual(s.ping, [['edge', 12.3], ['far', -1]], 'at most four entries are read; blanks and repeats are dropped');
  assert.equal(reading().ping, undefined, 'no targets, no field');
  assert.deepEqual(reading({ ping: [{ n: 'slow', ms: 9e9 }, { n: 'odd', ms: 'fast' }] }).ping, [['slow', 60000], ['odd', -1]]);

  const none = { rx: 0, tx: 0 };
  let acc = addSample(undefined, reading({ ping: [{ n: 'edge', ms: 10 }, { n: 'far', ms: -1 }] }), none);
  acc = addSample(acc, reading({ ping: [{ n: 'edge', ms: 15 }, { n: 'far', ms: 200 }] }), none);
  acc = addSample(acc, reading(), none);
  acc = addSample(acc, reading({ ping: [{ n: 'edge', ms: -1 }] }), none);
  const minute = toPoint(acc);
  assert.deepEqual(minute.pg, [['edge', 12.5, 2, 1], ['far', 200, 1, 1]]);
  assert.deepEqual(toPoint(toAcc(minute)).pg, minute.pg, 'a stored minute can be picked up again');
  assert.equal(toPoint(addSample(undefined, reading(), none)).pg, undefined);

  // A server that renames its targets every reading cannot grow the row.
  let noisy;
  for (let i = 0; i < 20; i++) noisy = addSample(noisy, reading({ ping: [{ n: 'target-' + i, ms: 1 }] }), none);
  assert.equal(toPoint(noisy).pg.length, 4);

  const second = toPoint(addSample(undefined, reading({ ping: [{ n: 'edge', ms: 30 }, { n: 'far', ms: -1 }] }), none));
  const quiet = toPoint(addSample(undefined, reading(), none));
  const hour = mergeHours([
    { t: 3600, data: JSON.stringify({ a: minute }) },
    { t: 3660, data: JSON.stringify({ a: second }) },
    { t: 3720, data: JSON.stringify({ a: quiet, b: quiet }) },
  ]).get(1);
  assert.deepEqual(hour.a.pg, [['edge', 18.3, 3, 1], ['far', 200, 1, 2]], 'averaged over answered probes: (12.5 * 2 + 30) / 3');
  assert.equal(hour.b.pg, undefined);
});

test('alerts name a server with its country in front, in the alert language', () => {
  assert.equal(serverTitle('数据库', 'JP', 'zh'), '日本 · 数据库');
  assert.equal(serverTitle('database', 'JP', 'en'), 'Japan · database');
  assert.equal(serverTitle('db', 'kr', 'ko'), '한국 · db');
  assert.equal(serverTitle('db', 'DE', 'ja'), 'ドイツ · db');
  // No country known, or a code that is not one: the name alone.
  assert.equal(serverTitle('数据库', '', 'zh'), '数据库');
  assert.equal(serverTitle('数据库', 'XX', 'zh'), '数据库');
  // A name that already starts with the country is not given it twice.
  assert.equal(serverTitle('日本 · 数据库', 'JP', 'zh'), '日本 · 数据库');
});

test('Hong Kong, Macao and Taiwan are named as parts of China in every language', () => {
  assert.deepEqual(['zh', 'en', 'ko', 'ja'].map((l) => regionName('HK', l)), ['中国香港', 'Hong Kong, China', '중국 홍콩', '中国香港']);
  assert.deepEqual(['zh', 'en', 'ko', 'ja'].map((l) => regionName('MO', l)), ['中国澳门', 'Macao, China', '중국 마카오', '中国マカオ']);
  assert.deepEqual(['zh', 'en', 'ko', 'ja'].map((l) => regionName('TW', l)), ['中国台湾', 'Taiwan, China', '중국 대만', '中国台湾']);
  assert.equal(serverTitle('中转', 'HK', 'zh'), '中国香港 · 中转');
});
