// Unit tests for the pure parts of the admin area: traffic plans, settings and alert channels.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { counted, cycleDayOf, cycleStart, daysUntil, isTerm, parsePlan, renewedDate, safeZone } from '../src/billing.ts';
import { WORDING, bytesText, webhookUrl } from '../src/notify.ts';
import { DEFAULTS, mergeSettings, visible, withDefaults } from '../src/settings.ts';

const at = (iso) => Math.floor(Date.parse(iso) / 1000);
const iso = (sec) => new Date(sec * 1000).toISOString();

test('parsePlan fills in what is left out and refuses nonsense', () => {
  assert.deepEqual(parsePlan({}), { cycleDay: 0, quota: 0, mode: 'sum', expires: '', renew: 0, note: '' });
  assert.deepEqual(parsePlan({ cycleDay: 15, quota: 5e11, mode: 'max', expires: '2027-02-28', renew: 12, note: '  yearly  ' }), {
    cycleDay: 15,
    quota: 5e11,
    mode: 'max',
    expires: '2027-02-28',
    renew: 12,
    note: 'yearly',
  });
  for (const bad of [null, 'x', { cycleDay: 32 }, { cycleDay: 1.5 }, { quota: -1 }, { mode: 'both' }, { expires: '2027-02-30' }, { expires: 'soon' }, { renew: 1.5 }, { renew: '12' }, { renew: -1 }, { renew: 121 }]) {
    assert.equal(parsePlan(bad), null, JSON.stringify(bad));
  }
});

test('a term is a whole number of months, up to ten years', () => {
  for (const months of [1, 4, 12, 120]) {
    assert.equal(isTerm(months), true, String(months));
    assert.equal(parsePlan({ expires: '2027-02-28', renew: months }).renew, months);
  }
  for (const not of [0, -1, 1.5, 121, '12', null, undefined, NaN]) assert.equal(isTerm(not), false, String(not));
  // No term at all is a plan nobody has renewed through the panel yet.
  assert.equal(parsePlan({ expires: '2027-02-28', renew: 0 }).renew, 0);
});

test('a renewal moves the date on by the term, to the same day or the last one of a shorter month', () => {
  assert.equal(renewedDate('2026-12-05', 4), '2027-04-05');
  assert.equal(renewedDate('2026-10-31', 4), '2027-02-28');
  assert.equal(renewedDate('2026-12-05', 1), '2027-01-05');
  assert.equal(renewedDate('2026-12-05', 12), '2027-12-05');
  assert.equal(renewedDate('2026-11-30', 3), '2027-02-28');
  assert.equal(renewedDate('2027-01-31', 1), '2027-02-28');
  assert.equal(renewedDate('2028-01-31', 1), '2028-02-29');
  assert.equal(renewedDate('2026-06-15', 36), '2029-06-15');
  // A server paid for late still counts from the date it was due, not from today.
  assert.equal(renewedDate('2025-03-10', 6), '2025-09-10');
});

test('cycleStart finds the last reset day, in the panel time zone', () => {
  const now = at('2026-11-29T12:00:00Z');
  assert.equal(iso(cycleStart(now, 15, 'UTC')), '2026-11-15T00:00:00.000Z');
  assert.equal(iso(cycleStart(now, 29, 'UTC')), '2026-11-29T00:00:00.000Z', 'the reset day itself starts a new cycle');
  assert.equal(iso(cycleStart(now, 30, 'UTC')), '2026-10-30T00:00:00.000Z', 'before the reset day, the cycle began last month');
  assert.equal(iso(cycleStart(at('2026-01-10T00:00:00Z'), 20, 'UTC')), '2025-12-20T00:00:00.000Z', 'across the new year');
  // 17:00 UTC on the 30th is already 01:00 on the 1st in Shanghai, where midnight is 16:00 UTC.
  assert.equal(iso(cycleStart(at('2026-11-30T17:00:00Z'), 1, 'Asia/Shanghai')), '2026-11-30T16:00:00.000Z');
});

test('cycleStart moves a reset day past the end of a short month to its last day', () => {
  assert.equal(iso(cycleStart(at('2026-11-30T12:00:00Z'), 31, 'UTC')), '2026-11-30T00:00:00.000Z', 'November has 30 days');
  assert.equal(iso(cycleStart(at('2027-03-05T12:00:00Z'), 31, 'UTC')), '2027-02-28T00:00:00.000Z', 'February has 28');
});

test('counted applies the plan counting rule', () => {
  assert.equal(counted('sum', 30, 12), 42);
  assert.equal(counted('max', 30, 12), 30);
  assert.equal(counted('down', 30, 12), 30);
  assert.equal(counted('up', 30, 12), 12);
});

test('daysUntil counts calendar days in the zone', () => {
  const now = at('2026-11-29T20:00:00Z'); // already the 30th in Shanghai
  assert.equal(daysUntil('2026-12-06', now, 'UTC'), 7);
  assert.equal(daysUntil('2026-12-06', now, 'Asia/Shanghai'), 6);
  assert.equal(daysUntil('2026-11-29', now, 'UTC'), 0);
  assert.equal(daysUntil('2026-11-01', now, 'UTC'), -28);
  assert.equal(safeZone('Mars/Olympus'), 'UTC');
  assert.equal(safeZone('Asia/Tokyo'), 'Asia/Tokyo');
});

test('mergeSettings changes only what is given and checks every value', () => {
  const base = withDefaults(null);
  const { next } = mergeSettings(base, { publicPage: true, tz: 'Asia/Seoul', lang: 'ko', rules: { disk: 0, offlineAfter: 300 } });
  // The page used to be a plain yes or no for /status; that still reads as it did.
  assert.equal(next.publicPage.at, 'status');
  assert.equal(next.publicPage.sizes, false);
  assert.equal(next.tz, 'Asia/Seoul');
  assert.equal(next.lang, 'ko');
  assert.deepEqual(next.rules, { ...DEFAULTS.rules, disk: 0, offlineAfter: 300 });
  assert.equal(base.rules.disk, 90, 'the settings passed in are not modified');

  for (const bad of [
    { publicPage: 'yes' },
    { tz: 'Mars/Olympus' },
    { lang: 'fr' },
    { webhook: 'http://example.com/hook' },
    { webhook: 'https://user:pw@example.com/' },
    { rules: { cpu: 5 } },
    { rules: { offlineAfter: 3 } },
    { rules: { sustain: 0 } },
    { telegram: { chat: '12345' } },
    { telegram: { chat: 'not a chat', token: '123456:' + 'a'.repeat(35) } },
    { telegram: { chat: '12345', token: 'nope' } },
  ]) {
    assert.throws(() => mergeSettings(base, bad), JSON.stringify(bad));
  }
});

test('a bot token is handed back for encryption and never shown', () => {
  const token = '123456:' + 'A'.repeat(35);
  const first = mergeSettings(withDefaults(null), { telegram: { chat: '-1001234567890', token } });
  assert.equal(first.token, token);
  first.next.telegram.token = 'sealed-value';
  const shown = visible(first.next);
  assert.deepEqual(shown.telegram, { chat: '-1001234567890', hasToken: true });
  assert.equal(JSON.stringify(shown).includes('sealed-value'), false);

  const second = mergeSettings(first.next, { telegram: { chat: '@my_channel' } });
  assert.equal(second.token, undefined, 'no new token: the stored one stays');
  assert.equal(second.next.telegram.token, 'sealed-value');
  assert.equal(mergeSettings(second.next, { telegram: null }).next.telegram, null);
});

test('webhooks must be https, except to this machine', () => {
  assert.equal(webhookUrl('https://example.com/hook'), 'https://example.com/hook');
  assert.equal(webhookUrl('http://127.0.0.1:9000/hook'), 'http://127.0.0.1:9000/hook');
  assert.equal(webhookUrl('http://example.com/hook'), null);
  assert.equal(webhookUrl('ftp://example.com/'), null);
  assert.equal(webhookUrl('not a url'), null);
});

test('alert wording exists in all four languages', () => {
  for (const lang of ['zh', 'en', 'ko', 'ja']) {
    const w = WORDING[lang];
    for (const text of [
      w.offline('web-1', 3),
      w.online('web-1'),
      w.high('web-1', w.gauge.disk, 90, 5),
      w.normal('web-1', w.gauge.cpu),
      w.traffic('web-1', 80, bytesText(8e11), bytesText(1e12)),
      w.expiring('web-1', 7, '2027-01-01'),
      w.expired('web-1', '2027-01-01'),
      w.test,
    ]) {
      assert.ok(text.length > 8 && !text.includes('undefined'), `${lang}: ${text}`);
    }
  }
  assert.equal(bytesText(1536), '1.50 KB');
});

test('an allowance with no reset day counts from the 1st; a plan with neither counts nothing', () => {
  const plan = (over) => ({ cycleDay: 0, quota: 0, mode: 'sum', expires: '', note: '', ...over });
  assert.equal(cycleDayOf(plan({ quota: 500 * 2 ** 30 })), 1);
  assert.equal(cycleDayOf(plan({ quota: 500 * 2 ** 30, cycleDay: 5 })), 5);
  assert.equal(cycleDayOf(plan({ cycleDay: 20 })), 20);
  assert.equal(cycleDayOf(plan({ expires: '2027-01-01' })), 0);
});

test('the report interval is a setting: 2 seconds unless changed, a whole number from 1 to 60', () => {
  assert.equal(DEFAULTS.interval, 2);
  assert.equal(withDefaults({ tz: 'UTC' }).interval, 2, 'settings saved before this existed get the default');
  assert.equal(mergeSettings(DEFAULTS, { interval: 5 }).next.interval, 5);
  assert.equal(mergeSettings(DEFAULTS, { interval: 60 }).next.interval, 60);
  for (const bad of [0, 61, 2.5, -1, '5', null]) assert.throws(() => mergeSettings(DEFAULTS, { interval: bad }), String(bad));
});
