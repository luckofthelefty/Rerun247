import test from 'node:test';
import assert from 'node:assert/strict';
import { dateFromText, dayFromText, videoDate, formatDate, cleanTitle, streamTitle, dateFromSeconds } from './titles.js';

test('a date is read out of a title in the usual spellings', () => {
  assert.equal(dateFromText('Phasmo 2025-03-14 with friends').date, '2025-03-14');
  assert.equal(dateFromText('vod_20250314_part1.mp4').date, '2025-03-14');
  assert.equal(dateFromText('Stream 3/14/2025').date, '2025-03-14');
  assert.equal(dateFromText('Stream 3-14-25').date, '2025-03-14');
  assert.equal(dateFromText('March 14, 2025 | Phasmophobia').date, '2025-03-14');
  assert.equal(dateFromText('Sept 3rd 2026 stream').date, '2026-09-03');
  assert.equal(dateFromText('14 Mar 2025').date, '2025-03-14');
  assert.equal(dateFromText('Resident Evil 5 | First Playthrough - Part 2'), null);
  assert.equal(dateFromText('Only 4 more Prestiges, 10000 points'), null);
  assert.equal(dateFromText('2025-02-31 not a day'), null);
});

test('the stream date prefers what the title says, then the live moment, then the upload', () => {
  const noon = Math.floor(new Date(2026, 11, 29, 12, 0).getTime() / 1000);
  assert.equal(dateFromSeconds(noon), '2026-12-29');
  assert.equal(videoDate({ liveAt: noon, title: 'x 2020-01-01', uploadDate: '20270101' }), '2020-01-01');
  assert.equal(videoDate({ liveAt: noon, title: 'No date', uploadDate: '20270101' }), '2026-12-29');
  // Went live on the evening of the 4th and ran into the 5th, which is the day in its title.
  const evening = Math.floor(new Date(2026, 10, 4, 21, 56).getTime() / 1000);
  assert.equal(videoDate({ liveAt: evening, title: 'IT IS FINALLY HERE | November 5th | VODs' }), '2026-11-05');
  assert.equal(videoDate({ title: 'Stream 3/14/2025', uploadDate: '20270101' }), '2025-03-14');
  assert.equal(videoDate({ title: 'No date', uploadDate: '20270102' }), '2027-01-02');
  assert.equal(videoDate({ title: 'No date', dateOverride: '2024-05-06', liveAt: noon }), '2024-05-06');
  assert.equal(videoDate({ title: 'No date' }), '');
});

test('dates are written four ways', () => {
  assert.equal(formatDate('2025-03-04'), 'Mar 4, 2025');
  assert.equal(formatDate('2025-03-04', 'long'), 'March 4, 2025');
  assert.equal(formatDate('2025-03-04', 'numeric'), '3/4/2025');
  assert.equal(formatDate('2025-03-04', 'iso'), '2025-03-04');
  assert.equal(formatDate(''), '');
});

test('the date is taken out of the title it was found in', () => {
  assert.equal(cleanTitle('[2025-03-14] Phasmophobia with friends'), 'Phasmophobia with friends');
  assert.equal(cleanTitle('Phasmophobia - March 14, 2025'), 'Phasmophobia');
  assert.equal(cleanTitle('Resident Evil 5 | First Playthrough'), 'Resident Evil 5 | First Playthrough');
});

test('the stream title is the date and the title, cut to what Twitch takes', () => {
  const noon = Math.floor(new Date(2026, 11, 29, 12, 0).getTime() / 1000);
  const v = { title: 'Resident Evil 5 | First Playthrough - Part 2', liveAt: noon };
  assert.equal(streamTitle('[{date}] {title}', v), '[Dec 29, 2026] Resident Evil 5 | First Playthrough - Part 2');
  assert.equal(streamTitle('[Rerun] [{date}] {title}', v, 'numeric'), '[Rerun] [12/29/2026] Resident Evil 5 | First Playthrough - Part 2');
  assert.equal(streamTitle('[{date}] {title}', { title: 'No date here' }), 'No date here');
  const long = streamTitle('[{date}] {title}', { title: 'x'.repeat(300), liveAt: noon });
  assert.equal(long.length, 140);
  assert.ok(long.startsWith('[Dec 29, 2026] xxx'));
  assert.ok(long.endsWith('...'));
  assert.equal(streamTitle('no placeholder', v), '[Dec 29, 2026] Resident Evil 5 | First Playthrough - Part 2');
  assert.equal(streamTitle('[{date}] {title}', { ...v, titleOverride: 'My own words' }), '[Dec 29, 2026] My own words');
});

test('a month and day with no year takes the year from when the video was uploaded', () => {
  assert.equal(dayFromText('24 Hour Live Stream! (Part 2) | July 5th | VODs', '2025-07-09').date, '2025-07-05');
  assert.equal(dayFromText('Christmas Games! | Dec 23rd | VODs', '2025-01-02').date, '2024-12-23');
  assert.equal(dayFromText('New Year stream | January 1st', '2025-12-31').date, '2025-01-01');
  assert.equal(dayFromText('Late night | Sept 3', '2026-09-03').date, '2026-09-03');
  assert.equal(dayFromText('Feb 2025 Vods', '2025-03-01'), null);
  assert.equal(dayFromText('Resident Evil 5 | Part 2', '2025-03-01'), null);
  assert.equal(dayFromText('July 5th', ''), null);

  // YouTube's listing only says "1 year ago", which is a year back to the day; the title
  // says which day of that year it was.
  const yearAgo = Math.floor(new Date(2025, 11, 29, 12).getTime() / 1000);
  assert.equal(videoDate({ title: 'The Phasmo Team Is Back! | Jan 21st | ExampleStreamer VODs', approxAt: yearAgo }), '2025-01-21');
  assert.equal(videoDate({ title: '24 Hour Live Stream! | July 5th', uploadDate: '20250708', approxAt: yearAgo }), '2025-07-05');
  assert.equal(cleanTitle('24 Hour Live Stream! (Part 2) | July 5th | ExampleStreamer VODs'), '24 Hour Live Stream! (Part 2)');
  assert.equal(streamTitle('[{date}] {title}', { title: 'Christmas Games! | Dec 23rd | ExampleStreamer VODs', uploadDate: '20241226' }), '[Dec 23, 2024] Christmas Games!');
});

test('the name of the VOD channel at the end of a title is left off', () => {
  assert.equal(cleanTitle('GTA 6 - First Playthrough - Part 10 | December 2nd | ExampleStreamer VODs'), 'GTA 6 - First Playthrough - Part 10');
  assert.equal(cleanTitle('GTA 6 IS FINALLY HERE! | ExampleStreamer VODs'), 'GTA 6 IS FINALLY HERE!');
  assert.equal(cleanTitle('Resident Evil (1996) On OG Hardware | First Time in 20+ Years'), 'Resident Evil (1996) On OG Hardware | First Time in 20+ Years');
  assert.equal(cleanTitle('Watching my old VODs'), 'Watching my old VODs');
});

test('words of the format itself are never cut off: a long title gives way to them', () => {
  const v = { title: 'y'.repeat(300), uploadDate: '20241226' };
  const t = streamTitle('[{date}] {title} | !schedule', v);
  assert.equal(t.length, 140);
  assert.ok(t.startsWith('[Dec 26, 2024] yyy'));
  assert.ok(t.endsWith('... | !schedule'));
  assert.equal(streamTitle('[{date}] {title} | !schedule', { title: 'Short one', uploadDate: '20241226' }), '[Dec 26, 2024] Short one | !schedule');
});
