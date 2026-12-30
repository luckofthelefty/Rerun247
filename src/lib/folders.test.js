import { test } from 'node:test';
import assert from 'node:assert/strict';
import { insideRoot, parentInside, shownPath } from './folders.js';

test('a folder inside the mounted one is taken as asked', () => {
  assert.equal(insideRoot('/media', '/media/streams/2024'), '/media/streams/2024');
  assert.equal(insideRoot('/media', 'streams'), '/media/streams');
  assert.equal(insideRoot('/media', ''), '/media');
});

test('anything outside the mounted folder is answered with the folder itself', () => {
  assert.equal(insideRoot('/media', '/data'), '/media');
  assert.equal(insideRoot('/media', '/media/../data'), '/media');
  assert.equal(insideRoot('/media', '../../etc'), '/media');
  assert.equal(insideRoot('/media', '/mediaplus'), '/media');
});

test('the way up stops at the mounted folder', () => {
  assert.equal(parentInside('/media', '/media/a/b'), '/media/a');
  assert.equal(parentInside('/media', '/media/a'), '/media');
  assert.equal(parentInside('/media', '/media'), null);
  assert.equal(parentInside('/media', '/elsewhere'), null);
});

test('a path is shown from the mounted folder down', () => {
  assert.equal(shownPath('/media', '/media'), '');
  assert.equal(shownPath('/media', '/media/streams/2024'), 'streams / 2024');
});

test('the same rules hold for a Windows folder on a dev PC', () => {
  assert.equal(insideRoot('D:\\vids', 'D:\\vids\\a', '\\'), 'D:\\vids\\a');
  assert.equal(insideRoot('D:\\vids', 'C:\\Windows', '\\'), 'D:\\vids');
  assert.equal(shownPath('D:\\vids', 'D:\\vids\\a\\b', '\\'), 'a / b');
});
