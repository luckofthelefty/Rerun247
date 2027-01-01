import test from 'node:test';
import assert from 'node:assert/strict';
import { speedText, leftText, downloadText, readProgress } from './download-text.js';

test('a speed is written in megabytes, or kilobytes when slow', () => {
  assert.equal(speedText(12345678), '12 MB/s');
  assert.equal(speedText(2500000), '2.5 MB/s');
  assert.equal(speedText(480000), '480 KB/s');
  assert.equal(speedText(0), '');
  assert.equal(speedText(null), '');
});

test('the time left is rounded the way a person would say it', () => {
  assert.equal(leftText(40), 'about a minute left');
  assert.equal(leftText(250), 'about 4 min left');
  assert.equal(leftText(2 * 3600 + 300), 'about 2 h 5 min left');
  assert.equal(leftText(7200), 'about 2 h left');
  assert.equal(leftText(null), '');
});

test('a download is one line, with only what is known', () => {
  assert.equal(downloadText({ percent: 40.4, speed: 12345678, eta: 250 }), '40%, 12 MB/s, about 4 min left');
  assert.equal(downloadText({ percent: 3 }), '3%');
  assert.equal(downloadText(null), '');
});

test("yt-dlp's progress line is read, and what it does not know is left out", () => {
  assert.deepEqual(readProgress('PCT  41.2% SPD 12345678.9 ETA 250'), { percent: 41.2, speed: 12345678.9, eta: 250 });
  assert.deepEqual(readProgress('PCT 100.0% SPD NA ETA NA'), { percent: 100, speed: null, eta: null });
  assert.deepEqual(readProgress('PCT   5.0%'), { percent: 5, speed: null, eta: null });
  assert.equal(readProgress('[download] Destination: x.mp4'), null);
});
