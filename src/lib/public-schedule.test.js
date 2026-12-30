import test from 'node:test';
import assert from 'node:assert/strict';
import { weekShowings, publicSchedule, scheduleKey } from './public-schedule.js';
import { emptyPlan, localMs, cleanEntry } from './planner.js';

const now = localMs('2026-12-29T12:00');
const vid = (id, title, src, n) => ({ id, title, duration: 7200, sources: [src], position: { [src]: n }, liveAt: 1750000000 + n * 86400, file: `/secret/path/${id}.mp4` });
const videos = { e1: vid('e1', 'Fallout 4 Part 1', 'f4', 0), e2: vid('e2', 'Fallout 4 Part 2', 'f4', 1), one: vid('one', 'A long night', 'all', 0) };
const sources = [{ id: 'all', name: 'ExampleStreamer VODs', channel: true, rotation: true, lastRefresh: 1 }, { id: 'f4', name: 'Fallout 4', rotation: false, lastRefresh: 1 }];
let n = 0;
const entry = (b) => cleanEntry(b, () => `x${n += 1}`);
const plan = { ...emptyPlan(), schedule: [entry({ source: 'f4', at: '2026-12-29T17:30', repeat: 'daily', mode: 'cut', episodes: 1 }), entry({ video: 'one', at: '2026-12-30T09:00', repeat: 'none', mode: 'cut' })] };

test('the week lists every showing by name, a series by its playlist', () => {
  const week = weekShowings({ plan, videos, sources, minSec: 600, graceMs: 7200000 }, now);
  assert.equal(week[0].name, 'Fallout 4');
  assert.equal(week[0].startsAt, localMs('2026-12-29T17:30'));
  assert.deepEqual(week[0].episodes.map((e) => e.title), ['Fallout 4 Part 1']);
  assert.equal(week[1].name, 'A long night');
  assert.equal(week[2].name, 'Fallout 4');
  assert.deepEqual(week[2].episodes.map((e) => e.title), ['Fallout 4 Part 2']); // the series moves on
  assert.equal(week.filter((s) => s.name === 'Fallout 4').length, 7);
  assert.ok(week.every((s, i) => i === 0 || s.startsAt >= week[i - 1].startsAt));
});

test('the public copy holds names and times only', () => {
  const week = weekShowings({ plan, videos, sources, minSec: 600, graceMs: 7200000 }, now);
  const doc = publicSchedule({ showings: week, current: { title: 'A long night', date: '2026-08-07', position: 600, duration: 7200, videoId: 'one' }, channel: 'reruns', main: 'examplestreamer', nowMs: now });
  assert.equal(doc.v, 1);
  assert.deepEqual(doc.now, { title: 'A long night', date: '2026-08-07', show: '', seconds: 7200, endsAt: now + 6600000 });
  assert.equal(doc.next, null);
  const withNext = publicSchedule({ showings: week, current: { title: 'Fallout 4 Part 1', duration: 7200, position: 0, show: 'Fallout 4', file: '/secret/path/e1.mp4' }, next: { title: 'A long night', startsAt: now + 7200000 + 20000, videoId: 'one' }, nowMs: now });
  assert.equal(withNext.now.show, 'Fallout 4');
  assert.deepEqual(withNext.next, { title: 'A long night', at: now + 7200000 });
  assert.ok(!JSON.stringify(withNext).includes('/secret/') && !JSON.stringify(withNext).includes('videoId'));
  assert.deepEqual(Object.keys(doc.week[0]).sort(), ['at', 'episodes', 'more', 'name', 'seconds']);
  const text = JSON.stringify(doc);
  assert.ok(!text.includes('/secret/') && !text.includes('videoId') && !text.includes('"file"'));
  assert.equal(publicSchedule({ showings: [], current: null, nowMs: now }).now, null);
});

test('a repeat showing is listed as one, with the same episode', () => {
  const p = { ...emptyPlan(), schedule: [entry({ source: 'f4', at: '2026-12-29T17:30', repeat: 'weekly', mode: 'cut', episodes: 1, again: [8], againMaxMin: 240 })] };
  const week = weekShowings({ plan: p, videos, sources, minSec: 600, graceMs: 7200000 }, now);
  assert.deepEqual(week.map((s) => [s.startsAt, s.again, s.episodes[0].title]), [
    [localMs('2026-12-29T17:30'), false, 'Fallout 4 Part 1'],
    [localMs('2026-12-30T01:30'), true, 'Fallout 4 Part 1'],
  ]);
  const doc = publicSchedule({ showings: week, current: null, nowMs: now });
  assert.equal('again' in doc.week[0], false);
  assert.equal(doc.week[1].again, true);
});

test('a copy is sent again only when it says something new', () => {
  const week = weekShowings({ plan, videos, sources, minSec: 600, graceMs: 7200000 }, now);
  const cur = { title: 'A long night', date: '2026-08-07', position: 600, duration: 7200 };
  const a = publicSchedule({ showings: week, current: cur, nowMs: now });
  const later = publicSchedule({ showings: week, current: { ...cur, position: 660 }, nowMs: now + 60000 });
  assert.equal(scheduleKey(a), scheduleKey(later));
  const other = publicSchedule({ showings: week, current: { ...cur, title: 'Another one' }, nowMs: now });
  assert.notEqual(scheduleKey(a), scheduleKey(other));
  assert.notEqual(scheduleKey(a), scheduleKey(publicSchedule({ showings: week.slice(1), current: cur, nowMs: now })));
  // What follows counts, the minute it is worked out to start at drifting does not.
  const n1 = publicSchedule({ showings: week, current: cur, next: { title: 'Next one', startsAt: now + 6600000 }, nowMs: now });
  const n2 = publicSchedule({ showings: week, current: cur, next: { title: 'Next one', startsAt: now + 6600000 + 61000 }, nowMs: now });
  assert.equal(scheduleKey(n1), scheduleKey(n2));
  assert.notEqual(scheduleKey(n1), scheduleKey(a));
});
