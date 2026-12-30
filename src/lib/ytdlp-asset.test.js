import { test } from 'node:test';
import assert from 'node:assert/strict';
import { assetFor, installedPath, sumFor } from './ytdlp-asset.js';

test('the release file is chosen by the machine', () => {
  assert.equal(assetFor('linux', 'x64'), 'yt-dlp_linux');
  assert.equal(assetFor('linux', 'arm64'), 'yt-dlp_linux_aarch64');
  assert.equal(assetFor('win32', 'x64'), 'yt-dlp.exe');
  assert.equal(assetFor('linux', 'arm'), '');
  assert.equal(assetFor('sunos', 'x64'), '');
});

test('it is kept in the data folder', () => {
  assert.match(installedPath('/data', 'linux').replace(/\\/g, '/'), /^\/data\/tools\/yt-dlp$/);
  assert.match(installedPath('/data', 'win32').replace(/\\/g, '/'), /\/tools\/yt-dlp\.exe$/);
});

test('a checksum is read for exactly the file asked for', () => {
  const a = 'a'.repeat(64);
  const b = 'B'.repeat(64);
  const list = `${a}  yt-dlp_linux_aarch64\n${b}  yt-dlp_linux\nnot a line\n${a} *yt-dlp.exe\n`;
  assert.equal(sumFor(list, 'yt-dlp_linux'), 'b'.repeat(64));
  assert.equal(sumFor(list, 'yt-dlp_linux_aarch64'), a);
  assert.equal(sumFor(list, 'yt-dlp.exe'), a);
  assert.equal(sumFor(list, 'yt-dlp'), '');
  assert.equal(sumFor('', 'yt-dlp_linux'), '');
});
