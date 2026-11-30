// Unit tests for the count of what the panel costs on Cloudflare, and for when it warns.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { FREE_REQUESTS, PACE_NEEDED, SLACK, STEADY, allowance, dayOf, judge, meterAt, perDay, share, used } from '../src/quota.ts';
import { DEFAULTS, mergeSettings, withDefaults } from '../src/settings.ts';
import { LANGS, WORDING } from '../src/notify.ts';

const DAY = 86400;

test('requests are counted the way Cloudflare bills them', () => {
  // One for each request or alarm, one for every 20 incoming WebSocket messages.
  assert.equal(used({ day: 0, calls: 7, messages: 100, since: 0 }), 12);
  // One server reporting every 2 seconds, for a whole day.
  assert.equal(used({ day: 0, calls: 0, messages: DAY / 2, since: 0 }), 2160);
});

test('the count starts over at midnight UTC and not before', () => {
  const noon = 20_000 * DAY + 12 * 3600;
  const first = meterAt(null, noon);
  assert.deepEqual(first, { day: 20_000, calls: 0, messages: 0, since: noon }, 'a first day says when counting began');

  first.calls = 5;
  assert.equal(meterAt(first, noon + 11 * 3600 + 3599), first, 'same day, same meter');
  const next = meterAt(first, noon + 12 * 3600);
  assert.deepEqual(next, { day: 20_001, calls: 0, messages: 0, since: 20_001 * DAY }, 'a later day begins at its midnight');
  assert.equal(dayOf(20_001 * DAY - 1), 20_000);
});

test('the pace is not believed until a few minutes are known', () => {
  assert.equal(perDay([]), null);
  assert.equal(perDay(Array(PACE_NEEDED - 1).fill(50)), null);
  // 40 servers at one report every 2 seconds: 40 * 30 messages a minute = 60 requests a minute.
  assert.equal(perDay([60, 60, 60]), 86_400);
  assert.equal(perDay([30, 60, 90]), 86_400, 'an average, so one busy minute does not decide');
});

test('the share is today so far or a day at this pace, whichever is more', () => {
  assert.equal(share(10_000, 86_400, FREE_REQUESTS), 86.4, 'too many servers shows at once, early in the day');
  assert.equal(share(90_000, 20_000, FREE_REQUESTS), 90, 'a day nearly used up shows even when the pace has dropped');
  assert.equal(share(10_000, null, FREE_REQUESTS), 10, 'with no pace known, only what is counted');
});

test('a warning takes several minutes over the level, and is sent once', () => {
  const w = { over: 0, under: 0 };
  for (let i = 1; i < STEADY; i++) assert.equal(judge(85, 80, false, w), null, `minute ${i}`);
  assert.equal(judge(85, 80, false, w), 'raise');
  assert.equal(judge(95, 80, true, w), null, 'already standing');
});

test('a short burst does not warn', () => {
  const w = { over: 0, under: 0 };
  for (let i = 1; i < STEADY; i++) judge(85, 80, false, w);
  assert.equal(judge(60, 80, false, w), null);
  assert.equal(judge(85, 80, false, w), null, 'the minutes over are counted from the start again');
});

test('a warning is withdrawn only once the share is clearly under the level for as long', () => {
  const w = { over: 0, under: 0 };
  for (let i = 0; i < STEADY * 3; i++) assert.equal(judge(80 - SLACK, 80, true, w), null, 'just under the level is not yet back to normal');
  for (let i = 1; i < STEADY; i++) assert.equal(judge(70, 80, true, w), null);
  assert.equal(judge(70, 80, true, w), 'settle');
  assert.equal(judge(70, 80, false, w), null, 'nothing standing, nothing to withdraw');
});

test('the allowance is the free plan unless the Worker is given another number', () => {
  assert.equal(allowance(undefined), 100_000);
  assert.equal(allowance('250000'), 250_000);
  for (const bad of ['', '0', '-5', '1.5', 'many', null]) assert.equal(allowance(bad), 100_000, String(bad));
});

test('the warning level is a setting: on by default, 0 turns it off, anything else must be 50 to 99', () => {
  assert.equal(DEFAULTS.rules.quota, 80);
  assert.equal(withDefaults({ rules: { disk: 70 } }).rules.quota, 80, 'settings saved before this existed get the default');
  assert.equal(mergeSettings(DEFAULTS, { rules: { quota: 0 } }).next.rules.quota, 0);
  assert.equal(mergeSettings(DEFAULTS, { rules: { quota: 60 } }).next.rules.quota, 60);
  for (const bad of [49, 100, 75.5, '80']) assert.throws(() => mergeSettings(DEFAULTS, { rules: { quota: bad } }), String(bad));
});

test('the warning is worded in all four languages, with its numbers', () => {
  for (const lang of LANGS) {
    const text = WORDING[lang].quota(86, '41,300', '100,000');
    assert.ok(text.includes('86%') && text.includes('41,300') && text.includes('100,000') && text.includes('Cloudflare'), `${lang}: ${text}`);
    assert.ok(WORDING[lang].quotaOk(80).includes('80%'), lang);
  }
});
