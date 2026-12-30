import { test } from 'node:test';
import assert from 'node:assert/strict';
import { showKind, showsFor } from './shows.js';

test('a month and a year is an archive, anything else a series', () => {
  assert.deepEqual(showKind('November 2025 Vods'), { kind: 'archive', year: 2025, month: 11 });
  assert.deepEqual(showKind('Feb 2025 Vods'), { kind: 'archive', year: 2025, month: 2 });
  assert.deepEqual(showKind('Dec 2024 Vods'), { kind: 'archive', year: 2024, month: 12 });
  assert.deepEqual(showKind('May 2026'), { kind: 'archive', year: 2026, month: 5 });
  for (const name of ['GTA 6', 'Fallout 4', 'Lethal Company 10k Quota Runs', 'Mayhem 2025 Vods', 'March of the Dead 2025', 'Five Nights At Freddy\'s Marathon']) {
    assert.deepEqual(showKind(name), { kind: 'series' }, name);
  }
});

test('where each show stands', () => {
  const v = (id, pos, more = {}) => [id, { id, title: id, duration: 3600, sources: ['pl'], position: { pl: pos }, ...more }];
  const videos = Object.fromEntries([v('a', 0), v('b', 1, { enabled: false }), v('c', 2), v('d', 3, { inside: 'c' }), v('e', 4), ['s', { id: 's', title: 's', duration: 40, sources: ['short'], position: { short: 0 } }]]);
  const sources = [
    { id: 'pl', type: 'youtube', name: 'Fallout 4', count: 5, lastRefresh: 1, rotation: false },
    { id: 'empty', type: 'youtube', name: 'Shorts', count: 0, lastRefresh: 1 },
    { id: 'short', type: 'youtube', name: 'Highlight Reels', count: 1, lastRefresh: 1 }, // its one video is too short to play
    { id: 'new', type: 'youtube', name: 'June 2025 Vods', count: 0, lastRefresh: 0 },
    { id: 'singles', type: 'singles', name: 'Single videos', count: 2, lastRefresh: 1 },
  ];
  const [show, fresh, ...rest] = showsFor({ sources, videos, marks: { pl: 'b' }, nowMs: 1, minSec: 600 });
  assert.equal(rest.length, 0);
  assert.deepEqual(show, { id: 'pl', name: 'Fallout 4', channel: false, rotation: false, reading: false, kind: 'series', total: 5, count: 3, seconds: 10800, at: 1, next: 'c', first: 'a' });
  assert.equal(fresh.reading, true);
  assert.equal(fresh.kind, 'archive');
  // No mark yet: the first episode.
  assert.equal(showsFor({ sources, videos, marks: {}, nowMs: 1 })[0].next, 'a');
});
