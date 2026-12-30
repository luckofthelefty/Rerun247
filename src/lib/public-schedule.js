// The week's showings by name, and the copy of them that is put on the public page. Pure.
import { guide } from './planner.js';
import { videoTitle, videoDate } from './titles.js';
import { showKind } from './shows.js';

// Every showing in the days ahead, in the order it will start:
//   { at, startsAt, source, name, series, again, random, episodes: [{ title, date, seconds }], seconds }
// again: it is a repeat showing, the same videos as a showing some hours before it.
// random: it is not a showing but a past stream chosen at random, which plays to its end
// between showings (only when the rows given hold them: see forecast() in planner.js).
// A showing of a series is named by its playlist, anything else by the video's own title.
// rows: the week already worked out (guide() or forecast() rows); without them it is read
// off the schedule here.
export function weekShowings({ plan, videos, sources, minSec = 0, graceMs = 0, rows = null }, nowMs, days = 7) {
  const ctx = { videos, sources, nowMs, minSec, graceMs };
  const out = [];
  for (const g of rows || guide(plan, ctx, nowMs, nowMs + days * 86400000)) {
    const episodes = (g.videoIds || []).map((id) => videos[id]).filter(Boolean).map((v) => ({ title: videoTitle(v), date: videoDate(v), seconds: v.duration || 0 }));
    if (g.skipped || !episodes.length) continue;
    const src = g.source && (sources || []).find((x) => x.id === g.source);
    const series = !!(src && !src.channel && showKind(src.name).kind === 'series');
    out.push({
      at: g.at, startsAt: g.startsAt || g.at, source: g.source || '', series, again: !!g.again, ...(g.random ? { random: true } : {}),
      name: series ? src.name : episodes[0].title,
      episodes, seconds: g.seconds || episodes.reduce((n, e) => n + e.seconds, 0),
    });
  }
  return out.sort((a, b) => a.startsAt - b.startsAt);
}

// What the public page is given: names, titles, dates and times, and nothing else the
// service knows (no file paths, no settings, no addresses).
//   current: { title, date, position, duration, show } of what is on, or null; show is the
//            series it is an episode of when it is on as a showing
//   next:    { title, startsAt } of what follows, or null
//   whole:   random streams play to their end and showings move back behind them: the week
//            then lists the random streams too, and the page says times can move
export function publicSchedule({ showings, current, next = null, channel = '', main = '', whole = false, nowMs }) {
  return {
    v: 1,
    generatedAt: nowMs,
    ...(whole ? { whole: true } : {}),
    channel: String(channel || ''),
    main: String(main || ''),
    now: current && current.title ? {
      title: current.title, date: current.date || '', show: String(current.show || ''),
      seconds: Math.round(current.duration || 0),
      endsAt: current.duration ? Math.round((nowMs + Math.max(0, current.duration - (current.position || 0)) * 1000) / 60000) * 60000 : 0,
    } : null,
    next: next && next.title ? { title: next.title, at: Math.round((next.startsAt || 0) / 60000) * 60000 } : null,
    week: showings.map((s) => ({
      at: Math.round(s.startsAt / 60000) * 60000, name: s.name, seconds: Math.round(s.seconds || 0), more: Math.max(0, s.episodes.length - 6), ...(s.again ? { again: true } : {}), ...(s.random ? { random: true } : {}),
      episodes: s.episodes.slice(0, 6).map((e) => ({ title: e.title, date: e.date || '' })),
    })),
  };
}

// Two copies with the same key say the same thing: the time a copy was made does not count,
// and neither does the minute a video is worked out to end at drifting by one.
export function scheduleKey(doc) {
  const now = doc.now ? { ...doc.now, endsAt: Math.round(doc.now.endsAt / 300000) } : null;
  const next = doc.next ? { ...doc.next, at: Math.round(doc.next.at / 300000) } : null;
  // With whole random streams the week's times are worked out from what is on, and drift by a minute too.
  const week = doc.whole ? (doc.week || []).map((w) => ({ ...w, at: Math.round(w.at / 300000) })) : doc.week;
  return JSON.stringify({ ...doc, generatedAt: 0, now, next, week });
}
