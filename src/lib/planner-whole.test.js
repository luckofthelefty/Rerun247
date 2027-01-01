// Whole random streams: nothing is cut off, and the showings that came due meanwhile play
// afterwards in order, however late.
import test from 'node:test';
import assert from 'node:assert/strict';
import { emptyPlan, localMs, peekNext, commit, upcoming, cutDue, forecast, stillOn, tidySchedule } from './planner.js';

const HOUR = 3600000;
const MIN = 60000;
const sources = [{ id: 'rot', rotation: true }, { id: 'show', rotation: false }, { id: 'other', rotation: false }, { id: 'fill', rotation: false }];
const vid = (id, hours, extra = {}) => ({ id, duration: hours * 3600, sources: ['rot'], ...extra });
const videos = {
  r1: vid('r1', 10, { liveAt: 100 }),
  r2: vid('r2', 9, { liveAt: 200 }),
  r3: vid('r3', 3, { liveAt: 300 }),
  e1: vid('e1', 1, { sources: ['show'], position: { show: 0 } }),
  e2: vid('e2', 1, { sources: ['show'], position: { show: 1 } }),
  o1: vid('o1', 2, { sources: ['other'], position: { other: 0 } }),
  o2: vid('o2', 2, { sources: ['other'], position: { other: 1 } }),
  f1: vid('f1', 0.5, { sources: ['fill'], position: { fill: 0 } }),
};
const ctx = (nowMs, extra = {}) => ({ videos, sources, nowMs, minSec: 600, order: 'oldest', graceMs: 2 * HOUR, whole: true, ...extra });
const noon = localMs('2026-12-29T12:00');
const entry = (id, source, at, extra = {}) => ({ id, source, episodes: 1, at, repeat: 'weekly', mode: 'cut', lastFired: '', ...extra });
const week = () => [entry('A', 'show', '2026-12-29T13:00'), entry('B', 'other', '2026-12-29T15:00')];

// Plays the plan from a moment on and says what started when: [[videoId, hours after noon]].
function run(plan, fromMs, count, extra = {}) {
  const out = [];
  let t = fromMs;
  for (let i = 0; i < count; i += 1) {
    const pick = peekNext(plan, ctx(t, extra));
    if (!pick) break;
    commit(plan, pick);
    out.push([pick.videoId, (t - noon) / HOUR]);
    t += videos[pick.videoId].duration * 1000;
  }
  return out;
}

test('a queued video that goes ahead of a waiting showing does not lose it the showing, however long it runs', () => {
  const plan = { ...emptyPlan(), schedule: week(), queue: ['r2'] };
  stillOn(plan, noon, 2 * HOUR);
  // r1 (10 hours) from noon: both showings come due behind it. At ten at night the queued
  // r2 (9 hours) goes first, and the showings of 1 pm and 3 pm still play after it.
  commit(plan, peekNext({ ...plan, queue: [] }, ctx(noon)));
  plan.bag = plan.bag.filter((id) => id !== 'r1');
  const out = run(plan, noon + 10 * HOUR, 3);
  assert.deepEqual(out, [['r2', 10], ['e1', 19], ['o1', 20]]);
});

test('nothing cuts in on a random stream, and the showings that came due play after it in order', () => {
  const plan = { ...emptyPlan(), schedule: week() };
  // Noon: nothing is due, so a random stream starts. It runs ten hours.
  assert.deepEqual(run(plan, noon, 1), [['r1', 0]]);
  assert.equal(plan.floor, noon);
  // At three both showings are due. Neither cuts in.
  assert.equal(cutDue(plan, ctx(noon + 3 * HOUR), 'r1', 'rotation'), null);
  assert.equal(cutDue(plan, ctx(noon + 3 * HOUR, { whole: false }), 'r1', 'rotation').videoId, 'e1');
  // At ten at night the stream is over: the one o'clock showing, nine hours late, then the
  // three o'clock one, and only then the next random stream.
  assert.deepEqual(run(plan, noon + 10 * HOUR, 3), [['e1', 10], ['o1', 11], ['r2', 13]]);
  assert.equal(plan.floor, noon + 13 * HOUR);
});

test('without it a showing missed by more than the grace is still dropped', () => {
  const plan = { ...emptyPlan(), schedule: week() };
  run(plan, noon, 1, { whole: false });
  assert.deepEqual(run(plan, noon + 10 * HOUR, 1, { whole: false }), [['r2', 10]]);
  assert.equal(plan.floor, undefined);
});

test('a fill-in does not wait behind a random stream, and is left out while the week is behind', () => {
  const plan = { ...emptyPlan(), schedule: [...week(), entry('F', 'fill', '2026-12-29T14:00', { fill: true }), entry('G', 'fill', '2026-12-29T22:30', { fill: true })] };
  run(plan, noon, 1);
  // F was set for two and is long past its grace. G is due at half past ten, but a showing
  // is waiting then, so it has no room.
  assert.deepEqual(run(plan, noon + 10 * HOUR, 3).map((x) => x[0]), ['e1', 'o1', 'r2']);
});

test('a showing missed while the stream was off is not caught up on', () => {
  const plan = { ...emptyPlan(), schedule: week() };
  run(plan, noon, 1);
  stillOn(plan, noon + HOUR);
  assert.equal(plan.floor, noon);
  // The stream went off at one and comes back the next morning.
  const back = noon + 20 * HOUR;
  stillOn(plan, back, 2 * HOUR);
  assert.equal(plan.floor, back - 2 * HOUR);
  assert.equal(peekNext(plan, ctx(back)).from, 'rotation');
  // The forecast of a stream that is off reads the same way without being told.
  const off = { ...emptyPlan(), schedule: week(), floor: noon, onAt: noon + HOUR };
  assert.equal(upcoming(off, ctx(back), 1, back)[0].from, 'rotation');
  assert.equal(off.floor, noon);
});

test('a repeat showing is counted from when the showing really started', () => {
  const plan = { ...emptyPlan(), schedule: [entry('A', 'show', '2026-12-29T13:00', { again: [4], againMaxMin: 0 })] };
  run(plan, noon, 1);
  assert.deepEqual(run(plan, noon + 10 * HOUR, 1), [['e1', 10]]);
  assert.equal(plan.schedule[0].shown.occ, noon + 10 * HOUR);
  // Set for one, shown at ten: again at two in the morning, not straight after itself.
  const next = peekNext(plan, ctx(noon + 11 * HOUR));
  assert.equal(next.from, 'rotation');
  const again = peekNext(plan, ctx(noon + 14 * HOUR + MIN));
  assert.equal(again.again, 4);
  assert.equal(again.videoId, 'e1');
});

test('the forecast lists the week as it will run: moved showings and the random streams between them', () => {
  const plan = { ...emptyPlan(), schedule: week() };
  stillOn(plan, noon);
  run(plan, noon, 1);
  const at = noon + 4 * HOUR;
  stillOn(plan, noon + 2 * HOUR);
  stillOn(plan, at);
  const playing = { videoId: 'r1', from: 'rotation', position: 4 * 3600, duration: 10 * 3600 };
  const rows = forecast(plan, ctx(at), at, at + 24 * HOUR, playing);
  const brief = rows.slice(0, 3).map((r) => [r.entryId || (r.random ? 'random' : r.from), Math.round((r.startsAt - noon) / HOUR), r.videoIds.join(' ')]);
  assert.deepEqual(brief, [['A', 10, 'e1'], ['B', 11, 'o1'], ['random', 13, 'r2']]);
  assert.equal(rows[0].at, noon + HOUR);
  assert.equal(rows[0].seconds, 3600);
  assert.equal(rows[0].skipped, false);
  // The plan itself is not changed by looking ahead.
  assert.equal(plan.schedule[0].lastFired, '');
  assert.equal(plan.floor, noon);
});

test('a showing of several episodes is one row, and the rest of the one that is on is not listed', () => {
  const plan = { ...emptyPlan(), schedule: [entry('B', 'other', '2026-12-29T12:00', { episodes: 2 })] };
  const first = peekNext(plan, ctx(noon));
  assert.deepEqual([first.videoId, first.rest], ['o1', ['o2']]);
  const rows = forecast(plan, ctx(noon), noon, noon + 6 * HOUR);
  assert.deepEqual(rows[0].videoIds, ['o1', 'o2']);
  assert.equal(rows[0].seconds, 4 * 3600);
  commit(plan, first);
  const playing = { videoId: 'o1', from: 'schedule', position: 0, duration: 7200 };
  const later = forecast(plan, ctx(noon), noon, noon + 6 * HOUR, playing);
  assert.equal(later[0].random, true);
  assert.equal(Math.round((later[0].startsAt - noon) / HOUR), 4);
});

test('a one-time showing waiting for its repeat behind a random stream is not tidied away', () => {
  const plan = { ...emptyPlan(), schedule: [entry('A', 'show', '2026-12-29T12:00', { repeat: 'none', again: [3], againMaxMin: 0 })] };
  assert.deepEqual(run(plan, noon, 2), [['e1', 0], ['r1', 1]]);
  const late = noon + 11 * HOUR;
  assert.equal(tidySchedule(plan, late, 2 * HOUR, plan.floor), false);
  assert.equal(peekNext(plan, ctx(late)).again, 3);
  assert.equal(tidySchedule(plan, late, 2 * HOUR), true);
});

test('a video that carries on from where it was cut off is listed with what is left of it', () => {
  const plan = { ...emptyPlan(), held: { videoId: 'r3', position: 3600 } };
  const rows = forecast(plan, ctx(noon), noon, noon + 4 * HOUR);
  assert.deepEqual([rows[0].from, rows[0].seconds, rows[0].random], ['held', 2 * 3600, false]);
  assert.equal(Math.round((rows[1].startsAt - noon) / HOUR), 2);
});
