import test from 'node:test';
import assert from 'node:assert/strict';
import { emptyPlan, localMs, lastOccurrence, nextOccurrence, dueEntries, peekNext, commit, upcoming, refillBag, rotationIds, cutDue, cleanEntry, playable, settleBag, nextEpisodes, guide, sourceOrder, tidySchedule } from './planner.js';

const HOUR = 3600000;
const sources = [{ id: 's1', rotation: true }, { id: 's2', rotation: false }];
const vid = (id, extra = {}) => ({ id, duration: 7200, sources: ['s1'], ...extra });
const videos = {
  a: vid('a', { liveAt: 100 }),
  b: vid('b', { liveAt: 300 }),
  c: vid('c', { liveAt: 200 }),
  p1: vid('p1', { sources: ['s2'], position: { s2: 0 } }),
  p2: vid('p2', { sources: ['s2'], position: { s2: 1 } }),
  tiny: vid('tiny', { duration: 40 }),
  short: vid('short', { short: true }),
  off: vid('off', { enabled: false }),
};
const ctx = (nowMs, extra = {}) => ({ videos, sources, nowMs, minSec: 600, order: 'oldest', ...extra });
const now = localMs('2026-12-29T12:00');

test('shorts, switched off videos and short clips never play', () => {
  assert.equal(playable(videos.a, now, 600), true);
  assert.equal(playable(videos.tiny, now, 600), false);
  assert.equal(playable(videos.short, now, 600), false);
  assert.equal(playable(videos.off, now, 600), false);
  assert.equal(playable({ ...videos.a, failedUntil: now + 1 }, now, 600), false);
  assert.deepEqual(rotationIds(videos, sources, now, 600).sort(), ['a', 'b', 'c']);
});

test('the rotation goes oldest first, newest first, or shuffled with every video once a pass', () => {
  const plan = emptyPlan();
  const order = [];
  for (let i = 0; i < 6; i += 1) {
    const pick = peekNext(plan, ctx(now));
    order.push(pick.videoId);
    commit(plan, pick);
  }
  assert.deepEqual(order, ['a', 'c', 'b', 'a', 'c', 'b']);
  const newest = emptyPlan();
  assert.equal(peekNext(newest, ctx(now, { order: 'newest' })).videoId, 'b');
  const shuffled = emptyPlan();
  const seen = [];
  for (let i = 0; i < 3; i += 1) {
    const pick = peekNext(shuffled, ctx(now, { order: 'shuffle' }));
    seen.push(pick.videoId);
    commit(shuffled, pick);
  }
  assert.deepEqual(seen.sort(), ['a', 'b', 'c']);
});

test('a video added during a pass joins it, and one taken away leaves it', () => {
  const plan = emptyPlan();
  commit(plan, peekNext(plan, ctx(now)));
  const more = { ...videos, d: vid('d', { liveAt: 50 }) };
  refillBag(plan, rotationIds(more, sources, now, 600), more, 'oldest');
  assert.deepEqual(plan.bag, ['d', 'c', 'b', 'a']);
  refillBag(plan, ['b', 'd'], more, 'oldest');
  assert.deepEqual(plan.bag, ['d', 'b']);
});

test('a shuffled pass never opens with the video that just played, and the next few are always decided', () => {
  for (let round = 0; round < 40; round += 1) {
    const plan = emptyPlan();
    let last = '';
    for (let i = 0; i < 12; i += 1) {
      const pick = peekNext(plan, ctx(now, { order: 'shuffle' }));
      assert.notEqual(pick.videoId, last);
      assert.ok(plan.bag.length >= 3);
      last = pick.videoId;
      commit(plan, pick);
    }
  }
  const one = emptyPlan();
  const only = { a: videos.a };
  for (let i = 0; i < 3; i += 1) {
    const pick = peekNext(one, { ...ctx(now), videos: only });
    assert.equal(pick.videoId, 'a');
    commit(one, pick);
  }
});

test('the queue plays before the rotation', () => {
  const plan = { ...emptyPlan(), queue: ['off', 'p2', 'b'] };
  let pick = peekNext(plan, ctx(now));
  assert.deepEqual([pick.from, pick.videoId], ['queue', 'p2']);
  commit(plan, pick);
  assert.deepEqual(plan.queue, ['b']);
  pick = peekNext(plan, ctx(now));
  commit(plan, pick);
  assert.equal(peekNext(plan, ctx(now)).from, 'rotation');
});

test('a scheduled video plays once when its time has come, and not when missed by too long', () => {
  const entry = cleanEntry({ video: 'p1', at: '2026-12-29T12:30' }, () => 'e1');
  const plan = { ...emptyPlan(), schedule: [entry] };
  assert.equal(peekNext(plan, ctx(now)).from, 'rotation');
  const at = localMs('2026-12-29T12:31');
  const pick = peekNext(plan, ctx(at));
  assert.deepEqual([pick.from, pick.videoId, pick.mode], ['schedule', 'p1', 'after']);
  commit(plan, pick);
  assert.equal(plan.schedule.length, 0);
  const late = { ...emptyPlan(), schedule: [cleanEntry({ video: 'p1', at: '2026-12-29T08:00' }, () => 'e2')] };
  assert.equal(peekNext(late, ctx(now, { graceMs: 2 * HOUR })).from, 'rotation');
});

test('a repeating entry comes round each day or each week', () => {
  const daily = { at: '2026-12-20T20:00', repeat: 'daily' };
  assert.equal(lastOccurrence(daily, now), localMs('2026-12-28T20:00'));
  assert.equal(nextOccurrence(daily, now), localMs('2026-12-29T20:00'));
  const weekly = { at: '2026-12-15T20:00', repeat: 'weekly' };
  assert.equal(lastOccurrence(weekly, now), localMs('2026-12-22T20:00'));
  assert.equal(nextOccurrence(weekly, now), localMs('2026-12-29T20:00'));
  assert.ok(Number.isNaN(lastOccurrence({ at: '2027-01-01T00:00', repeat: 'daily' }, now)));
  const plan = { ...emptyPlan(), schedule: [cleanEntry({ video: 'p1', at: '2026-12-20T11:00', repeat: 'daily' }, () => 'e3')] };
  const pick = peekNext(plan, ctx(now));
  assert.equal(pick.from, 'schedule');
  commit(plan, pick);
  assert.equal(plan.schedule.length, 1);
  assert.equal(dueEntries(plan.schedule, now, 2 * HOUR).length, 0);
  assert.equal(dueEntries(plan.schedule, now + 24 * HOUR, 2 * HOUR).length, 1);
});

test('a scheduled playlist plays its videos in order', () => {
  const plan = { ...emptyPlan(), schedule: [cleanEntry({ source: 's2', at: '2026-12-29T11:59' }, () => 'e4')] };
  const pick = peekNext(plan, ctx(now));
  assert.deepEqual([pick.videoId, pick.rest], ['p1', ['p2']]);
  commit(plan, pick);
  assert.deepEqual(plan.rest, ['p2']);
  assert.deepEqual([peekNext(plan, ctx(now)).videoId, peekNext(plan, ctx(now)).from], ['p2', 'schedule']);
});

test('the queue goes ahead of a showing that is due and of the episodes still to come, and they play after it', () => {
  const plan = { ...emptyPlan(), queue: ['a'], schedule: [cleanEntry({ source: 's2', at: '2026-12-29T11:59' }, () => 'e4')] };
  let pick = peekNext(plan, ctx(now));
  assert.deepEqual([pick.from, pick.videoId, pick.ahead], ['queue', 'a', true]);
  commit(plan, pick);
  pick = peekNext(plan, ctx(now));
  assert.deepEqual([pick.from, pick.videoId, pick.rest], ['schedule', 'p1', ['p2']]);
  commit(plan, pick);
  // Queued while the showing is on: after the episode that is playing, before the next.
  plan.queue = ['b'];
  pick = peekNext(plan, ctx(now));
  assert.deepEqual([pick.from, pick.videoId, pick.ahead], ['queue', 'b', true]);
  commit(plan, pick);
  assert.deepEqual(plan.rest, ['p2']);
  assert.deepEqual([peekNext(plan, ctx(now)).videoId, peekNext(plan, ctx(now)).from], ['p2', 'schedule']);
  // With no showing waiting the pick is an ordinary one.
  const idle = { ...emptyPlan(), queue: ['a'] };
  assert.equal(peekNext(idle, ctx(now)).ahead, undefined);
});

test('a playlist that numbers its videos anywhere in the title plays by those numbers', () => {
  const list = [{ id: 'sh', rotation: false }];
  const ep = (id, title, at) => ({ id, title, duration: 7200, sources: ['sh'], position: { sh: at } });
  const finaleFirst = {
    d: ep('d', 'THE EPIC FINALE - VOD - Silent Hill f - Part 4', 0),
    c: ep('c', 'I can fix him - VOD - Silent Hill f - Part 3', 1),
    b: ep('b', 'i get it now...this rocks - VOD - Silent Hill f - Part 2', 2),
    a: ep('a', 'One of the best scary games? - VOD - Silent Hill f - Part 1', 3),
  };
  assert.deepEqual(sourceOrder('sh', finaleFirst, list), ['a', 'b', 'c', 'd']);
  // The first part is often the one with no number.
  const noOne = { ...finaleFirst, a: ep('a', 'One of the best scary games? - VOD - Silent Hill f', 3) };
  assert.deepEqual(sourceOrder('sh', noOne, list), ['a', 'b', 'c', 'd']);
  // The same number twice, or several videos with none, is not such a playlist: it stays as listed.
  const twice = { ...finaleFirst, c: ep('c', 'Another game - Part 4', 1) };
  assert.deepEqual(sourceOrder('sh', twice, list), ['d', 'c', 'b', 'a']);
  const loose = { ...finaleFirst, a: ep('a', 'A first look', 3), b: ep('b', 'A second look', 2) };
  assert.deepEqual(sourceOrder('sh', loose, list), ['d', 'c', 'b', 'a']);
  // An order set by hand still comes first.
  assert.deepEqual(sourceOrder('sh', finaleFirst, [{ id: 'sh', rotation: false, order: ['c', 'a'] }]), ['c', 'a', 'b', 'd']);
});

test('what is coming up shows a scheduled video where it will fall', () => {
  const plan = { ...emptyPlan(), schedule: [cleanEntry({ video: 'p1', at: '2026-12-29T13:00' }, () => 'e5')] };
  const list = upcoming(plan, ctx(now), 4).map((p) => p.videoId);
  assert.deepEqual(list, ['a', 'p1', 'c', 'b']);
  assert.equal(plan.schedule.length, 1);
  assert.deepEqual(plan.bag, []);
});

test('a cut-in entry is reported while something else plays', () => {
  const plan = { ...emptyPlan(), schedule: [cleanEntry({ video: 'p1', at: '2026-12-29T11:59', mode: 'cut' }, () => 'e6')] };
  assert.equal(cutDue(plan, ctx(now), 'a').videoId, 'p1');
  assert.equal(cutDue(plan, ctx(now), 'p1'), null);
  // A showing that is still on is not cut off by the next one.
  assert.equal(cutDue(plan, ctx(now), 'a', 'schedule'), null);
  assert.equal(cutDue(plan, ctx(now), 'a', 'rotation').videoId, 'p1');
  plan.schedule[0].mode = 'after';
  assert.equal(cutDue(plan, ctx(now), 'a'), null);
});

test('an entry needs a real time and something to play', () => {
  assert.equal(cleanEntry({ video: 'a', at: 'soon' }, () => 'x'), null);
  assert.equal(cleanEntry({ at: '2026-12-29T11:59' }, () => 'x'), null);
  assert.equal(cleanEntry({ video: 'a', at: '2026-12-29T11:59', repeat: 'hourly' }, () => 'x').repeat, 'none');
});

test('a first shuffle mixes every video, and the order is then kept for every reader', () => {
  const many = {};
  for (let i = 0; i < 40; i += 1) many[`v${String(i).padStart(2, '0')}`] = vid(`v${String(i).padStart(2, '0')}`, { liveAt: 1000 - i });
  const c = () => ({ videos: many, sources, nowMs: now, minSec: 600, order: 'shuffle' });
  const ids = Object.keys(many);

  // The first three are not simply the first three listed, whatever the dice say.
  let moved = 0;
  for (let run = 0; run < 20; run += 1) {
    const plan = emptyPlan();
    settleBag(plan, c());
    assert.equal(plan.bag.length, 40);
    if (plan.bag.slice(0, 3).join() !== ids.slice(0, 3).join()) moved += 1;
  }
  assert.ok(moved >= 18);

  // Before it is settled every reader of the plan gets its own shuffle; after, the same list.
  const plan = emptyPlan();
  assert.equal(settleBag(plan, c()), true);
  assert.equal(settleBag(plan, c()), false);
  const first = upcoming(plan, c(), 6).map((p) => p.videoId);
  for (let i = 0; i < 5; i += 1) assert.deepEqual(upcoming(plan, c(), 6).map((p) => p.videoId), first);
  assert.deepEqual(first, plan.bag.slice(0, 6));
});

// A show: a playlist of five episodes, e3 switched off.
const show = {
  ...videos,
  e1: vid('e1', { sources: ['show'], position: { show: 0 } }),
  e2: vid('e2', { sources: ['show'], position: { show: 1 } }),
  e3: vid('e3', { sources: ['show'], position: { show: 2 }, enabled: false }),
  e4: vid('e4', { sources: ['show'], position: { show: 3 } }),
  e5: vid('e5', { sources: ['show'], position: { show: 4 } }),
};
const showSources = [...sources, { id: 'show', rotation: false }];
const sc = (nowMs, extra = {}) => ({ videos: show, sources: showSources, nowMs, minSec: 600, order: 'oldest', ...extra });

test('a playlist plays its next episode each time its slot comes round, and starts over after the last', () => {
  const plan = emptyPlan();
  plan.schedule.push(cleanEntry({ source: 'show', episodes: 1, at: '2026-12-28T18:00', repeat: 'daily', mode: 'cut' }, () => 'd'));
  const aired = [];
  for (let dayN = 0; dayN < 6; dayN += 1) {
    const at = localMs('2026-12-28T18:00') + dayN * 24 * HOUR + 60000;
    const pick = peekNext(plan, sc(at));
    assert.equal(pick.from, 'schedule');
    aired.push(pick.videoId);
    commit(plan, pick);
    // The same slot does not fire twice.
    assert.notEqual(peekNext(plan, sc(at)).from, 'schedule');
  }
  assert.deepEqual(aired, ['e1', 'e2', 'e4', 'e5', 'e1', 'e2']); // e3 is switched off and passed over
  assert.equal(plan.marks.show, 'e3');
});

test('a slot can play several episodes, and the whole playlist is still a choice', () => {
  const plan = emptyPlan();
  plan.schedule.push(cleanEntry({ source: 'show', episodes: 2, at: '2026-12-29T10:00', repeat: 'none' }, () => 'x'));
  const pick = peekNext(plan, sc(now));
  assert.equal(pick.videoId, 'e1');
  commit(plan, pick);
  assert.deepEqual(plan.rest, ['e2']);
  assert.equal(plan.marks.show, 'e3');
  assert.deepEqual(nextEpisodes(plan.marks, 'show', 3, sc(now)).ids, ['e4', 'e5', 'e1']);
  // Where a playlist stands can be set by hand.
  assert.deepEqual(nextEpisodes({ show: 'e5' }, 'show', 1, sc(now)).ids, ['e5']);
  // More episodes than the playlist has plays each once.
  assert.deepEqual(nextEpisodes({}, 'show', 9, sc(now)).ids, ['e1', 'e2', 'e4', 'e5']);

  const whole = emptyPlan();
  whole.schedule.push(cleanEntry({ source: 'show', at: '2026-12-29T10:00' }, () => 'w'));
  assert.equal(whole.schedule[0].episodes, 0);
  const all = peekNext(whole, sc(now));
  assert.deepEqual([all.videoId, ...all.rest], ['e1', 'e2', 'e4', 'e5']);
  assert.equal(cleanEntry({ video: 'a', episodes: 3, at: '2026-12-29T10:00' }, () => 'v').episodes, undefined);
});

test('the video a cut-in interrupted carries on after it, behind the queue', () => {
  const plan = emptyPlan();
  plan.held = { videoId: 'b', position: 3000 };
  plan.queue = ['c'];
  let pick = peekNext(plan, ctx(now));
  assert.equal(pick.from, 'queue');
  commit(plan, pick);
  pick = peekNext(plan, ctx(now));
  assert.deepEqual([pick.from, pick.videoId, pick.startSec], ['held', 'b', 3000]);
  commit(plan, pick);
  assert.equal(plan.held, null);
  assert.equal(peekNext(plan, ctx(now)).from, 'rotation');
});

test('what is coming up shows a cut-in where it falls, with the cut video after it', () => {
  // 'a' has been on for 20 minutes of its two hours when the list is asked for; a cut-in is an hour away.
  const plan = emptyPlan();
  plan.schedule.push(cleanEntry({ source: 'show', episodes: 1, at: '2026-12-29T13:00', repeat: 'none', mode: 'cut' }, () => 'c'));
  commit(plan, peekNext(plan, sc(now))); // 'a' is taken from the rotation
  const list = upcoming(plan, sc(now), 3, now, { videoId: 'a', from: 'rotation', position: 1200, duration: 7200 });
  assert.deepEqual(list.map((p) => [p.from, p.videoId]), [['schedule', 'e1'], ['held', 'a'], ['rotation', 'c']]);
  assert.equal(list[0].startsAt, localMs('2026-12-29T13:00'));
  assert.equal(Math.round(list[1].startSec), 1200 + 3600);
  // Without the cut-in mode it waits for the video to end.
  plan.schedule[0].mode = 'after';
  const waits = upcoming(plan, sc(now), 2, now, { videoId: 'a', from: 'rotation', position: 1200, duration: 7200 });
  assert.deepEqual(waits.map((p) => p.videoId), ['e1', 'c']);
  assert.ok(waits[0].startsAt > localMs('2026-12-29T13:00'));
});

test('the guide lists a week of showings with the episode each will play', () => {
  const plan = emptyPlan();
  plan.schedule.push(cleanEntry({ source: 'show', episodes: 1, at: '2026-12-28T18:00', repeat: 'daily', mode: 'cut' }, () => 'd'));
  plan.schedule.push(cleanEntry({ video: 'a', at: '2026-12-31T09:00', repeat: 'weekly' }, () => 'w'));
  plan.schedule.push(cleanEntry({ video: 'b', at: '2026-12-20T09:00', repeat: 'none' }, () => 'old'));
  const g = guide(plan, sc(now), now, now + 7 * 24 * HOUR);
  assert.equal(g.length, 8); // seven evenings and one Thursday morning; the one from last week is over
  assert.deepEqual(g.filter((x) => x.entryId === 'd').map((x) => x.videoIds[0]), ['e1', 'e2', 'e4', 'e5', 'e1', 'e2', 'e4']);
  assert.equal(g[0].at, localMs('2026-12-29T18:00'));
  assert.deepEqual(g.find((x) => x.entryId === 'w').videoIds, ['a']);
  assert.deepEqual(plan.marks, {}); // looking at the guide moves nothing
});

test('a channel as episodes runs from its first video, and a playlist keeps its parts in order', () => {
  const videos = {
    new: { id: 'new', title: 'Newest stream', sources: ['ch'], position: { ch: 0 } },
    mid: { id: 'mid', title: 'Middle stream', sources: ['ch', 'pl'], position: { ch: 1, pl: 0 } },
    old: { id: 'old', title: 'Oldest stream', sources: ['ch'], position: { ch: 2 } },
    p2: { id: 'p2', title: 'The Game - Part 2', sources: ['pl'], position: { pl: 1 } },
    p1: { id: 'p1', title: 'The Game - Part 1', sources: ['pl'], position: { pl: 2 } },
  };
  const sources = [{ id: 'ch', channel: true }, { id: 'pl' }];
  assert.deepEqual(sourceOrder('ch', videos, sources), ['old', 'mid', 'new']);
  assert.deepEqual(sourceOrder('pl', videos, sources), ['mid', 'p1', 'p2']);
  const ctx = { videos, sources, nowMs: 0 };
  assert.deepEqual(nextEpisodes({}, 'ch', 2, ctx), { ids: ['old', 'mid'], next: 'new' });
});

test('a playlist built newest first plays from its oldest video', () => {
  const at = Date.parse('2026-12-01') / 1000;
  const names = ['Nov 28th', 'Nov 21st', 'Nov 20th', 'Nov 9th', 'Nov 2nd'];
  const videos = Object.fromEntries(names.map((d, i) => [`v${i}`, { id: `v${i}`, title: `A stream | ${d} | VODs`, approxAt: at, sources: ['back', 'fwd'], position: { back: i, fwd: names.length - i } }]));
  assert.deepEqual(sourceOrder('back', videos, [{ id: 'back' }]), ['v4', 'v3', 'v2', 'v1', 'v0']);
  assert.deepEqual(sourceOrder('fwd', videos, [{ id: 'fwd' }]), ['v4', 'v3', 'v2', 'v1', 'v0']);
});

test('an order set by hand comes first, and videos added later go behind it', () => {
  const v = (id, pos, title) => [id, { id, title, sources: ['pl'], position: { pl: pos } }];
  const videos = Object.fromEntries([v('a', 0, 'First night'), v('b', 1, 'The long one'), v('c', 2, 'Learning tricks'), v('d', 3, 'The ending')]);
  const auto = sourceOrder('pl', videos, [{ id: 'pl' }]);
  assert.deepEqual(auto, ['a', 'b', 'c', 'd']);
  const sources = [{ id: 'pl', order: ['a', 'c', 'gone', 'b', 'c'] }];
  assert.deepEqual(sourceOrder('pl', videos, sources), ['a', 'c', 'b', 'd']);
  assert.deepEqual(nextEpisodes({ pl: 'c' }, 'pl', 2, { videos, sources, nowMs: 1 }).ids, ['c', 'b']);
  assert.deepEqual(sourceOrder('pl', videos, [{ id: 'pl', order: [] }]), auto);
});

test('a playlist with a repeating time keeps its episodes out of the rotation', () => {
  const vids = {
    one: { id: 'one', title: 'Game - Part 1', duration: 7200, enabled: true, sources: ['chan', 'show'] },
    two: { id: 'two', title: 'Game - Part 2', duration: 7200, enabled: true, sources: ['chan', 'show'] },
    odd: { id: 'odd', title: 'A night of chatting', duration: 7200, enabled: true, sources: ['chan'] },
  };
  const srcs = [{ id: 'chan', channel: true, rotation: true }, { id: 'show', rotation: false }];
  const weekly = { id: 'e', source: 'show', episodes: 1, at: '2026-12-26T12:00', repeat: 'weekly', mode: 'cut' };
  assert.deepEqual(rotationIds(vids, srcs, now, 600, []).sort(), ['odd', 'one', 'two']);
  assert.deepEqual(rotationIds(vids, srcs, now, 600, [weekly]), ['odd']);
  // One showing on one date, or the whole channel at a time, holds nothing back.
  assert.deepEqual(rotationIds(vids, srcs, now, 600, [{ ...weekly, repeat: 'none' }]).sort(), ['odd', 'one', 'two']);
  assert.deepEqual(rotationIds(vids, srcs, now, 600, [{ ...weekly, source: 'chan' }]).sort(), ['odd', 'one', 'two']);
  // With nothing else to play, a show's episodes fill the time between its showings.
  const only = { one: vids.one, two: vids.two };
  assert.deepEqual(rotationIds(only, srcs, now, 600, [weekly]).sort(), ['one', 'two']);
});

test('a showing waits for the one before it, and is left out when that runs past the grace', () => {
  const vids = {
    long: { id: 'long', title: 'A long night', duration: 5 * 3600, sources: ['a'], position: { a: 0 } },
    next: { id: 'next', title: 'The next show', duration: 3600, sources: ['b'], position: { b: 0 } },
    third: { id: 'third', title: 'A third show', duration: 3600, sources: ['c'], position: { c: 0 } },
    odd: { id: 'odd', title: 'A random stream', duration: 9 * 3600, sources: ['rot'] },
  };
  const srcs = [{ id: 'a', rotation: false }, { id: 'b', rotation: false }, { id: 'c', rotation: false }, { id: 'rot', rotation: true }];
  const plan = emptyPlan();
  const add = (source, at) => plan.schedule.push(cleanEntry({ source, episodes: 1, at, repeat: 'weekly', mode: 'cut' }, () => source));
  add('a', '2026-12-30T12:00'); // on until 5 PM
  add('b', '2026-12-30T16:00'); // an hour late: it waits
  add('c', '2026-12-30T14:30'); // two and a half hours late: left out
  const c = (nowMs) => ({ videos: vids, sources: srcs, nowMs, minSec: 600, order: 'oldest', graceMs: 2 * HOUR });
  const g = guide(plan, c(now), now, now + 2 * 24 * HOUR);
  const by = Object.fromEntries(g.map((x) => [x.entryId, x]));
  assert.equal(by.a.startsAt, localMs('2026-12-30T12:00'));
  assert.equal(by.c.skipped, true);
  assert.equal(by.b.startsAt, localMs('2026-12-30T17:00'));
  assert.equal(by.b.seconds, 3600);
  // The same on air: at 4 PM the first showing is on, so nothing cuts in; when it ends the one that waited plays.
  const at4 = localMs('2026-12-30T16:00');
  plan.schedule.find((e) => e.id === 'a').lastFired = '2026-12-30T12:00';
  plan.schedule.find((e) => e.id === 'c').lastFired = '2026-12-30T14:30';
  assert.equal(cutDue(plan, c(at4), 'long', 'schedule'), null);
  assert.equal(cutDue(plan, c(at4), 'odd', 'rotation').videoId, 'next');
  assert.equal(peekNext(plan, c(localMs('2026-12-30T17:00'))).videoId, 'next');
});

// ---- repeat showings: the same videos again some hours later, for other time zones ----
const again = (extra = {}) => cleanEntry({ source: 's2', episodes: 1, at: '2026-12-29T10:00', repeat: 'weekly', mode: 'cut', again: [8, 16], ...extra }, () => 'r');
const at = (text) => localMs(text);

test('the hours a showing comes round again are cleaned', () => {
  assert.deepEqual(again({ again: '16, 8 8 0 0.5 99 12.3' }).again, [8, 12.25, 16]);
  assert.deepEqual(again({ again: [30], repeat: 'daily' }).again, undefined);
  assert.deepEqual(again({ again: [30] }).again, [30]);
  assert.deepEqual(again({ again: [1, 2, 3, 4, 5, 6] }).again, [1, 2, 3, 4]);
  assert.equal(again({ againMaxMin: 240 }).againMaxMin, 240);
  assert.equal(again({ againMaxMin: 99999 }).againMaxMin, 1440);
  assert.equal(again().againMaxMin, 0);
  const plain = cleanEntry({ source: 's2', episodes: 1, at: '2026-12-29T10:00' }, () => 'p');
  assert.equal('again' in plain, false);
  assert.equal('againMaxMin' in plain, false);
});

test('a showing comes round again with the same episode, and the playlist moves on once', () => {
  const plan = { ...emptyPlan(), schedule: [again()] };
  let pick = peekNext(plan, ctx(at('2026-12-29T10:00')));
  assert.deepEqual([pick.from, pick.videoId, pick.again], ['schedule', 'p1', undefined]);
  commit(plan, pick);
  assert.equal(plan.marks.s2, 'p2');
  assert.deepEqual(plan.schedule[0].shown, { occ: at('2026-12-29T10:00'), ids: ['p1'], done: [] });
  // Until its hour nothing of it is due.
  assert.equal(peekNext(plan, ctx(at('2026-12-29T17:59'))).from, 'rotation');
  assert.equal(cutDue(plan, ctx(at('2026-12-29T17:59')), 'a', 'rotation'), null);
  // Eight hours on it cuts in like the first showing did, with the same video.
  pick = cutDue(plan, ctx(at('2026-12-29T18:00')), 'a', 'rotation');
  assert.deepEqual([pick.videoId, pick.again, pick.mode, pick.mark], ['p1', 8, 'cut', undefined]);
  commit(plan, pick);
  assert.equal(plan.marks.s2, 'p2');
  assert.deepEqual(plan.schedule[0].shown.done, [8]);
  assert.equal(plan.schedule[0].lastFired, '2026-12-29T10:00');
  assert.equal(peekNext(plan, ctx(at('2026-12-29T18:05'))).from, 'rotation');
  // Sixteen hours on, the next morning, once more.
  pick = peekNext(plan, ctx(at('2026-12-30T02:00')));
  assert.deepEqual([pick.videoId, pick.again], ['p1', 16]);
  commit(plan, pick);
  assert.equal(peekNext(plan, ctx(at('2026-12-30T02:01'))).from, 'rotation');
  // The week after, the next episode, and its own repeat showings.
  pick = peekNext(plan, ctx(at('2027-01-05T10:00')));
  assert.deepEqual([pick.videoId, pick.again], ['p2', undefined]);
  commit(plan, pick);
  assert.deepEqual(plan.schedule[0].shown, { occ: at('2027-01-05T10:00'), ids: ['p2'], done: [] });
  assert.equal(peekNext(plan, ctx(at('2027-01-05T18:00'))).videoId, 'p2');
});

test('a showing of two episodes comes round again whole', () => {
  const plan = { ...emptyPlan(), schedule: [again({ episodes: 2, again: [8] })] };
  commit(plan, peekNext(plan, ctx(at('2026-12-29T10:00'))));
  commit(plan, peekNext(plan, ctx(at('2026-12-29T12:00')))); // its second episode
  assert.deepEqual(plan.rest, []);
  const pick = peekNext(plan, ctx(at('2026-12-29T18:00')));
  assert.deepEqual([pick.videoId, pick.rest, pick.again], ['p1', ['p2'], 8]);
  commit(plan, pick);
  assert.deepEqual(peekNext(plan, ctx(at('2026-12-29T20:00'))), { from: 'schedule', videoId: 'p2', part: true });
});

test('one that is too long is not shown again, and one missed by more than the grace is not shown late', () => {
  const long = { ...emptyPlan(), schedule: [again({ againMaxMin: 90 })] }; // the episode runs two hours
  commit(long, peekNext(long, ctx(at('2026-12-29T10:00'))));
  assert.equal(peekNext(long, ctx(at('2026-12-29T18:00'))).from, 'rotation');
  assert.equal(guide(long, ctx(at('2026-12-29T12:00')), at('2026-12-29T12:00'), at('2026-12-30T12:00')).length, 0);
  const fits = { ...emptyPlan(), schedule: [again({ againMaxMin: 120 })] };
  commit(fits, peekNext(fits, ctx(at('2026-12-29T10:00'))));
  assert.equal(peekNext(fits, ctx(at('2026-12-29T18:00'))).again, 8);
  // Two hours and a minute late: left out. The later one is still shown.
  assert.equal(peekNext(fits, ctx(at('2026-12-29T20:01'), { graceMs: 2 * HOUR })).from, 'rotation');
  assert.equal(peekNext(fits, ctx(at('2026-12-30T02:00'), { graceMs: 2 * HOUR })).again, 16);
  // A video that can no longer play is not shown again either.
  const gone = { ...videos, p1: { ...videos.p1, enabled: false } };
  assert.equal(peekNext(fits, { ...ctx(at('2026-12-29T18:00')), videos: gone }).from, 'rotation');
});

test('the guide lists the repeat showings with the same videos, each waiting its turn', () => {
  const plan = { ...emptyPlan(), schedule: [again()] };
  const from = at('2026-12-29T09:00');
  let g = guide(plan, ctx(from), from, from + 8 * 24 * HOUR);
  assert.deepEqual(g.slice(0, 4).map((x) => [x.at, x.again, x.videoIds.join()]), [
    [at('2026-12-29T10:00'), undefined, 'p1'],
    [at('2026-12-29T18:00'), 8, 'p1'],
    [at('2026-12-30T02:00'), 16, 'p1'],
    [at('2027-01-05T10:00'), undefined, 'p2'],
  ]);
  assert.equal(g.length, 6);
  assert.deepEqual(plan.marks, {});
  // Once it has been on, what is left of its repeat showings is still listed.
  commit(plan, peekNext(plan, ctx(at('2026-12-29T10:00'))));
  commit(plan, peekNext(plan, ctx(at('2026-12-29T18:00'))));
  const later = at('2026-12-29T21:00');
  g = guide(plan, ctx(later), later, later + 24 * HOUR);
  assert.deepEqual(g.map((x) => [x.at, x.again, x.videoIds.join()]), [[at('2026-12-30T02:00'), 16, 'p1']]);
  // A repeat showing waits for a showing that is still on, and is left out past the grace.
  const busy = { ...emptyPlan(), schedule: [again({ again: [1, 3] })] }; // two hours long: an hour on it is still playing
  g = guide(busy, ctx(from, { graceMs: 30 * 60000 }), from, from + 24 * HOUR);
  assert.deepEqual(g.map((x) => [x.again, x.skipped, x.startsAt]), [
    [undefined, false, at('2026-12-29T10:00')],
    [1, true, at('2026-12-29T11:00')],
    [3, false, at('2026-12-29T13:00')],
  ]);
});

test('what is coming up counts a repeat showing as the cut-in it is', () => {
  const plan = { ...emptyPlan(), schedule: [again({ again: [3] })] };
  commit(plan, peekNext(plan, ctx(at('2026-12-29T10:00'))));
  // 12:00: the first showing is over, a rotation video (two hours) starts and is cut at 13:00.
  const list = upcoming(plan, ctx(at('2026-12-29T12:00')), 3, at('2026-12-29T12:00'));
  assert.deepEqual(list.map((p) => [p.from, p.videoId, p.startsAt]), [
    ['rotation', 'a', at('2026-12-29T12:00')],
    ['schedule', 'p1', at('2026-12-29T13:00')],
    ['held', 'a', at('2026-12-29T15:00') + 1000],
  ]);
  assert.equal(list[2].startSec, 3600);
});

test('a one-time showing stays on the schedule until its repeat showings are over', () => {
  const plan = { ...emptyPlan(), schedule: [again({ repeat: 'none', video: 'p1', source: undefined, again: [8] })] };
  commit(plan, peekNext(plan, ctx(at('2026-12-29T10:00'))));
  assert.equal(plan.schedule.length, 1);
  assert.equal(peekNext(plan, ctx(at('2026-12-29T10:30'))).from, 'rotation'); // it is not due a second time
  assert.equal(tidySchedule(plan, at('2026-12-29T12:00'), 2 * HOUR), false);
  commit(plan, peekNext(plan, ctx(at('2026-12-29T18:00'))));
  assert.equal(plan.schedule.length, 0);
  // One whose repeat showing was missed is dropped once the grace has passed.
  const missed = { ...emptyPlan(), schedule: [again({ repeat: 'none', again: [8] })] };
  commit(missed, peekNext(missed, ctx(at('2026-12-29T10:00'))));
  assert.equal(tidySchedule(missed, at('2026-12-29T19:59'), 2 * HOUR), false);
  assert.equal(tidySchedule(missed, at('2026-12-29T20:01'), 2 * HOUR), true);
  assert.equal(missed.schedule.length, 0);
  // Weekly entries, and one-time ones still to come, are never dropped.
  const kept = { ...emptyPlan(), schedule: [again(), cleanEntry({ video: 'p1', at: '2027-01-01T10:00' }, () => 'k')] };
  assert.equal(tidySchedule(kept, at('2026-12-29T20:01'), 2 * HOUR), false);
});

// ---- fill-ins: showings that play only when they are over before the next showing ----
const fill = (extra = {}) => cleanEntry({ source: 's2', episodes: 1, at: '2026-12-29T10:00', repeat: 'weekly', mode: 'cut', fill: true, ...extra }, () => 'f');
const wall = (time, extra = {}) => cleanEntry({ video: 'b', at: time, mode: 'cut', ...extra }, () => 'w');

test('a fill-in is marked only when asked for', () => {
  assert.equal(fill().fill, true);
  assert.equal('fill' in again(), false);
  assert.equal('fill' in cleanEntry({ video: 'a', at: '2026-12-29T10:00', fill: 0 }, () => 'x'), false);
});

test('a fill-in plays when it is over by the next showing, and not when it would run into it', () => {
  // Two hours of video at 10:00, the next showing at noon: it just fits.
  const plan = { ...emptyPlan(), schedule: [fill(), wall('2026-12-29T12:00')] };
  const pick = cutDue(plan, ctx(at('2026-12-29T10:00')), 'a', 'rotation');
  assert.deepEqual([pick.videoId, pick.mode, pick.mark.next], ['p1', 'cut', 'p2']);
  // A minute later it would run past noon: the rotation carries on and nothing cuts in.
  assert.equal(peekNext(plan, ctx(at('2026-12-29T10:01'))).from, 'rotation');
  assert.equal(cutDue(plan, ctx(at('2026-12-29T10:01')), 'a', 'rotation'), null);
  assert.equal(peekNext(plan, ctx(at('2026-12-29T11:59'))).from, 'rotation');
  // The showing itself is not held up, and the playlist has not moved: the week after, the same episode.
  assert.equal(peekNext(plan, ctx(at('2026-12-29T12:00'))).videoId, 'b');
  assert.equal(plan.marks.s2, undefined);
  commit(plan, peekNext(plan, ctx(at('2026-12-29T12:00'))));
  assert.equal(peekNext(plan, ctx(at('2027-01-05T10:00'))).videoId, 'p1');
  // With no other showing set there is always room.
  assert.equal(peekNext({ ...emptyPlan(), schedule: [fill()] }, ctx(at('2026-12-29T11:30'))).videoId, 'p1');
});

test('a showing that is waiting comes before a fill-in, and another fill-in is not in its way', () => {
  // Both are due at 10:40 (the video before ran over): the showing plays, the fill-in does not.
  const plan = { ...emptyPlan(), schedule: [fill(), wall('2026-12-29T10:30')] };
  assert.equal(peekNext(plan, ctx(at('2026-12-29T10:40'))).videoId, 'b');
  // A second fill-in an hour later does not count as the next showing.
  const two = { ...emptyPlan(), schedule: [fill(), fill({ at: '2026-12-29T11:00', source: undefined, video: 'c', id: 'f2' })] };
  assert.equal(peekNext(two, ctx(at('2026-12-29T10:00'))).videoId, 'p1');
});

test('a repeat showing still to come is the next showing too, unless it is too long to be shown', () => {
  const first = (extra = {}) => cleanEntry({ video: 'b', at: '2026-12-29T03:00', repeat: 'weekly', mode: 'cut', again: [8], ...extra }, () => 'x');
  const plan = { ...emptyPlan(), schedule: [fill(), first()] };
  commit(plan, peekNext(plan, ctx(at('2026-12-29T03:00'))));
  // Its repeat is at 11:00, an hour into the fill-in.
  assert.equal(peekNext(plan, ctx(at('2026-12-29T10:00'))).from, 'rotation');
  const long = { ...emptyPlan(), schedule: [fill(), first({ againMaxMin: 60 })] };
  commit(long, peekNext(long, ctx(at('2026-12-29T03:00'))));
  assert.equal(peekNext(long, ctx(at('2026-12-29T10:00'))).videoId, 'p1');
});

test('the guide lists a fill-in with no room as left out, and its playlist waits', () => {
  const plan = { ...emptyPlan(), schedule: [fill(), wall('2026-12-29T11:00')] };
  const from = at('2026-12-29T00:00');
  const g = guide(plan, ctx(from), from, from + 8 * 24 * HOUR).filter((x) => x.entryId === 'f');
  assert.deepEqual(g.map((x) => [x.skipped, !!x.noRoom, x.videoIds]), [[true, true, []], [false, false, ['p1']]]);
  // One that waits for the showing before it is measured from when it would really start.
  const late = { ...emptyPlan(), schedule: [fill({ at: '2026-12-29T10:30' }), cleanEntry({ video: 'a', at: '2026-12-29T09:00', mode: 'cut' }, () => 'v'), wall('2026-12-29T12:45')] };
  const row = guide(late, ctx(from), from, from + 24 * HOUR).find((x) => x.entryId === 'f');
  assert.deepEqual([row.skipped, row.noRoom], [true, true]); // 11:00 to 13:00 runs past 12:45
  late.schedule[2].at = '2026-12-29T13:00';
  const fits = guide(late, ctx(from), from, from + 24 * HOUR).find((x) => x.entryId === 'f');
  assert.deepEqual([fits.skipped, fits.startsAt, fits.videoIds], [false, at('2026-12-29T11:00'), ['p1']]);
});

test('what is coming up is not cut by a fill-in that has no room', () => {
  const plan = { ...emptyPlan(), schedule: [fill(), cleanEntry({ video: 'p2', at: '2026-12-29T11:30', mode: 'cut' }, () => 'w')] };
  const list = upcoming(plan, ctx(at('2026-12-29T09:00')), 3, at('2026-12-29T09:00'));
  assert.deepEqual(list.map((p) => [p.from, p.videoId]), [['rotation', 'a'], ['rotation', 'c'], ['schedule', 'p2']]);
  assert.equal(list[2].startsAt, at('2026-12-29T11:30'));
  // With room it cuts in as any showing does.
  const roomy = { ...emptyPlan(), schedule: [fill(), cleanEntry({ video: 'p2', at: '2026-12-29T12:00', mode: 'cut' }, () => 'w')] };
  assert.deepEqual(upcoming(roomy, ctx(at('2026-12-29T09:00')), 2, at('2026-12-29T09:00')).map((p) => [p.from, p.videoId, p.startsAt]), [['rotation', 'a', at('2026-12-29T09:00')], ['schedule', 'p1', at('2026-12-29T10:00')]]);
});
