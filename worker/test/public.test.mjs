import assert from 'node:assert/strict';
import { test } from 'node:test';
import { COUNTRY_POINTS } from '../src/country-points.ts';
import { PUBLIC_OFF, maskAddress, mergePublic, pointForVisitors, publicFrom, sampleForVisitors, serverForVisitors } from '../src/public.ts';

const NOTHING = { ...PUBLIC_OFF, at: 'status' };
const ALL = { at: 'root', sizes: true, system: true, traffic: true, plan: true, ip: true, server: true, nodes: true, wall: true };

const server = {
  id: 'abcdef012345',
  name: 'db',
  group: 'production',
  lastSeen: 1796000000,
  online: true,
  host: { agent: '0.2.5', os: 'linux', platform: 'debian 12.8', kernel: '6.1.0-28-amd64', arch: 'amd64', virt: 'kvm', cpu: 'AMD EPYC 7543 32-Core Processor', cores: 4, boot: 1795000000 },
  geo: { lat: 35.69, lon: 139.75, country: 'JP', city: 'Tokyo', manual: true },
  plan: { cycleDay: 15, quota: 1e12, mode: 'sum', expires: '2027-03-15', renew: 12, note: 'card ending 4242' },
  usage: { rx: 5e10, tx: 2e10, since: 1795500000 },
  addr: '203.0.113.45',
};

const sample = {
  t: 1796000000000,
  cpu: 12.5,
  load: [0.4, 0.3, 0.2],
  memUsed: 4e9,
  memTotal: 8e9,
  swapUsed: 1e9,
  swapTotal: 2e9,
  diskUsed: 6e10,
  diskTotal: 1.6e11,
  rxRate: 1200,
  txRate: 800,
  rxTotal: 9e11,
  txTotal: 3e11,
  boot: 1795000000,
  procs: 140,
  tcp: 30,
  udp: 4,
  ping: [['a private target', 12]],
};

test('the setting used to be a yes or no for /status, and still reads that way', () => {
  assert.deepEqual(publicFrom(true), NOTHING);
  assert.deepEqual(publicFrom(false), PUBLIC_OFF);
  assert.deepEqual(publicFrom(undefined), PUBLIC_OFF);
  assert.deepEqual(publicFrom('root'), PUBLIC_OFF);
  // Only a plain true turns something on: a stray value does not open the page.
  assert.deepEqual(publicFrom({ at: 'root', sizes: 1, plan: 'yes', nodes: true, more: true }), { ...PUBLIC_OFF, at: 'root', nodes: true });
  assert.deepEqual(publicFrom({ at: 'everywhere' }), PUBLIC_OFF);
});

test('a change takes only what the page has, and leaves the rest as it was', () => {
  assert.deepEqual(mergePublic(NOTHING, { plan: true }), { ...NOTHING, plan: true });
  assert.deepEqual(mergePublic(ALL, { at: 'off' }), { ...ALL, at: 'off' });
  assert.equal(mergePublic(NOTHING, {}).at, 'status');
  for (const bad of [true, null, 'root', [], { at: 'everywhere' }, { sizes: 'yes' }, { wall: 1 }]) assert.throws(() => mergePublic(NOTHING, bad));
});

test('with nothing more shown, a visitor gets a name, a state, a country and the name of the system', () => {
  const v = serverForVisitors(server, NOTHING);
  assert.deepEqual(v, {
    id: 'abcdef012345',
    name: 'db',
    group: 'production',
    createdAt: 0,
    lastSeen: 1796000000,
    online: true,
    host: { agent: '', os: 'linux', platform: 'debian', kernel: '', arch: '', virt: '', cpu: '', cores: 0, boot: 1795000000 },
    geo: { lat: COUNTRY_POINTS.JP[0], lon: COUNTRY_POINTS.JP[1], country: 'JP', city: '', manual: false },
    plan: null,
    usage: null,
    addr: '',
  });
});

test('an address is shown only if asked for, and then only its first half', () => {
  assert.equal(maskAddress('203.0.113.45'), '203.0.*.*');
  assert.equal(maskAddress('2001:db8:12:34::1'), '2001:db8:*');
  assert.equal(maskAddress('2400:cb00::'), '2400:cb00:*');
  // Nothing is better than something that is not an address, or an address too short to hide in.
  for (const odd of ['', 'unknown', '1.2.3', '::1', 'fe80::']) assert.equal(maskAddress(odd), '', odd);
  assert.equal(serverForVisitors(server, { ...NOTHING, ip: true }).addr, '203.0.*.*');
  assert.equal(serverForVisitors(server, { ...ALL, ip: false }).addr, '');
  assert.ok(!JSON.stringify(serverForVisitors(server, ALL)).includes('113.45'));
});

test('each choice adds its own things and no others', () => {
  const only = (part) => serverForVisitors(server, { ...NOTHING, [part]: true });
  assert.equal(only('sizes').host.cores, 4);
  assert.equal(only('sizes').host.kernel, '');
  assert.equal(only('system').host.kernel, '6.1.0-28-amd64');
  assert.equal(only('system').host.platform, 'debian 12.8');
  assert.equal(only('system').host.cores, 0);
  assert.equal(only('system').plan, null);
  assert.equal(only('plan').plan.quota, 1e12);
  assert.deepEqual(only('plan').usage, server.usage);
  assert.equal(only('plan').host.kernel, '');
  // The pages a visitor may open change nothing about a server in the list.
  assert.equal(only('plan').plan.renew, 0, 'how long a server is rented for is not for visitors');
  for (const part of ['traffic', 'server', 'nodes', 'wall']) assert.deepEqual(only(part), serverForVisitors(server, NOTHING));
});

test('some things are never sent, whatever is shown', () => {
  const v = serverForVisitors(server, ALL);
  const sent = JSON.stringify([v, sampleForVisitors(sample, ALL)]);
  assert.equal(v.host.agent, '');
  assert.equal(v.plan.note, '');
  assert.equal(v.geo.city, '');
  assert.equal(v.geo.manual, false);
  assert.equal(v.createdAt, 0);
  assert.deepEqual([v.geo.lat, v.geo.lon], [...COUNTRY_POINTS.JP]);
  for (const secret of ['0.2.5', '4242', 'Tokyo', '35.69', '139.75', 'private target']) assert.ok(!sent.includes(secret), secret);
});

test('a server with no known country, system or plan is sent as that', () => {
  const bare = serverForVisitors({ ...server, host: null, geo: null, plan: null, usage: null }, ALL);
  assert.equal(bare.host, null);
  assert.equal(bare.geo, null);
  assert.equal(bare.plan, null);
  // A place with no country, or a country the map has no point for, is no place.
  assert.equal(serverForVisitors({ ...server, geo: { ...server.geo, country: '' } }, ALL).geo, null);
  assert.equal(serverForVisitors({ ...server, geo: { ...server.geo, country: 'ZZ' } }, ALL).geo, null);
});

test('without sizes a reading carries shares of a hundred, which cannot be turned back into amounts', () => {
  const v = sampleForVisitors(sample, NOTHING);
  assert.deepEqual(v, {
    t: sample.t,
    cpu: 12.5,
    load: [0.4, 0.3, 0.2],
    memUsed: 50,
    memTotal: 100,
    swapUsed: 50,
    swapTotal: 100,
    diskUsed: 37.5,
    diskTotal: 100,
    rxRate: 1200,
    txRate: 800,
    rxTotal: 0,
    txTotal: 0,
    boot: 1795000000,
    procs: 0,
    tcp: 0,
    udp: 0,
  });
  // No swap stays no swap, and a machine that reports no memory does not divide by nothing.
  assert.equal(sampleForVisitors({ ...sample, swapTotal: 0, swapUsed: 0 }, NOTHING).swapTotal, 0);
  assert.equal(sampleForVisitors({ ...sample, memTotal: 0 }, NOTHING).memUsed, 0);
});

test('a reading gains amounts, totals and counts as each is shown', () => {
  assert.equal(sampleForVisitors(sample, { ...NOTHING, sizes: true }).memTotal, 8e9);
  assert.equal(sampleForVisitors(sample, { ...NOTHING, sizes: true }).rxTotal, 0);
  assert.equal(sampleForVisitors(sample, { ...NOTHING, traffic: true }).rxTotal, 9e11);
  assert.equal(sampleForVisitors(sample, { ...NOTHING, traffic: true }).memTotal, 100);
  assert.equal(sampleForVisitors(sample, { ...NOTHING, system: true }).procs, 140);
  assert.equal(sampleForVisitors(sample, { ...NOTHING, system: true }).tcp, 30);
  assert.ok(!('ping' in sampleForVisitors(sample, ALL)));
});

test('disk and packet rates are speeds, and go to visitors as the network ones do', () => {
  const busy = { ...sample, io: [4096, 8192, 12, 30], pk: [120, 80] };
  assert.deepEqual(sampleForVisitors(busy, NOTHING).io, [4096, 8192, 12, 30]);
  assert.deepEqual(sampleForVisitors(busy, NOTHING).pk, [120, 80]);
  assert.ok(!('io' in sampleForVisitors(sample, ALL)) && !('pk' in sampleForVisitors(sample, ALL)));
  const point = { n: 30, c: 1, cx: 2, m: 4e9, s: 0, d: 0, l: 0, rx: 0, tx: 0, p: 1, tcp: 0, udp: 0, rt: 0, tt: 0, b: 0, io: [1, 2, 3, 4, 5, 6, 7, 8], pk: [9, 10, 11, 12] };
  assert.deepEqual(pointForVisitors(point, 8e9, NOTHING), { n: 30, c: 1, cx: 2, m: 50, rx: 0, tx: 0, io: [1, 2, 3, 4, 5, 6, 7, 8], pk: [9, 10, 11, 12] });
});

test('stored history is cut down to what the charts draw', () => {
  const point = { n: 30, c: 11.2, cx: 40, m: 4e9, s: 1e9, d: 6e10, l: 0.4, rx: 72000, tx: 48000, p: 140, tcp: 30, udp: 4, rt: 9e11, tt: 3e11, b: 1795000000, pg: [['a private target', 12, 30, 0]] };
  assert.deepEqual(pointForVisitors(point, 8e9, ALL), { n: 30, c: 11.2, cx: 40, m: 4e9, rx: 72000, tx: 48000 });
  assert.deepEqual(pointForVisitors(point, 8e9, NOTHING), { n: 30, c: 11.2, cx: 40, m: 50, rx: 72000, tx: 48000 });
  // Where the range of the period was kept, it goes along, memory under the same rule as the average.
  const ranged = { ...point, cn: 3, mn: 2e9, mx: 6e9, rxx: 9000, txx: 4000 };
  assert.deepEqual(pointForVisitors(ranged, 8e9, ALL), { n: 30, c: 11.2, cx: 40, cn: 3, m: 4e9, mn: 2e9, mx: 6e9, rx: 72000, tx: 48000, rxx: 9000, txx: 4000 });
  assert.deepEqual(pointForVisitors(ranged, 8e9, NOTHING), { n: 30, c: 11.2, cx: 40, cn: 3, m: 50, mn: 25, mx: 75, rx: 72000, tx: 48000, rxx: 9000, txx: 4000 });
  // The memory a server has is not known while it has never reported since the panel started.
  assert.equal(pointForVisitors(point, 0, NOTHING).m, 0);
});
