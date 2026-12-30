// Her playlists as the shows of a channel, for the Schedule page. Pure.
import { sourceOrder, playable } from './planner.js';

const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];

// A playlist that only gathers a month's streams ("November 2025 Vods", "Feb 2025 Vods")
// is an archive: { kind: 'archive', year, month }. Anything else is a series.
export function showKind(name) {
  const m = String(name || '').trim().match(/^([A-Za-z]{3,9})\.?\s+(\d{4})(?:\s+(?:vods?|streams?|videos?))?$/i);
  if (m) {
    const word = m[1].toLowerCase();
    const month = MONTHS.findIndex((full) => full === word || (word.length >= 3 && word.length < full.length && full.startsWith(word)));
    if (month >= 0) return { kind: 'archive', year: Number(m[2]), month: month + 1 };
  }
  return { kind: 'series' };
}

// One entry per playlist that has something in it, in the order of the sources:
//   { id, name, kind, year, month, channel, rotation, reading, total, count, seconds, at, next, first }
// total: videos listed; count: those that can play, as episodes; seconds: their length;
// next: the id of the episode its next showing starts with; at: that episode's place among
// the ones that can play, from 0; first: the first episode that can play.
export function showsFor({ sources, videos, marks, nowMs, minSec = 0 }) {
  const out = [];
  for (const src of sources || []) {
    if (src.type === 'singles') continue;
    const reading = !src.lastRefresh;
    const all = sourceOrder(src.id, videos, sources);
    const can = all.filter((id) => playable(videos[id], nowMs, minSec));
    if (!can.length && !reading) continue; // a playlist with nothing to play is not a show
    // The mark may sit on a video that cannot play; the showing starts with the next that can.
    const from = Math.max(0, all.indexOf((marks || {})[src.id]));
    let next = '';
    for (let i = 0; i < all.length && !next; i += 1) {
      const id = all[(from + i) % all.length];
      if (can.includes(id)) next = id;
    }
    out.push({
      id: src.id, name: src.name, channel: !!src.channel, rotation: src.rotation !== false, reading,
      ...(src.channel ? { kind: 'series' } : showKind(src.name)),
      total: all.length, count: can.length,
      seconds: can.reduce((n, id) => n + (videos[id].duration || 0), 0),
      at: next ? can.indexOf(next) : 0, next, first: can[0] || '',
    });
  }
  return out;
}
