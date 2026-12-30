import test from 'node:test';
import assert from 'node:assert/strict';
import { readListing, readPlaylists, readInfo, videoId, channelBase, planPlaylists, undetailed } from './listing.js';

const channel = {
  title: 'ExampleStreamer', channel: 'ExampleStreamer',
  entries: [
    { title: 'ExampleStreamer - Videos', entries: [
      { id: 'a1', title: 'Ocarina of Time Remake - Pt 2', duration: 39854, url: 'https://www.youtube.com/watch?v=a1', timestamp: 1798000000 },
    ] },
    { title: 'ExampleStreamer - Live', entries: [
      { id: 'up', title: 'Cozy Simulator Day', duration: null, url: 'https://www.youtube.com/watch?v=up', live_status: 'is_upcoming' },
      { id: 'b2', title: 'Resident Evil 5 - Part 2', duration: 21042.4, url: 'https://www.youtube.com/watch?v=b2', live_status: 'was_live', timestamp: 1798524000 },
      { id: 'a1', title: 'listed twice', duration: 1, url: 'https://www.youtube.com/watch?v=a1' },
    ] },
    { title: 'ExampleStreamer - Shorts', entries: [
      { id: 's1', title: 'Can You Guess My Costume?', url: 'https://www.youtube.com/shorts/s1' },
    ] },
  ],
};

test('a channel listing keeps videos and past streams and leaves out Shorts and what is not over', () => {
  const r = readListing(channel);
  assert.deepEqual(r.videos.map((v) => v.key), ['a1', 'b2']);
  assert.equal(r.videos[1].duration, 21042);
  assert.equal(r.videos[1].wasLive, true);
  assert.equal(r.videos[1].approxAt, 1798524000);
  assert.equal(r.title, 'ExampleStreamer');
});

test('a short inside an ordinary playlist is left out too', () => {
  const r = readListing({ title: 'Lethal Company Shorts', entries: [
    { id: 's2', title: 'short', url: 'https://www.youtube.com/shorts/s2' },
    { id: 'v3', title: 'full', duration: 9000, url: 'https://www.youtube.com/watch?v=v3' },
  ] });
  assert.deepEqual(r.videos.map((v) => v.key), ['v3']);
});

test('a playlists page gives the playlists', () => {
  const r = readPlaylists({ entries: [
    { title: 'December 2026 Vods', url: 'https://www.youtube.com/playlist?list=PL1' },
    { title: 'not a playlist', url: 'https://www.youtube.com/watch?v=x' },
  ] });
  assert.deepEqual(r, [{ title: 'December 2026 Vods', url: 'https://www.youtube.com/playlist?list=PL1' }]);
});

test('full details give the live moment and an id by site', () => {
  const i = readInfo({ id: 'b2', title: 'RE5', duration: 21041, release_timestamp: 1798502524, timestamp: 1798527595, upload_date: '20261229', extractor_key: 'Youtube', webpage_url: 'u' });
  assert.equal(i.liveAt, 1798502524);
  assert.equal(videoId(i.extractor, i.key), 'yt:b2');
  assert.equal(videoId('TwitchVod', 'v123'), 'twitchvod:v123');
});

test('the videos still to be asked about, the ones in a playlist first', () => {
  const videos = {
    a: { id: 'a', url: 'https://youtu.be/a', sources: ['channel'] },
    b: { id: 'b', url: 'https://youtu.be/b', sources: ['channel', 'playlist'] },
    c: { id: 'c', url: 'https://youtu.be/c', sources: ['channel'], detailed: true },
    d: { id: 'd', file: '/media/d.mp4', local: true, sources: ['folder'] },
    e: { id: 'e', url: 'https://youtu.be/e', sources: ['channel'], detailTries: 3 },
  };
  assert.deepEqual(undetailed(videos), ['b', 'a']);
});

test('a channel address is the same with or without a tab', () => {
  assert.equal(channelBase('https://www.youtube.com/@ExampleStreamer/streams'), 'https://www.youtube.com/@ExampleStreamer');
  assert.equal(channelBase('https://youtube.com/channel/UCk3?view=1'), 'https://youtube.com/channel/UCk3');
  assert.equal(channelBase('https://www.youtube.com/playlist?list=PL1'), '');
});

test('a channel brings its playlists along and keeps them in step', () => {
  const channel = { id: 'ch', url: 'https://www.youtube.com/@x', channel: true, left: ['https://www.youtube.com/playlist?list=SHORTS'] };
  const sources = [
    channel,
    { id: 'a', url: 'https://www.youtube.com/playlist?list=GTA', from: 'ch' },
    { id: 'b', url: 'https://www.youtube.com/playlist?list=GONE', from: 'ch' },
    { id: 'c', url: 'https://www.youtube.com/playlist?list=HAND' }, // added by hand before
    { id: 'd', url: 'https://www.youtube.com/playlist?list=ELSE', from: 'other' },
    { id: 'f', type: 'folder', path: '/media' },
  ];
  const listed = [
    { title: 'December Vods', url: 'https://www.youtube.com/playlist?list=DEC' },
    { title: 'GTA 6', url: 'https://www.youtube.com/playlist?list=GTA' },
    { title: 'By hand', url: 'https://www.youtube.com/playlist?list=HAND' },
    { title: 'Shorts', url: 'https://www.youtube.com/playlist?list=SHORTS' }, // removed by the streamer, stays away
  ];
  assert.deepEqual(planPlaylists(channel, sources, listed), {
    add: [{ url: 'https://www.youtube.com/playlist?list=DEC', name: 'December Vods' }],
    remove: ['b'],
    order: listed.map((p) => p.url),
  });
  // An empty answer removes nothing.
  assert.deepEqual(planPlaylists(channel, sources, []), { add: [], remove: [], order: [] });
});

test('a playlist does not hand over videos that are gone', () => {
  const got = readListing({ title: 'Fallout 4', entries: [
    { id: 'a', url: 'https://www.youtube.com/watch?v=a', title: 'Episode 1', duration: 4000 },
    { id: 'b', url: 'https://www.youtube.com/watch?v=b', title: '[Private video]' },
    { id: 'c', url: 'https://www.youtube.com/watch?v=c', title: '[Deleted video]' },
  ] });
  assert.deepEqual(got.videos.map((v) => v.key), ['a']);
});
