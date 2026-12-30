import test from 'node:test';
import assert from 'node:assert/strict';
import { sessionAgeMs, restartBefore, restartNow, limitMs, nextGapSec } from './session.js';

const HOUR = 3600000;

test('the age goes by the start Twitch reports when there is one', () => {
  assert.equal(sessionAgeMs(10 * HOUR, { pushStartedAt: 4 * HOUR }), 6 * HOUR);
  assert.equal(sessionAgeMs(10 * HOUR, { pushStartedAt: 4 * HOUR, twitchStartedAt: 2 * HOUR }), 8 * HOUR);
  assert.equal(sessionAgeMs(10 * HOUR, {}), 0);
});

test('the stream restarts before a video that would run past the limit', () => {
  const limit = limitMs(47);
  assert.equal(restartBefore({ ageMs: 40 * HOUR, itemMs: 6 * HOUR, limitMs: limit }), false);
  assert.equal(restartBefore({ ageMs: 42 * HOUR, itemMs: 6 * HOUR, limitMs: limit }), true);
  assert.equal(restartBefore({ ageMs: 0.5 * HOUR, itemMs: 60 * HOUR, limitMs: limit }), false);
  assert.equal(restartBefore({ ageMs: 46.9 * HOUR, itemMs: 0, limitMs: limit }), false);
});

test('a video that runs past the limit anyway is interrupted half an hour after it', () => {
  const limit = limitMs(47);
  assert.equal(restartNow({ ageMs: 47.2 * HOUR, limitMs: limit }), false);
  assert.equal(restartNow({ ageMs: 47.6 * HOUR, limitMs: limit }), true);
});

test('the limit stays under what Twitch allows', () => {
  assert.equal(limitMs(60), 47.25 * HOUR);
  assert.equal(limitMs('x'), 47 * HOUR);
  assert.equal(limitMs(24), 24 * HOUR);
});

test('a restart Twitch did not notice makes the next break longer', () => {
  assert.equal(nextGapSec({ gapSec: 30, before: 'a', after: 'b' }), 30);
  assert.equal(nextGapSec({ gapSec: 30, before: 'a', after: 'a' }), 150);
  assert.equal(nextGapSec({ gapSec: 400, before: 'a', after: 'a' }), 600);
});

test('a restart every 8 hours waits for a video that is over within 2, and comes between videos when it can', async () => {
  const { plannedRestart, plannedWindow } = await import('./session.js');
  const HOURS = 3600000;
  const p = (age, item, between = false) => plannedRestart({ ageMs: age * HOURS, everyMs: 8 * HOURS, waitMs: 2 * HOURS, itemMs: item == null ? null : item * HOURS, between });
  // While a video plays: nothing before 8 hours.
  assert.equal(p(7.9, 5), false);
  // At 8 hours with 1.5 hours to go it is let finish; with 3 to go it is interrupted.
  assert.equal(p(8, 1.5), false);
  assert.equal(p(8, 3), true);
  assert.equal(p(9.4, 0.5), false);
  // A length that is not known is waited for until 10 hours.
  assert.equal(p(9, null), false);
  assert.equal(p(10, null), true);
  // Between videos: at 8 hours or more, always.
  assert.equal(p(8.2, 4, true), true);
  assert.equal(p(9.6, 0.2, true), true);
  // At 7 hours a 2 hour video still fits, so it plays; a 5 hour one would be interrupted at
  // 8, so the restart comes now instead.
  assert.equal(p(7, 2, true), false);
  assert.equal(p(7, 5, true), true);
  // Earlier than 6 hours it never comes early, and a video longer than 10 hours cannot be
  // saved by an early restart either: it plays and is interrupted at 8.
  assert.equal(p(5, 9, true), false);
  assert.equal(p(7, 11, true), false);
  assert.equal(p(8, 5, false), true);
  // A stream that only just started is left alone, and 0 switches it off.
  assert.equal(plannedRestart({ ageMs: 0.2 * HOURS, everyMs: 1 * HOURS, waitMs: 0, between: true }), false);
  assert.equal(plannedRestart({ ageMs: 30 * HOURS, everyMs: 0, waitMs: 2 * HOURS, between: true }), false);
  assert.deepEqual(plannedWindow({ ageMs: 3 * HOURS, everyMs: 8 * HOURS, waitMs: 2 * HOURS }), { from: 5 * HOURS, by: 7 * HOURS });
  assert.equal(plannedWindow({ ageMs: 3 * HOURS, everyMs: 0 }), null);
});
