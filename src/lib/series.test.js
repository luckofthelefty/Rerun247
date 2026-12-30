import test from 'node:test';
import assert from 'node:assert/strict';
import { readTitle, inPartOrder } from './series.js';

const read = (title, more = {}) => readTitle({ title, approxAt: Date.parse('2026-12-01') / 1000, ...more });

test('what a title says, the ways the channel writes them', () => {
  assert.deepEqual(read('GTA 6 - First Playthrough - Part 2 | November 20th | ExampleStreamer VODs'), { part: 2, days: false, split: true, first: 'gta 6', last: '', day: '2026-11-20' });
  assert.equal(read('GTA 6 - Free Roaming - Part 14 | December 1st | ExampleStreamer VODs').first, 'gta 6');
  assert.deepEqual(read('RESIDENT EVIL 4 2005 | FIRST PLAYTHROUGH - PART 3'), { part: 3, days: false, split: false, first: 'resident evil 4 2005', last: '', day: '' });
  assert.deepEqual(read('Ocarina of Time Remake - Pt 2 | First Playthrough & 100%'), { part: 2, days: false, split: false, first: 'ocarina of time remake', last: '', day: '' });
  assert.deepEqual(read('(Part 2) LONG Stream | Feb 28th | ExampleStreamer VODs'), { part: 2, days: false, split: true, first: 'long stream', last: '', day: '2026-02-28' });
  assert.equal(read('Even louder with @Voosh ! | Dec 5th (part 2) | ExampleStreamer VODs', { approxAt: Date.parse('2024-12-29') / 1000 }).day, '2024-12-05');
  assert.deepEqual(read('Achievement Hunting! Pt.1 | Silent Hill 2'), { part: 1, days: false, split: false, first: 'achievement hunting', last: 'silent hill 2', day: '' });
  assert.deepEqual(read('Character Creating A Monster | Fallout 4'), { part: 0, days: false, split: false, first: 'character creating a monster', last: 'fallout 4', day: '' });
  assert.deepEqual(read('LIVE PARANORMAL INVESTIGATION OF JERICHO HAUNTED TRINITY | DAY 2'), { part: 2, days: true, split: false, first: 'live paranormal investigation of jericho haunted trinity', last: '', day: '' });
  // A day in a title is a part only with its number, and never makes a video the rest of a stream.
  assert.equal(read('Day 3 Of Willow Rework Update | July 23rd | ExampleStreamer VODs').split, false);
  assert.equal(read('Halloween Full Release Day | September 9th | ExampleStreamer VODs').part, 0);
  assert.equal(read('Party games with friends').part, 0);
  assert.deepEqual(read(''), { part: 0, days: false, split: false, first: '', last: '', day: '' });
});

test('a numbered run plays in order and keeps the places the shuffle gave it', () => {
  const videos = {
    x: { title: 'Phasmophobia Solos | Aug 1st | VODs' },
    r3: { title: 'RE4 | First Playthrough - Part 3' },
    y: { title: 'Winding down | Aug 2nd | VODs' },
    r1: { title: 'RE4 | First Playthrough' }, // the opener carries no number
    o2: { title: 'Ocarina - Pt 2 | First Playthrough' },
    r2: { title: 'RE4 | First Playthrough - Part 2' },
    o1: { title: 'Ocarina - Pt 1 | Something else' },
    lone: { title: 'Silent Hill - Part 4' },
  };
  const once = inPartOrder(['x', 'r3', 'y', 'r1', 'o2', 'r2', 'o1', 'lone'], videos);
  assert.deepEqual(once, ['x', 'r1', 'y', 'r2', 'o1', 'r3', 'o2', 'lone']);
  assert.deepEqual(inPartOrder(once, videos), once);
  assert.deepEqual(inPartOrder([], videos), []);
  // Two names for one run, and the same number twice: the older upload first.
  const gta = {
    g14: { title: 'GTA 6 - Free Roaming - Part 14 | Dec 3rd | VODs', approxAt: 1798000000 },
    g5b: { title: 'GTA 6 - First Playthrough - Part 5 | Nov 24th | VODs', approxAt: 1798000000 },
    g13: { title: 'GTA 6 - First Playthrough - Part 13 | Dec 2nd | VODs', approxAt: 1798000000 },
    g5a: { title: 'GTA 6 - First Playthrough - Part 5 | Nov 23rd | VODs', approxAt: 1798000000 },
  };
  assert.deepEqual(inPartOrder(['g14', 'g5b', 'g13', 'g5a'], gta), ['g5a', 'g5b', 'g13', 'g14']);
  // Streams go by the day in their titles: the opener has no number and another name, a
  // second playthrough comes after the parts of the first, and edited parts are their own run.
  const oot = {
    second: { title: 'Ocarina of Time Remake - SECOND Playthrough | November 8th | VODs', approxAt: 1798000000 },
    e2: { title: 'Ocarina of Time Remake - Pt 2 | First Playthrough & 100%' },
    p3: { title: 'Ocarina Of Time Remake - PART 3 | November 7th | VODs', approxAt: 1798000000 },
    here: { title: 'OCARINA OF TIME REMAKE IS FINALLY HERE | November 5th | VODs', approxAt: 1798000000 },
    e1: { title: 'Ocarina of Time Remake - Pt 1 | First Playthrough & 100%' },
    p2: { title: 'Ocarina Of Time Remake - PART 2 | November 6th | VODs', approxAt: 1798000000 },
  };
  const order = inPartOrder(['second', 'e2', 'p3', 'here', 'e1', 'p2'], oot);
  assert.deepEqual(order, ['here', 'e1', 'p2', 'p3', 'e2', 'second']);
  assert.deepEqual(inPartOrder(order, oot), order);
});

test('undated and dated parts of one name are one numbering when no number is in both', () => {
  // Her playlist as it stood: two edited parts, then the stream that finished the first
  // playthrough, then the second playthrough.
  const at = { approxAt: 1798000000 };
  const list = {
    p4: { title: 'Ocarina Of Time Remake - PART 4 | November 6th | ExampleStreamer VODs', ...at },
    second: { title: 'Ocarina of Time Remake - SECOND Playthrough | November 8th | ExampleStreamer VODs', ...at },
    glitch: { title: 'Ocarina of Time Remake - Learning Glitches & Trick | November 8th | ExampleStreamer VODs', ...at },
    more: { title: 'Ocarina of Time Remake - Continuing 2nd Playthrough | November 10th | ExampleStreamer VODs', ...at },
    e1: { title: 'Ocarina of Time Remake - Pt 1 | First Playthrough & 100%' },
    e2: { title: 'Ocarina of Time Remake - Pt 2 | First Playthrough & 100%' },
  };
  const rank = (v) => ['p4', 'second', 'glitch', 'more', 'e1', 'e2'].findIndex((id) => list[id] === v);
  const order = inPartOrder(['p4', 'second', 'glitch', 'more', 'e1', 'e2'], list, rank);
  assert.deepEqual(order, ['e1', 'e2', 'p4', 'second', 'glitch', 'more']);
  assert.deepEqual(inPartOrder(order, list, rank), order);
  // A later undated part goes after the dated parts before it, ahead of what has no number.
  const tail = {
    a: { title: 'Some Game - Part 1 | March 1st | VODs', ...at },
    b: { title: 'Some Game - Part 2 | March 2nd | VODs', ...at },
    extra: { title: 'Some Game - Bonus Stream | March 9th | VODs', ...at },
    c: { title: 'Some Game - Part 3' },
  };
  assert.deepEqual(inPartOrder(['c', 'extra', 'b', 'a'], tail), ['a', 'b', 'c', 'extra']);
});

test('two streams of one day go by when each went live, whatever the list says', () => {
  const at = (d, h) => Math.floor(new Date(2026, 10, d, h).getTime() / 1000);
  const approxAt = at(30, 0); // what a list says: about a month ago
  const videos = {
    tricks: { title: 'Ocarina of Time Remake - Learning Glitches & Trick | November 8th | VODs', approxAt, liveAt: at(8, 11) },
    second: { title: 'Ocarina of Time Remake - SECOND Playthrough | November 8th | VODs', approxAt, liveAt: at(8, 3) },
    four: { title: 'Ocarina Of Time Remake - PART 4 | November 6th | VODs', approxAt, liveAt: at(6, 17) },
  };
  const rank = (v) => ['tricks', 'second', 'four'].findIndex((id) => videos[id] === v);
  assert.deepEqual(inPartOrder(['tricks', 'second', 'four'], videos, rank), ['four', 'second', 'tricks']);
  // Without the live moments the list's own order stands between the two of one day.
  const bare = Object.fromEntries(Object.entries(videos).map(([id, v]) => [id, { title: v.title, approxAt }]));
  assert.deepEqual(inPartOrder(['tricks', 'second', 'four'], bare, (v) => ['tricks', 'second', 'four'].findIndex((id) => bare[id] === v)), ['four', 'tricks', 'second']);
});

test('the rest of a stream plays straight after its first half', () => {
  const at = { approxAt: Date.parse('2026-12-01') / 1000 };
  const videos = {
    a: { title: 'Fast Food Chaos | Feb 27th | VODs', duration: 30000, ...at },
    long2: { title: '( Part 2) LONG Stream | Feb 28th | VODs', duration: 31000, ...at },
    b: { title: 'Trying A New Horror Game | Mar 1st | VODs', duration: 40000, ...at },
    long1: { title: 'LONG Stream | Feb 28th | VODs', duration: 25000, ...at },
    loud2: { title: 'Even louder with friends | Dec 5th (part 2) | VODs', duration: 11000, ...at },
    c: { title: 'Ranch Sim | Mar 2nd | VODs', duration: 20000, ...at },
    short: { title: 'A quick hello | Dec 5th | VODs', duration: 900, ...at },
    loud1: { title: 'Getting loud with friends | Dec 5th | VODs', duration: 43200, ...at }, // another title, the same day
    orphan: { title: '(Part 2) 24 Hour Stream! | March 21st | VODs', duration: 42000, ...at }, // its first half is not on the channel
    trip2: { title: 'Midwest RV Roadtrip - Day 3 - Part 2! | July 9th | VODs', duration: 9000, ...at },
    trip1: { title: 'RV Midwast Road Trip - Day 3 | July 9th | VODs', duration: 43000, ...at }, // "Day 3" is not a later part
  };
  const once = inPartOrder(['a', 'long2', 'b', 'long1', 'loud2', 'c', 'short', 'loud1', 'orphan', 'trip2', 'trip1'], videos);
  assert.deepEqual(once, ['a', 'b', 'long1', 'long2', 'c', 'short', 'loud1', 'loud2', 'orphan', 'trip1', 'trip2']);
  assert.deepEqual(inPartOrder(once, videos), once);
  // Three videos of one stream stay in a row.
  const day = {
    p3: { title: '24 Hour Stream (Part 3) | July 5th | VODs', ...at },
    z: { title: 'Something else | July 9th | VODs', ...at },
    p2: { title: '24 Hour Stream (Part 2) | July 5th | VODs', ...at },
    p1: { title: '24 Hour Stream | July 5th | VODs', ...at },
  };
  assert.deepEqual(inPartOrder(['p3', 'z', 'p2', 'p1'], day), ['z', 'p1', 'p2', 'p3']);
});

test('an edited series goes in the order it was uploaded', () => {
  const videos = {
    f3: { title: 'Finishing The Game | Fallout 4', n: 242 },
    w: { title: 'Cutest Waterpark Ever! | Waterpark Simulator', n: 100 },
    f1: { title: 'Character Creating A Monster | Fallout 4', n: 265 },
    s2: { title: 'Achievement Hunting! Pt.1 | Silent Hill 2', n: 230 },
    f2: { title: 'Working With The Brotherhood Of Steel | Fallout 4', n: 264 },
    s1: { title: "Let's Go To Silent Hill! | SIlent Hill 2", n: 240 },
  };
  // A channel lists its newest first, so the larger place is the older video.
  const once = inPartOrder(['f3', 'w', 'f1', 's2', 'f2', 's1'], videos, (v) => -v.n);
  assert.deepEqual(once, ['f1', 'w', 'f2', 's1', 'f3', 's2']);
  assert.deepEqual(inPartOrder(once, videos, (v) => -v.n), once);
});
