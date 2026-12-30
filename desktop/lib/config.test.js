const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { cleanConfig, readConfig, writeConfig, trayText } = require('./config');
const { freePort } = require('./free-port');
const { haveFfmpeg, FFMPEG } = require('./ffmpeg-get');
const { noticePage } = require('./pages');

test('the app starts with the page kept to this PC', () => {
  assert.equal(cleanConfig(undefined).lan, false);
  assert.equal(cleanConfig({ lan: 'yes' }).lan, false);
  assert.equal(cleanConfig({ lan: true }).lan, true);
});

test('a window size that makes no sense is not kept', () => {
  assert.deepEqual([cleanConfig({ width: 20, height: 'x' }).width, cleanConfig({ width: 20, height: 'x' }).height], [900, 900]);
});

test('choices are written and read back, and a broken file reads as the defaults', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ao-desk-'));
  const file = path.join(dir, 'desktop.json');
  writeConfig(file, { lan: true, toldTray: true, width: 1000, height: 700 });
  assert.deepEqual(readConfig(file), { lan: true, toldTray: true, width: 1000, height: 700 });
  fs.writeFileSync(file, '{ not json');
  assert.equal(readConfig(file).lan, false);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('the tray says what the stream is doing', () => {
  assert.equal(trayText(null), 'Rerun 24/7: starting');
  assert.equal(trayText({ state: 'live', title: 'A long night' }), 'Rerun 24/7: live\nA long night');
  assert.equal(trayText({ state: 'off', streaming: false }), 'Rerun 24/7: the stream is off');
  assert.equal(trayText({ state: 'needs-key' }), 'Rerun 24/7: needs a stream key');
});

test('a port in use is passed over for the next one', async () => {
  const net = require('node:net');
  const holder = net.createServer();
  await new Promise((r) => { holder.listen(0, '127.0.0.1', r); });
  const taken = holder.address().port;
  const got = await freePort(taken, 5);
  assert.ok(got > taken && got < taken + 5);
  await new Promise((r) => { holder.close(r); });
});

test('an ffmpeg is only taken as the app\'s own when its note names the expected file', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ao-ff-'));
  assert.equal(haveFfmpeg(dir), '');
  fs.writeFileSync(path.join(dir, 'ffmpeg.exe'), '');
  assert.equal(haveFfmpeg(dir), '');
  fs.writeFileSync(path.join(dir, 'ffmpeg.json'), JSON.stringify({ sha256: 'something else' }));
  assert.equal(haveFfmpeg(dir), '');
  fs.writeFileSync(path.join(dir, 'ffmpeg.json'), JSON.stringify({ sha256: FFMPEG.sha256 }));
  assert.equal(haveFfmpeg(dir), path.join(dir, 'ffmpeg.exe'));
  fs.rmSync(dir, { recursive: true, force: true });
});

test('words on the app\'s own pages cannot become markup', () => {
  const page = decodeURIComponent(noticePage('<b>Title</b>', 'a & b'));
  assert.ok(page.includes('&lt;b&gt;Title&lt;/b&gt;') && page.includes('a &amp; b'));
});
