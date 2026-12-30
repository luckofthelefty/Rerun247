// Videos that belong together and the order they have to play in, read from their titles.
// A later part never comes before an earlier one. Pure.
//
// Three habits of naming are covered (all three are on the channel this was written for):
//   a numbered run     "GTA 6 - First Playthrough - Part 2", "Ocarina of Time Remake - Pt 3",
//                      "... | DAY 2". The name is what the title opens with, so "GTA 6 - Free
//                      Roaming - Part 14" is the same run, and so is a video that opens with
//                      the name and has no number ("GTA 6 IS FINALLY HERE!"). Streams with
//                      the day in their titles go by that day, the rest by the number.
//   a stream cut in two  YouTube keeps 12 hours of a stream, so the rest of a longer one is a
//                      second video, "(Part 2) Long Stream | Feb 28th", with the same day in
//                      its title as the first. It plays straight after the first.
//   an edited series   "Character Creating A Monster | Fallout 4": no numbers at all, the
//                      game after the bar. These go in the order they were uploaded.
import { cleanTitle, dateFromText, dayFromText, videoDate } from './titles.js';

const PART = /[([]?\s*\b(?:part|pt|episode|ep)\.?\s*#?(\d{1,3})\b\s*[)\]]?/i;
const DAY = /\bday\s*#?(\d{1,2})\b/i;
const plain = (text) => String(text || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

// What a title says: { part, days, split, first, last, day }.
//   part   the number it names, 0 for none
//   days   the number counts days ("Day 3"), not parts
//   split  it may be the rest of a stream (a part of 2 or more beside a date)
//   first  what the title opens with, the number left out
//   last   what follows its last bar, for a title with no date
//   day    the date written in the title, YYYY-MM-DD, '' for none
export function readTitle(video) {
  const title = String((video || {}).title || '');
  const dated = Boolean(dateFromText(title) || dayFromText(title, '2099-12-31'));
  const t = cleanTitle(title);
  const m = t.match(PART) || t.match(DAY);
  const part = m ? Number(m[1]) : 0;
  const rest = m ? `${t.slice(0, m.index)} ${t.slice(m.index + m[0].length)}` : t;
  const pieces = rest.split(/\s+-\s+|\|/).map(plain).filter(Boolean);
  const bars = rest.split('|').map(plain).filter(Boolean);
  const last = !dated && bars.length > 1 && !/playthrough/.test(bars[bars.length - 1]) ? bars[bars.length - 1] : '';
  const days = Boolean(m) && !PART.test(t);
  return {
    part,
    days,
    split: dated && part >= 2 && !days,
    first: (pieces[0] || '').length >= 3 ? pieces[0] : '',
    last,
    day: dated ? videoDate({ ...video, liveAt: 0, dateOverride: '' }) : '',
  };
}

// The same list with its series in order. rank(video) says which of two was made first
// (lower is earlier) where a title does not: the place in a playlist, or how long ago it
// was uploaded.
//   - A numbered run and an edited series keep the places they had in the list, so they stay
//     spread out the way they were drawn and only their order changes.
//   - The rest of a stream goes straight behind its first half, wherever that is.
// Running it on its own result changes nothing.
export function inPartOrder(ids, videos, rank = () => 0) {
  const info = new Map();
  for (const id of ids) if ((videos || {})[id]) info.set(id, { id, ...readTitle(videos[id]), rank: Number(rank(videos[id])) || 0, length: videos[id].duration || 0, live: Number(videos[id].liveAt) || 0 });
  const no = (v) => (v.days ? 1 : v.part || 1); // within one day only parts count
  // Two streams of one day: the one that went live first, when both say when that was.
  const live = (a, b) => (a.live && b.live ? a.live - b.live : 0);
  const first = (a, b) => no(a) - no(b) || live(a, b) || a.rank - b.rank || (a.id < b.id ? -1 : 1);
  const earlier = (a, b) => a.rank - b.rank || (a.id < b.id ? -1 : 1);

  // The rest of a stream: what it follows is another video of the same day, of the same name
  // if there is one, else the longest (the one that ran into the 12 hours).
  const byDay = new Map();
  for (const v of info.values()) {
    if (!v.day) continue;
    if (!byDay.has(v.day)) byDay.set(v.day, []);
    byDay.get(v.day).push(v);
  }
  const follows = new Map(); // id -> the id it plays straight after
  for (const v of info.values()) {
    if (!v.split) continue;
    const before = (byDay.get(v.day) || []).filter((o) => o.id !== v.id && first(o, v) < 0);
    if (!before.length) continue;
    const named = before.filter((o) => o.first && o.first === v.first).sort(first);
    const lead = named.length ? named[named.length - 1] : [...before].sort((a, b) => b.length - a.length || first(a, b))[0];
    follows.set(v.id, lead.id);
  }
  const behind = new Map();
  for (const [id, lead] of follows) {
    if (!behind.has(lead)) behind.set(lead, []);
    behind.get(lead).push(info.get(id));
  }

  // Everything else, series by series.
  const out = ids.filter((id) => !follows.has(id));
  const place = new Map(out.map((id, at) => [id, at]));
  const loose = () => out.map((id) => info.get(id)).filter((v) => v && !v.grouped);
  const group = (key) => {
    const found = new Map();
    for (const v of loose()) {
      const k = key(v);
      if (!k) continue;
      if (!found.has(k)) found.set(k, []);
      found.get(k).push(v);
    }
    return found;
  };
  // Puts videos, already in their order, into the places they hold between them.
  const lay = (sequence) => {
    if (sequence.length < 2) return;
    const places = sequence.map((v) => place.get(v.id)).sort((a, b) => a - b);
    sequence.forEach((v, n) => { out[places[n]] = v.id; v.grouped = true; });
  };
  const settle = (members, order) => lay([...members].sort(order));
  // Numbered runs. Dated streams and undated videos of one name are two runs when a number
  // is in both: an edited "Pt 2" uploaded a year later is not the stream "PART 2" and says
  // nothing about where it goes among the streams.
  const runKey = (v) => v.first && `${v.day ? 'd' : 'u'} ${v.first}`;
  const runs = new Map([...group(runKey)].filter(([, members]) => members.some((v) => v.part)));
  for (const v of loose()) {
    if (v.part || !v.first || runs.has(runKey(v))) continue;
    // "gta 6 is finally here" opens with the run "gta 6": the longest such name takes it.
    const words = v.first.split(' ');
    for (let n = words.length - 1; n > 0; n -= 1) {
      const run = runs.get(`${v.day ? 'd' : 'u'} ${words.slice(0, n).join(' ')}`);
      if (run) { run.push(v); break; }
    }
  }
  // With no number in both they are one numbering ("Pt 1", "Pt 2", then the stream "PART 4"):
  // the undated parts go in among the dated ones by their numbers.
  const byNumber = (a, b) => (a.part || 1) - (b.part || 1) || earlier(a, b);
  const byDay2 = (a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : 0) || first(a, b);
  for (const [key, members] of [...runs]) {
    if (key[0] !== 'u') continue;
    const dated = runs.get(`d ${key.slice(2)}`);
    if (!dated) continue;
    const taken = new Set(dated.filter((v) => v.part).map((v) => v.part));
    if (members.some((v) => taken.has(v.part || 1))) continue;
    const sequence = [...dated].sort(byDay2);
    for (const v of [...members].sort(byNumber)) {
      const n = v.part || 1;
      let at = sequence.findIndex((o) => o.part > n);
      if (at < 0) at = sequence.map((o) => o.part > 0 && o.part <= n).lastIndexOf(true) + 1;
      sequence.splice(at, 0, v);
    }
    lay(sequence);
    runs.delete(key);
    runs.delete(`d ${key.slice(2)}`);
  }
  for (const [key, members] of runs) settle(members, key[0] === 'd' ? byDay2 : byNumber);
  for (const members of group((v) => v.last).values()) settle(members, earlier);

  const withRest = (id) => [id, ...(behind.get(id) || []).sort(first).flatMap((v) => withRest(v.id))];
  return out.flatMap(withRest);
}
