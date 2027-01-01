// What plays next: the queue (what somebody asked for by hand), then a scheduled video that
// is due, then a video that was cut off by a scheduled one, then the rotation.
// Pure. The plan is plain data:
//   queue:    [videoId]                      play these next, in order
//   schedule: [{ id, video | source, episodes, at, repeat, mode, lastFired, again, againMaxMin, shown, fill }]
//             at 'YYYY-MM-DDTHH:MM' on this machine's clock; repeat none | daily | weekly;
//             mode after (when the current video ends) | cut (at that minute);
//             episodes, for a playlist: 0 the whole playlist first to last, N the next N
//             episodes from where the playlist left off
//             again: hours after a showing at which the same videos are shown once more
//             (for viewers in other time zones), only when they come to no more than
//             againMaxMin minutes (0: whatever their length); shown: { occ, ids, done } is
//             the last showing, kept for that: its time, its videos, the hours already shown
//             fill: a fill-in. It plays only when it is over before the next showing that
//             is not a fill-in starts, so it never makes one late; otherwise it is left out
//             that time and its playlist does not move on
//   marks:    { sourceId: videoId }          each playlist's next episode
//   rest:     [videoId]                      the episodes still to come of the showing that is on
//   held:     { videoId, position }          the video a cut-in interrupted; it carries on after
// A showing is never cut off by another showing: one whose time comes while an earlier one is
// still on starts when that one ends, or not at all if that is later than the grace.
// Wherever videos are put in an order (the rotation, a playlist), the parts of one
// playthrough are kept in part order: see series.js.
//   bag:      [videoId]                      what is left of this pass through the rotation
//   seen:     [videoId]                      every video this pass has held
// With whole random streams (ctx.whole) nothing is ever cut off: a random stream plays to its
// end, and the showings whose time came while it was on play after it, in the order of their
// times, however late that makes them. The schedule catches up through its own openings, and
// the next random stream starts only when no showing is waiting.
//   floor:    ms                             the last moment no showing was waiting. A showing
//                                            set for after it is played however late it is
//   onAt:     ms                             when the stream was last known to be on

import { inPartOrder, readTitle } from './series.js';

export const ORDERS = ['shuffle', 'newest', 'oldest'];
const DAY = 86400000;
const HOUR = 3600000;

export function emptyPlan() {
  return { queue: [], schedule: [], bag: [], seen: [], marks: {}, rest: [], held: null };
}

export function localMs(text) {
  const m = String(text || '').match(/^(\d{4})-(\d\d)-(\d\d)T(\d\d):(\d\d)$/);
  if (!m) return NaN;
  return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5])).getTime();
}

function dayKey(ms) {
  const t = new Date(ms);
  return `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, '0')}-${String(t.getDate()).padStart(2, '0')}`;
}

// The latest time at or before now that the entry was meant to start, or NaN.
export function lastOccurrence(entry, nowMs) {
  const first = localMs(entry.at);
  if (!Number.isFinite(first) || first > nowMs) return NaN;
  if (entry.repeat !== 'daily' && entry.repeat !== 'weekly') return first;
  const step = entry.repeat === 'weekly' ? 7 : 1;
  const start = new Date(first);
  const now = new Date(nowMs);
  // Counted in calendar days so a clock change does not move the time of day.
  const days = Math.round((new Date(now.getFullYear(), now.getMonth(), now.getDate()) - new Date(start.getFullYear(), start.getMonth(), start.getDate())) / DAY);
  let n = Math.floor(days / step) * step;
  const at = (k) => new Date(start.getFullYear(), start.getMonth(), start.getDate() + k, start.getHours(), start.getMinutes()).getTime();
  if (at(n) > nowMs) n -= step;
  return n < 0 ? NaN : at(n);
}

export function nextOccurrence(entry, nowMs) {
  const first = localMs(entry.at);
  if (!Number.isFinite(first)) return NaN;
  if (first > nowMs) return first;
  if (entry.repeat !== 'daily' && entry.repeat !== 'weekly') return NaN;
  const step = entry.repeat === 'weekly' ? 7 : 1;
  const last = lastOccurrence(entry, nowMs);
  const t = new Date(last);
  return new Date(t.getFullYear(), t.getMonth(), t.getDate() + step, t.getHours(), t.getMinutes()).getTime();
}

// Is a showing set for `occ` still to be played at `ms`. Within the grace it always is.
// With whole random streams one set for after the floor is too, however late it has become:
// it has been waiting for what was on. A fill-in never waits like that.
function stillDue(occ, ms, graceMs, floor, fill) {
  return ms - occ <= graceMs || (!fill && occ >= floor);
}

// The floor of a plan as the rules above read it: none unless streams play whole.
const floorOf = (plan, ctx) => (ctx.whole && Number.isFinite(plan.floor) ? plan.floor : Infinity);

// Called while the stream is on, each time a video is chosen and every half minute. After a
// break longer than the grace (the stream was off, or this machine was) the showings that
// came due meanwhile are not caught up on, only the ones the grace still covers.
export function stillOn(plan, nowMs, graceMs = 2 * HOUR) {
  if (!(nowMs - plan.onAt <= graceMs)) plan.floor = Math.max(Number(plan.floor) || 0, nowMs - graceMs);
  plan.onAt = nowMs;
  return plan;
}

// Entries whose time has come and that have not been played for that time. One missed by
// more than the grace is not played late, unless it is waiting behind a whole random stream
// (floor: see stillDue).
export function dueEntries(schedule, nowMs, graceMs, floor = Infinity) {
  const out = [];
  for (const entry of schedule || []) {
    const occ = lastOccurrence(entry, nowMs);
    if (!Number.isFinite(occ)) continue;
    if (!stillDue(occ, nowMs, graceMs, floor, entry.fill)) continue;
    if (entry.lastFired === dayKey(occ) + 'T' + entry.at.slice(11)) continue;
    out.push({ entry, occ });
  }
  return out.sort((a, b) => a.occ - b.occ);
}

export function firedKey(entry, occ) {
  return dayKey(occ) + 'T' + entry.at.slice(11);
}

const againOf = (entry) => (Array.isArray(entry.again) ? entry.again : []);
const repeats = (entry) => entry.repeat === 'daily' || entry.repeat === 'weekly';

// The videos of a showing that may be shown again: the ones that can still play, or none
// when together they run longer than the entry allows.
function againIds(entry, ids, ctx) {
  const can = (ids || []).filter((id) => playable(ctx.videos[id], ctx.nowMs, 0));
  const seconds = can.reduce((sum, id) => sum + (ctx.videos[id].duration || 0), 0);
  return entry.againMaxMin > 0 && seconds > entry.againMaxMin * 60 ? [] : can;
}

// The times a showing that has been on comes round again and has not yet: [{ entry, occ, again, ids }].
function againTimes(schedule, ctx) {
  const out = [];
  for (const entry of schedule || []) {
    const s = entry.shown;
    if (!s || !againOf(entry).length) continue;
    const ids = againIds(entry, s.ids, ctx);
    if (!ids.length) continue;
    for (const h of againOf(entry)) if (!(s.done || []).includes(h)) out.push({ entry, occ: s.occ + h * HOUR, again: h, ids });
  }
  return out;
}

const secondsOf = (ids, videos) => (ids || []).reduce((sum, id) => sum + ((videos[id] || {}).duration || 0), 0);

// When the next showing that is not a fill-in starts, seen from a moment. One that is due
// and waiting counts as starting at that moment. Infinity with none.
function wallAfter(schedule, ms, ctx) {
  const graceMs = ctx.graceMs ?? 2 * HOUR;
  const floor = ctx.floor ?? Infinity;
  let wall = Infinity;
  for (const e of schedule || []) {
    if (e.fill) continue;
    const occ = lastOccurrence(e, ms);
    if (Number.isFinite(occ) && stillDue(occ, ms, graceMs, floor) && e.lastFired !== firedKey(e, occ)) return ms;
    const t = nextOccurrence(e, ms);
    if (t < wall) wall = t;
  }
  for (const a of againTimes(schedule, { ...ctx, nowMs: ms })) {
    if (a.entry.fill) continue;
    if (a.occ > ms) wall = Math.min(wall, a.occ);
    else if (stillDue(a.occ, ms, graceMs, floor)) return ms;
  }
  return wall;
}

// May these videos of an entry start at this moment. Anything but a fill-in always may.
function hasRoom(schedule, entry, ids, ms, ctx) {
  return !entry.fill || ms + secondsOf(ids, ctx.videos) * 1000 <= wallAfter(schedule, ms, ctx);
}

// Drops a one-time entry that has been on and has no repeat showing left to come. Says
// whether it dropped any.
export function tidySchedule(plan, nowMs, graceMs, floor = Infinity) {
  const before = (plan.schedule || []).length;
  plan.schedule = (plan.schedule || []).filter((e) => {
    if (repeats(e) || !e.lastFired) return true;
    const s = e.shown;
    return !!s && againOf(e).some((h) => !(s.done || []).includes(h) && stillDue(s.occ + h * HOUR, nowMs, graceMs, floor, e.fill));
  });
  return plan.schedule.length !== before;
}

// May this video play at all. Shorts and clips under the shortest length never do.
export function playable(video, nowMs, minSec = 0) {
  if (!video || video.enabled === false || video.short) return false;
  if (video.inside) return false; // it plays as part of the recording another video stands for
  if (video.failedUntil && video.failedUntil > nowMs) return false;
  if (video.duration != null && video.duration < minSec) return false;
  return true;
}

// The videos the rotation draws from: playable, and in at least one source that feeds it.
// A playlist with a repeating time on the schedule keeps its episodes for that time, so a
// part does not turn up at random ahead of the one its showings have reached. A whole
// channel on the schedule keeps nothing back. When that would leave nothing at all to play
// between showings (one folder, and it is on the schedule), the episodes are not kept back:
// something playing matters more than the order of a show.
export function rotationIds(videos, sources, nowMs, minSec = 0, schedule = []) {
  const feeding = new Set((sources || []).filter((s) => s.rotation !== false).map((s) => s.id));
  const channels = new Set((sources || []).filter((s) => s.channel).map((s) => s.id));
  const shows = new Set((schedule || []).filter((e) => e.source && (e.repeat === 'daily' || e.repeat === 'weekly') && !channels.has(e.source)).map((e) => e.source));
  const fed = Object.values(videos || {}).filter((v) => playable(v, nowMs, minSec) && (v.sources || []).some((id) => feeding.has(id)));
  const free = fed.filter((v) => !(v.sources || []).some((id) => shows.has(id)));
  return (free.length ? free : fed).map((v) => v.id);
}

function when(video) {
  return Number(video.liveAt || video.approxAt || video.fileAt || 0);
}

// Keeps the bag in step with the rotation: drops what may no longer play and adds what is
// new. When the bag runs low the next pass is put behind it straight away, so the next few
// videos are always decided and can be downloaded ahead. random() is passed in so tests can fix it.
export function refillBag(plan, ids, videos, order = 'shuffle', random = Math.random, minLength = 8, rank = when) {
  const allowed = new Set(ids);
  plan.bag = (plan.bag || []).filter((id) => allowed.has(id));
  plan.seen = (plan.seen || []).filter((id) => allowed.has(id));
  const dir = order === 'oldest' ? 1 : -1;
  const byDate = (a, b) => dir * (when(videos[a]) - when(videos[b])) || (a < b ? -1 : 1);
  const seen = new Set(plan.seen);
  const fresh = ids.filter((id) => !seen.has(id));
  // With nothing in the bag there is no order to keep, so the fill below shuffles the lot.
  if (fresh.length && plan.bag.length) {
    if (order === 'shuffle') {
      // A new video lands anywhere but the very front, which may already be downloading.
      for (const id of fresh) {
        const from = Math.min(plan.bag.length, 3);
        plan.bag.splice(from + Math.floor(random() * (plan.bag.length - from + 1)), 0, id);
      }
    } else {
      plan.bag = plan.bag.concat(fresh).sort(byDate);
    }
    plan.seen = plan.seen.concat(fresh);
    plan.bag = inPartOrder(plan.bag, videos, rank);
  }
  // A bag made before parts were kept in order is put right once.
  if (plan.parts !== 2) {
    plan.bag = inPartOrder(plan.bag, videos, rank);
    plan.parts = 2;
  }
  if (plan.bag.length < minLength && ids.length > plan.bag.length) {
    const held = new Set(plan.bag);
    let next = ids.filter((id) => !held.has(id));
    if (order === 'shuffle') {
      for (let i = next.length - 1; i > 0; i -= 1) {
        const j = Math.floor(random() * (i + 1));
        [next[i], next[j]] = [next[j], next[i]];
      }
      // The pass does not open with the video that just played.
      const before = plan.bag.length ? plan.bag[plan.bag.length - 1] : plan.last;
      if (next.length > 1 && next[0] === before) [next[0], next[1]] = [next[1], next[0]];
    } else {
      next.sort(byDate);
    }
    // Only the new pass is put in part order: what is left of the last one plays out first.
    next = inPartOrder(next, videos, rank);
    plan.bag = plan.bag.concat(next);
    plan.seen = [...plan.bag];
  }
  return plan;
}

function sourceVideos(sourceId, videos, nowMs, minSec, sources) {
  return sourceOrder(sourceId, videos, sources).filter((id) => playable(videos[id], nowMs, minSec));
}

// Fills the rotation in the plan itself and says whether that changed it. The lists the page
// and the downloader read are worked out on copies, so without this a plan that was never
// played from would be shuffled afresh for every reader.
export function settleBag(plan, ctx) {
  const before = JSON.stringify([plan.bag || [], plan.seen || []]);
  refillBag(plan, rotationIds(ctx.videos, ctx.sources, ctx.nowMs, ctx.minSec || 0, plan.schedule), ctx.videos, ctx.order, ctx.random, 8, madeFirst(ctx.sources));
  return JSON.stringify([plan.bag, plan.seen]) !== before;
}

// Every video of a playlist in its own order, whether or not it may play. A whole channel
// is listed newest first, so as episodes it runs the other way: from its first video on.
// So is a playlist that was built newest first, which shows in the days its titles name.
// An order set by hand (the source's `order`) comes before all of that: its videos first, as
// listed, then any the playlist has gained since, in the order worked out here.
export function sourceOrder(sourceId, videos, sources) {
  const auto = readOrder(sourceId, videos, sources);
  const src = (sources || []).find((s) => s.id === sourceId);
  if (!src || !Array.isArray(src.order) || !src.order.length) return auto;
  const there = new Set(auto);
  const hand = [...new Set(src.order)].filter((id) => there.has(id));
  const placed = new Set(hand);
  return [...hand, ...auto.filter((id) => !placed.has(id))];
}

function readOrder(sourceId, videos, sources) {
  const channel = (sources || []).some((s) => s.id === sourceId && s.channel);
  const listed = Object.values(videos || {})
    .filter((v) => (v.sources || []).includes(sourceId))
    .sort((a, b) => ((a.position || {})[sourceId] ?? 1e9) - ((b.position || {})[sourceId] ?? 1e9) || (a.id < b.id ? -1 : 1));
  let later = 0;
  let earlier = 0;
  const days = listed.map((v) => readTitle(v).day).filter(Boolean);
  for (let i = 1; i < days.length; i += 1) {
    if (days[i] > days[i - 1]) later += 1;
    else if (days[i] < days[i - 1]) earlier += 1;
  }
  if (channel || (earlier >= 2 && !later) || (earlier >= 3 && earlier > later * 2)) listed.reverse();
  const numbered = channel ? null : byNumber(listed);
  if (numbered) return numbered.map((v) => v.id);
  const at = new Map(listed.map((v, i) => [v.id, i]));
  return inPartOrder(listed.map((v) => v.id), videos, (v) => at.get(v.id));
}

// A playlist that numbers its own videos, wherever in the title the number is ("THE EPIC
// FINALE - VOD - Silent Hill f - Part 4"): those videos by their numbers, or null when it is
// not one. It is one when no title has a date, at least two have a part number, no number
// is there twice, and at most one video has none (taken as the first part when no other
// is). Such a playlist is often kept newest first on YouTube, which played its finale first.
function byNumber(listed) {
  const read = listed.map((v) => readTitle(v));
  if (read.some((r) => r.day || (r.part && r.days))) return null;
  const parts = read.map((r) => r.part).filter(Boolean);
  const loose = read.length - parts.length;
  if (parts.length < 2 || new Set(parts).size !== parts.length) return null;
  if (loose > 1 || (loose === 1 && parts.includes(1))) return null;
  const no = new Map(listed.map((v, i) => [v.id, read[i].part || 1]));
  return [...listed].sort((a, b) => no.get(a.id) - no.get(b.id));
}

// Which of two videos was made first, for the rotation: lower is earlier. A channel lists its
// newest video first, a playlist and a folder their first; anything else goes by its date.
export function madeFirst(sources) {
  const channels = new Set((sources || []).filter((s) => s.channel).map((s) => s.id));
  return (video) => {
    const places = Object.entries(video.position || {});
    const inChannel = places.find(([id]) => channels.has(id));
    if (inChannel) return -inChannel[1];
    return places.length && places[0][1] < 1e9 ? places[0][1] : when(video);
  };
}

// The next `count` episodes of a playlist from its mark, going back to the start after the
// last one. A video that may not play is passed over. `next` is the mark afterwards.
export function nextEpisodes(marks, sourceId, count, ctx) {
  const all = sourceOrder(sourceId, ctx.videos, ctx.sources);
  if (!all.length) return { ids: [], next: '' };
  const from = Math.max(0, all.indexOf((marks || {})[sourceId]));
  const ids = [];
  let i = from;
  for (let looked = 0; looked < all.length && ids.length < count; looked += 1) {
    const id = all[i % all.length];
    if (playable(ctx.videos[id], ctx.nowMs, ctx.minSec || 0)) ids.push(id);
    i += 1;
  }
  return { ids, next: all[i % all.length] };
}

// The videos a showing of an entry would play at ctx.nowMs: { ids, mark }, the mark being
// where its playlist would stand afterwards.
function showingIds(marks, entry, ctx) {
  const { videos, nowMs, minSec = 0 } = ctx;
  if (entry.source && entry.episodes > 0) {
    const { ids, next } = nextEpisodes(marks, entry.source, entry.episodes, ctx);
    return { ids, mark: { source: entry.source, next } };
  }
  if (entry.source) return { ids: sourceVideos(entry.source, videos, nowMs, minSec, ctx.sources) };
  return { ids: playable(videos[entry.video], nowMs, 0) ? [entry.video] : [] };
}

// What would play now, without changing the plan. ctx: { videos, sources, nowMs, graceMs, minSec, order, random, whole }
// With whole random streams the pick carries the moment it was made (at): the plan keeps it.
export function peekNext(plan, ctx) {
  const pick = choose(plan, ctx);
  return pick && ctx.whole ? { ...pick, at: ctx.nowMs } : pick;
}

function choose(plan, ctx) {
  const { videos, nowMs, minSec = 0 } = ctx;
  const showing = chooseShowing(plan, ctx);
  // The queue is what somebody asked for by hand (Play next, Play now, !queue), so it goes
  // ahead of everything, a showing that is waiting included. `ahead` marks a pick made while
  // one was waiting: the showing still plays afterwards.
  const q = (plan.queue || []).findIndex((id) => playable(videos[id], nowMs, 0));
  if (q >= 0) return { from: 'queue', videoId: plan.queue[q], index: q, ...(showing ? { ahead: true } : {}) };
  if (showing) return showing;
  if (plan.held && playable(videos[plan.held.videoId], nowMs, 0)) return { from: 'held', videoId: plan.held.videoId, startSec: plan.held.position || 0 };
  refillBag(plan, rotationIds(videos, ctx.sources, nowMs, minSec, plan.schedule), videos, ctx.order, ctx.random, 8, madeFirst(ctx.sources));
  if (plan.bag.length) return { from: 'rotation', videoId: plan.bag[0] };
  return null;
}

// The scheduled video that would play now: the next episode of the showing that is on, else
// the first of a showing whose time has come. Null with neither.
function chooseShowing(plan, ctx) {
  const { videos, nowMs } = ctx;
  // The showing that is on plays to its last episode before another starts.
  const part = (plan.rest || []).find((id) => playable(videos[id], nowMs, 0));
  if (part) return { from: 'schedule', videoId: part, part: true };
  const graceMs = ctx.graceMs ?? 2 * HOUR;
  const floor = floorOf(plan, ctx);
  const room = { ...ctx, floor };
  // Showings whose time has come, first ones and repeat showings alike, the earliest first.
  const due = [
    ...dueEntries(plan.schedule, nowMs, graceMs, floor),
    ...againTimes(plan.schedule, ctx).filter((a) => a.occ <= nowMs && stillDue(a.occ, nowMs, graceMs, floor, a.entry.fill)),
  ].sort((a, b) => a.occ - b.occ);
  for (const { entry, occ, again, ids: same } of due) {
    const base = { from: 'schedule', entryId: entry.id, occ, mode: entry.mode || 'after' };
    const { ids, mark } = same ? { ids: same } : showingIds(plan.marks, entry, ctx);
    // A fill-in with no room before the next showing is passed over.
    if (!ids.length || !hasRoom(plan.schedule, entry, ids, nowMs, room)) continue;
    return { ...base, ...(same ? { again } : {}), videoId: ids[0], rest: ids.slice(1), ...(mark ? { mark } : {}) };
  }
  return null;
}

// Records that the pick is being played.
export function commit(plan, pick) {
  if (!pick) return plan;
  if (pick.from === 'schedule' && pick.part) {
    plan.rest = (plan.rest || []).slice((plan.rest || []).indexOf(pick.videoId) + 1);
  } else if (pick.from === 'schedule') {
    const entry = plan.schedule.find((e) => e.id === pick.entryId);
    if (entry && pick.again != null) {
      // A repeat showing: the same videos once more. The playlist does not move on.
      if (entry.shown) entry.shown = { ...entry.shown, done: [...(entry.shown.done || []), pick.again] };
      if (!repeats(entry) && againOf(entry).every((h) => ((entry.shown || {}).done || []).includes(h))) plan.schedule = plan.schedule.filter((e) => e !== entry);
    } else if (entry) {
      entry.lastFired = firedKey(entry, pick.occ);
      // Its repeat showings are counted from when it really started, which with whole random
      // streams can be hours after its time: it does not come round again straight after itself.
      if (againOf(entry).length) entry.shown = { occ: Math.max(pick.occ, pick.at || 0), ids: [pick.videoId, ...(pick.rest || [])], done: [] };
      else if (!repeats(entry)) plan.schedule = plan.schedule.filter((e) => e !== entry);
    }
    plan.rest = pick.rest || [];
    if (pick.mark) plan.marks = { ...(plan.marks || {}), [pick.mark.source]: pick.mark.next };
  } else if (pick.from === 'held') {
    plan.held = null;
  } else if (pick.from === 'queue') {
    plan.queue = plan.queue.slice(pick.index + 1);
  } else if (pick.from === 'rotation') {
    plan.bag = plan.bag.filter((id) => id !== pick.videoId);
  }
  // Anything but a showing or a queued video is only chosen when no showing is waiting. A
  // queued video that went ahead of one leaves the floor alone, so the showing keeps waiting.
  if (pick.at != null && pick.from !== 'schedule' && !pick.ahead) plan.floor = pick.at;
  plan.last = pick.videoId;
  // A video that just played from the queue or the schedule does not come straight back from the rotation.
  if (pick.from !== 'rotation' && plan.bag.length > 1) plan.bag = plan.bag.filter((id) => id !== pick.videoId);
  return plan;
}

// The first cut-in after one moment and before another, or NaN. A repeat showing of one
// that has been on cuts in like its first showing did. A fill-in that would have no room
// does not cut in.
function nextCut(plan, afterMs, beforeMs, ctx) {
  if (ctx.whole) return NaN;
  const schedule = plan.schedule || [];
  let first = NaN;
  for (const entry of schedule) {
    if (entry.mode !== 'cut') continue;
    const t = nextOccurrence(entry, afterMs);
    if (!Number.isFinite(t) || t >= beforeMs || t >= first) continue;
    if (entry.fill && !hasRoom(schedule, entry, showingIds(plan.marks, entry, { ...ctx, nowMs: t }).ids, t, ctx)) continue;
    first = t;
  }
  for (const a of againTimes(schedule, ctx)) {
    if (a.entry.mode !== 'cut' || a.occ <= afterMs || a.occ >= beforeMs || a.occ >= first) continue;
    if (!hasRoom(schedule, a.entry, a.ids, a.occ, ctx)) continue;
    first = a.occ;
  }
  return first;
}

// The next few picks in order, worked out on a copy. Time moves on by each video's length,
// so a scheduled video shows where it will fall. A cut-in ends the video it falls inside,
// and that video carries on after it. `playing` ({ videoId, from, position, duration }) is
// what is on now: the clock then starts at ctx.nowMs and runs through the rest of it.
export function upcoming(plan, ctx, count = 5, startMs = ctx.nowMs, playing = null, untilMs = Infinity) {
  const copy = JSON.parse(JSON.stringify(plan));
  const out = [];
  let t = startMs;
  // Looked at while the stream is off, the forecast is of a stream that starts now.
  if (ctx.whole) stillOn(copy, playing && playing.videoId ? ctx.nowMs : startMs, ctx.graceMs ?? 2 * HOUR);
  const pass = (videoId, from, startSec, leftSec) => {
    const end = t + leftSec * 1000 + 1000;
    const cut = from === 'schedule' ? NaN : nextCut(copy, t, end, { ...ctx, nowMs: t });
    if (!Number.isFinite(cut)) { t = end; return; }
    const position = startSec + (cut - t) / 1000;
    const whole = (ctx.videos[videoId] || {}).duration || 0;
    if (from !== 'schedule' && whole - position > 300) copy.held = { videoId, position };
    t = cut;
  };
  if (playing && playing.videoId) {
    t = ctx.nowMs;
    pass(playing.videoId, playing.from, playing.position || 0, Math.max(0, (playing.duration || 0) - (playing.position || 0)));
  }
  for (let i = 0; i < count && t < untilMs; i += 1) {
    const pick = peekNext(copy, { ...ctx, nowMs: t });
    if (!pick) break;
    out.push({ ...pick, startsAt: t });
    commit(copy, pick);
    const startSec = pick.startSec || 0;
    pass(pick.videoId, pick.from, startSec, Math.max(0, ((ctx.videos[pick.videoId] || {}).duration || 0) - startSec));
  }
  return out;
}

// The schedule as a programme guide: every time an entry comes round between two moments,
// with the videos it would play. A playlist's episodes move on from one showing to the next.
// A repeat showing (again: the hours after its first showing) has that showing's videos, and
// is not listed at all when they are too long for one. A fill-in that has no room before the
// next showing is listed as left out (noRoom), and its playlist stays where it was.
export function guide(plan, ctx, fromMs, toMs) {
  const at = { ...ctx, nowMs: fromMs };
  const byTime = (a, b) => a.at - b.at || (a.again ? 1 : 0) - (b.again ? 1 : 0);
  const shows = [];
  for (const entry of plan.schedule || []) {
    let t = nextOccurrence(entry, fromMs - 1);
    for (let n = 0; Number.isFinite(t) && t < toMs && n < 60; n += 1) {
      shows.push({ entry, at: t });
      if (!repeats(entry)) break;
      t = nextOccurrence(entry, t);
    }
  }
  // Repeat showings still to come of showings that have already been on.
  for (const a of againTimes(plan.schedule, at)) if (a.occ >= fromMs && a.occ < toMs) shows.push({ entry: a.entry, at: a.occ, again: a.again, same: a.ids });
  shows.sort(byTime);
  const marks = { ...(plan.marks || {}) };
  const graceMs = ctx.graceMs ?? 2 * 3600000;
  let busyUntil = 0; // when the showing before is over
  const out = [];
  while (shows.length) {
    const { entry, at: time, again, same } = shows.shift();
    out.push(one(entry, time, again, same));
  }
  return out;

  function one(entry, time, again, same) {
    const base = { entryId: entry.id, at: time, source: entry.source || '', mode: entry.mode || 'after', whole: !!entry.source && !(entry.episodes > 0), ...(again ? { again } : {}) };
    // It waits for the showing before it, and is left out when that runs over by more than the grace.
    const startsAt = Math.max(time, busyUntil);
    if (startsAt - time > graceMs) return { ...base, startsAt: time, seconds: 0, videoIds: [], skipped: true, ...(entry.fill ? { noRoom: true } : {}) };
    let ids = [];
    let moved = null;
    if (same) {
      ids = same;
    } else if (entry.source && entry.episodes > 0) {
      const got = nextEpisodes(marks, entry.source, entry.episodes, { ...ctx, nowMs: fromMs });
      ids = got.ids;
      moved = got.next;
    } else if (entry.source) {
      ids = sourceVideos(entry.source, ctx.videos, fromMs, ctx.minSec || 0, ctx.sources);
    } else if (ctx.videos[entry.video]) {
      ids = [entry.video];
    }
    const seconds = secondsOf(ids, ctx.videos);
    if (entry.fill && ids.length) {
      // The list is in time order, so the first showing in it that is not a fill-in is the next one.
      const wall = shows.find((x) => !x.entry.fill);
      if (wall && startsAt + seconds * 1000 > wall.at) return { ...base, startsAt: time, seconds: 0, videoIds: [], skipped: true, noRoom: true };
    }
    if (moved != null) marks[entry.source] = moved;
    if (ids.length) busyUntil = startsAt + seconds * 1000;
    // The same videos come round again at each of the entry's hours, when short enough.
    if (!same && ids.length) {
      const again = againIds(entry, ids, at);
      for (const h of again.length ? againOf(entry) : []) if (time + h * HOUR < toMs) shows.push({ entry, at: time + h * HOUR, again: h, same: again });
      shows.sort(byTime);
    }
    return { ...base, startsAt, seconds, videoIds: ids, skipped: false };
  }
}

// The week as it will really run with whole random streams: the showings and the random
// streams between them, each at the time it is worked out to start, in guide()'s shape.
// A showing carries the time it was set for (at) beside the time it starts (startsAt); a
// random stream is marked `random`. What is on now is not listed.
export function forecast(plan, ctx, fromMs, toMs, playing = null) {
  const out = [];
  let showing = null; // the first picks may be the rest of the showing that is on: they are not listed
  for (const p of upcoming(plan, ctx, 600, fromMs, playing, toMs)) {
    // A video that carries on from where it was cut off has only its rest to play.
    const seconds = Math.max(0, ((ctx.videos[p.videoId] || {}).duration || 0) - (p.startSec || 0));
    if (p.from === 'schedule' && p.part) {
      if (showing) { showing.videoIds.push(p.videoId); showing.seconds += seconds; }
      continue;
    }
    showing = null;
    if (p.from === 'schedule') {
      const entry = (plan.schedule || []).find((e) => e.id === p.entryId) || {};
      showing = {
        entryId: p.entryId, at: p.occ, source: entry.source || '', mode: entry.mode || 'after', whole: !!entry.source && !(entry.episodes > 0),
        ...(p.again != null ? { again: p.again } : {}), startsAt: p.startsAt, seconds, videoIds: [p.videoId], skipped: false,
      };
      out.push(showing);
    } else {
      out.push({ entryId: '', at: p.startsAt, source: '', mode: '', whole: false, random: p.from === 'rotation', from: p.from, startsAt: p.startsAt, seconds, videoIds: [p.videoId], skipped: false });
    }
  }
  return out;
}

// A cut-in entry that is due while something else plays. It never cuts a showing: it waits
// for that to end. With whole random streams nothing is cut at all.
export function cutDue(plan, ctx, playingId, playingFrom = '') {
  if (ctx.whole || playingFrom === 'schedule') return null;
  const pick = peekNext({ ...plan, queue: [], bag: [...(plan.bag || [])], seen: [...(plan.seen || [])] }, ctx);
  return pick && pick.from === 'schedule' && pick.mode === 'cut' && pick.videoId !== playingId ? pick : null;
}

export function cleanEntry(raw, makeId) {
  const r = raw || {};
  if (!Number.isFinite(localMs(r.at))) return null;
  if (!r.video && !r.source) return null;
  const repeat = ['daily', 'weekly'].includes(r.repeat) ? r.repeat : 'none';
  // Hours after the showing at which it is shown again: quarter hours, before its next
  // showing comes round, four at most.
  const asked = Array.isArray(r.again) ? r.again : String(r.again || '').split(/[\s,]+/).filter(Boolean);
  const again = [...new Set(asked.map((h) => Math.round(Number(h) * 4) / 4).filter((h) => h >= 1 && h <= (repeat === 'daily' ? 23 : 47)))].sort((a, b) => a - b).slice(0, 4);
  return {
    id: r.id || makeId(),
    ...(r.source ? { source: String(r.source), episodes: Math.min(20, Math.max(0, Math.floor(Number(r.episodes) || 0))) } : { video: String(r.video) }),
    at: r.at,
    repeat,
    mode: r.mode === 'cut' ? 'cut' : 'after',
    lastFired: '',
    ...(again.length ? { again, againMaxMin: Math.min(1440, Math.max(0, Math.floor(Number(r.againMaxMin) || 0))) } : {}),
    ...(r.fill ? { fill: true } : {}),
  };
}
