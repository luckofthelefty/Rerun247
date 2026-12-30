import test from 'node:test';
import assert from 'node:assert/strict';
import { fitTitle, tagView, tagFilter, tagPlace, tagColors, dayText, clockText, TAG } from './graphics.js';

test('a title is drawn at the largest size that fits, and cut short only at the smallest', () => {
  assert.deepEqual(fitTitle('Fallout New Vegas'), { text: 'Fallout New Vegas', size: 30 });
  assert.equal(fitTitle('My Waterpark Addiction Continues!').size, 30);
  assert.ok(fitTitle('OCARINA OF TIME REMAKE IS FINALLY HERE').size < 30);
  const long = fitTitle('Resident Evil: Dead Aim on Original Hardware with every weapon and no saves at all');
  assert.equal(long.size, 22);
  assert.ok(long.text.endsWith('...') && long.text.length < 70);
  assert.equal(fitTitle('  spaced   out  ').text, 'spaced out');
});

test('the tag says what is on as a video starts and now and then, and what is next before it comes', () => {
  const start = new Date(2026, 11, 29, 20, 0).getTime();
  const now = { title: 'A long night', date: '2026-08-07', startedAt: start };
  const next = { title: 'Fallout New Vegas', startsAt: start + 4 * 3600000 };
  const at = (sec) => tagView({ now, next, nowMs: start + sec * 1000 });
  assert.deepEqual(at(5), { label: 'Now playing', title: 'A long night', aside: 'Aug 7, 2026' });
  assert.equal(at(25), null);
  assert.equal(at(1799), null);
  assert.equal(at(1805).label, 'Now playing'); // every half hour
  assert.equal(at(1825), null);
  assert.equal(at(4 * 3600 - 301), null);
  assert.deepEqual(at(4 * 3600 - 299), { label: 'Up next', title: 'Fallout New Vegas', aside: '12:00 AM' });
  // What is next wins over the half hour, and nothing shows with nothing on.
  assert.equal(tagView({ now, next: { ...next, startsAt: start + 1810000 }, nowMs: start + 1805000 }).label, 'Up next');
  assert.equal(tagView({ now: null, next, nowMs: start }), null);
  assert.equal(tagView({ now, next, nowMs: start + 5000, showSec: 0 }), null);
  // Asked for in chat, either shows at any moment; hidden, nothing does.
  assert.equal(tagView({ now, next, nowMs: start + 600000, force: 'now' }).label, 'Now playing');
  assert.deepEqual(tagView({ now, next, nowMs: start + 600000, force: 'next' }), { label: 'Up next', title: 'Fallout New Vegas', aside: '12:00 AM' });
  assert.equal(tagView({ now, next: null, nowMs: start + 600000, force: 'next' }), null);
  assert.equal(tagView({ now, next, nowMs: start + 5000, hidden: true }), null);
  assert.equal(tagView({ now, next, nowMs: start + 5000, force: 'now', hidden: true }), null);
});

test('dates and times read the way they do on a clock', () => {
  assert.equal(dayText('2026-08-07'), 'Aug 7, 2026');
  assert.equal(dayText(''), '');
  assert.equal(clockText(new Date(2026, 0, 1, 22, 5).getTime()), '10:05 PM');
  assert.equal(clockText(new Date(2026, 0, 1, 0, 0).getTime()), '12:00 AM');
});

test('the words are drawn from files and never written into the filter', () => {
  const { files, filter } = tagFilter({ label: 'Up next', title: "It's 100% done: part 2, [final]", aside: '10:00 PM' });
  assert.equal(files['title.txt'], "It's 100% done: part 2, [final]");
  assert.ok(!filter.includes('100%') && !filter.includes('final'));
  assert.ok(filter.includes('expansion=none'));
  assert.equal(filter.split('drawtext').length - 1, 3);
  // With nothing for the right side that text is left out, an empty file is not drawn.
  assert.equal(tagFilter({ label: 'Now playing', title: 'x', aside: '' }).filter.split('drawtext').length - 1, 2);
});

test('the tag sits in the top right corner, scaled with the picture, never at the bottom', () => {
  assert.deepEqual(tagPlace(1920, 1080), { x: 1256, y: 20, width: 640 });
  const small = tagPlace(1280, 720);
  assert.equal(small.width, 426);
  assert.ok(small.x + small.width < 1280 && small.y < 100);
  assert.ok(TAG.top + TAG.height < 540);
});

test('the tag is drawn in the colors chosen, with a title that can be read on the panel', () => {
  const dark = tagColors({ panel: '#5a0877', accent: '#fffe00' });
  assert.deepEqual([dark.panel, dark.line, dark.label, dark.title], ['0x5a0877', '0xfffe00', '0xfffe00', '0xffffff']);
  assert.equal(tagColors({ panel: '#f4f4f4', accent: '#003366' }).title, '0x111111');
  assert.equal(tagColors({ panel: 'red', accent: null }).panel, '0x16181d');
  const { filter } = tagFilter({ label: 'Now playing', title: 'x', aside: 'Dec 1, 2026', colors: dark });
  assert.ok(filter.includes('color=0x5a0877@0.94') && filter.includes('fontcolor=0xfffe00'));
  assert.ok(tagFilter({ label: 'Now playing', title: 'x', aside: '' }).filter.includes('color=0x16181d@0.94'));
});
