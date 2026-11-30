import assert from 'node:assert/strict';
import { test } from 'node:test';
import { countryOf, isPublic, packGeo, parseAddress } from '../src/geoip.ts';

const ip4 = (text) => BigInt(parseAddress(text).v4);
const ip6 = (text) => {
  const a = parseAddress(text);
  return (BigInt(a.hi) << 32n) | BigInt(a.lo);
};

// A small table with the cases that matter: neighbours, a gap, the same country twice in a row, the two ends,
// and a private network the list wrongly gives a country.
const table = packGeo(
  [
    [ip4('1.0.0.0'), ip4('1.0.0.255'), 'AU'],
    [ip4('1.0.1.0'), ip4('1.0.3.255'), 'CN'],
    [ip4('1.0.4.0'), ip4('1.0.7.255'), 'AU'],
    [ip4('8.8.8.0'), ip4('8.8.8.255'), 'US'],
    [ip4('8.8.9.0'), ip4('8.8.9.255'), 'US'],
    [ip4('192.168.0.0'), ip4('192.168.255.255'), 'AU'],
    [ip4('223.255.255.0'), ip4('223.255.255.255'), 'ZZ'],
  ],
  [
    [ip6('2001:200::'), ip6('2001:200:ffff:ffff::'), 'JP'],
    [ip6('2a01:4f8::'), ip6('2a01:4f9:ffff:ffff::'), 'DE'],
  ],
).buffer;

test('addresses are read in every way they are written', () => {
  assert.deepEqual(parseAddress('8.8.8.8'), { v4: 0x08080808 });
  assert.deepEqual(parseAddress(' 255.255.255.255 '), { v4: 0xffffffff });
  assert.deepEqual(parseAddress('2001:db8:1:2:3:4:5:6'), { hi: 0x20010db8, lo: 0x00010002 });
  assert.deepEqual(parseAddress('2001:db8::1'), { hi: 0x20010db8, lo: 0 });
  assert.deepEqual(parseAddress('::1'), { hi: 0, lo: 0 });
  assert.deepEqual(parseAddress('[2A01:4F8::1]'), { hi: 0x2a0104f8, lo: 0 });
  assert.deepEqual(parseAddress('fe80::1%eth0'), { hi: 0xfe800000, lo: 0 });
  // IPv4 carried in IPv6 is the IPv4 address.
  assert.deepEqual(parseAddress('::ffff:8.8.8.8'), { v4: 0x08080808 });
  assert.deepEqual(parseAddress('::ffff:808:808'), { v4: 0x08080808 });
});

test('what is not an address is refused', () => {
  for (const bad of ['', 'unknown', '256.1.1.1', '1.2.3', '1.2.3.4.5', '2001:db8', '1::2::3', '2001:db8:1:2:3:4:5:6:7', '1:2:3:4:5:6:7::8', 'g::1', '12345::1', '8.8.8.8, 1.1.1.1']) {
    assert.equal(parseAddress(bad), null, bad);
  }
});

test('an address is in the country of the range it falls in', () => {
  assert.equal(countryOf(table, '1.0.0.0'), 'AU');
  assert.equal(countryOf(table, '1.0.0.255'), 'AU');
  assert.equal(countryOf(table, '1.0.1.0'), 'CN');
  assert.equal(countryOf(table, '1.0.3.255'), 'CN');
  assert.equal(countryOf(table, '1.0.4.0'), 'AU');
  assert.equal(countryOf(table, '8.8.8.8'), 'US');
  assert.equal(countryOf(table, '8.8.9.255'), 'US');
  assert.equal(countryOf(table, '::ffff:8.8.8.8'), 'US');
  assert.equal(countryOf(table, '2001:200::1'), 'JP');
  assert.equal(countryOf(table, '2a01:4f8:c0c:1234::1'), 'DE');
  assert.equal(countryOf(table, '2a01:4f9:ffff:ffff:ffff:ffff:ffff:ffff'), 'DE');
});

test('the first and the last entry of the table are found too', () => {
  assert.equal(countryOf(table, '1.0.0.0'), 'AU');
  assert.equal(countryOf(table, '223.255.255.255'), 'ZZ');
});

test('private, local and documentation addresses are in no country, whatever the list says', () => {
  assert.equal(countryOf(table, '192.168.1.1'), null);
  for (const reserved of ['0.0.0.0', '10.1.2.3', '100.64.0.1', '127.0.0.1', '169.254.1.1', '172.16.0.1', '172.31.255.255', '192.0.2.1', '198.18.0.1', '198.51.100.7', '203.0.113.50', '224.0.0.1', '255.255.255.255', '::1', 'fe80::1', 'fd00::1', 'ff02::1', '2001:db8::1']) {
    assert.equal(isPublic(parseAddress(reserved)), false, reserved);
  }
  for (const real of ['1.0.0.0', '8.8.8.8', '100.63.255.255', '100.128.0.0', '172.15.255.255', '172.32.0.0', '192.167.255.255', '223.255.255.255', '2001:4860:4860::8888', '2a01:4f8::1', '3fff:ffff::1']) {
    assert.equal(isPublic(parseAddress(real)), true, real);
  }
});

test('an address between ranges, or outside them all, is in no country', () => {
  assert.equal(countryOf(table, '1.0.8.0'), null);
  assert.equal(countryOf(table, '8.8.7.255'), null);
  assert.equal(countryOf(table, '8.8.10.0'), null);
  assert.equal(countryOf(table, '223.255.254.255'), null);
  assert.equal(countryOf(table, '2001:1ff:ffff:ffff::1'), null);
  assert.equal(countryOf(table, '2001:201::1'), null);
  assert.equal(countryOf(table, '2a01:4fa::1'), null);
});

test('no table, a damaged table or no address gives no country and no error', () => {
  assert.equal(countryOf(undefined, '8.8.8.8'), null);
  assert.equal(countryOf(new ArrayBuffer(0), '8.8.8.8'), null);
  assert.equal(countryOf(new ArrayBuffer(64), '8.8.8.8'), null);
  assert.equal(countryOf(table.slice(0, table.byteLength - 1), '8.8.8.8'), null);
  assert.equal(countryOf(table, 'unknown'), null);
});

test('neighbouring ranges of one country are kept as one entry', () => {
  const twoRanges = packGeo([[ip4('8.8.8.0'), ip4('8.8.8.255'), 'US'], [ip4('8.8.9.0'), ip4('8.8.9.255'), 'US']], []);
  const oneRange = packGeo([[ip4('8.8.8.0'), ip4('8.8.9.255'), 'US']], []);
  assert.deepEqual(twoRanges, oneRange);
});

test('a range that starts inside the one before it is left out, and a bad country code is an error', () => {
  const t = packGeo([[ip4('1.0.0.0'), ip4('1.0.0.255'), 'AU'], [ip4('1.0.0.128'), ip4('1.0.1.255'), 'CN']], []).buffer;
  assert.equal(countryOf(t, '1.0.0.200'), 'AU');
  assert.equal(countryOf(t, '1.0.1.1'), null);
  assert.throws(() => packGeo([[0n, 1n, 'usa']], []));
});
