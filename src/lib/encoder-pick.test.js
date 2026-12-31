import test from 'node:test';
import assert from 'node:assert/strict';
import { candidates, chosen, toTry, whyNot, pickedLine, trialKey, encoderName } from './encoder-pick.js';
import { trialArgs } from './ffargs.js';
import { createEncoderPick } from '../encoder-pick.js';
import { cleanSettings, DEFAULTS } from './settings.js';

const S = { width: 1920, height: 1080, fps: 60, videoBitrateK: 6000, audioBitrateK: 160, preset: 'veryfast' };

test('a card of its own is tried before the graphics built into the processor', () => {
  assert.deepEqual(candidates('win32'), ['h264_nvenc', 'h264_amf', 'h264_qsv']);
  assert.deepEqual(candidates('linux'), ['h264_nvenc', 'h264_qsv', 'h264_vaapi']);
  assert.deepEqual(candidates('darwin'), []);
});

test('the first that worked is used, and the processor when none did', () => {
  assert.equal(chosen([{ encoder: 'h264_nvenc', ok: false }, { encoder: 'h264_amf', ok: true }]), 'h264_amf');
  assert.equal(chosen([{ encoder: 'h264_nvenc', ok: false }]), 'libx264');
  assert.equal(chosen([]), 'libx264');
  assert.equal(chosen([{ encoder: 'h264_nvenc', ok: true }, { encoder: 'h264_qsv', ok: true }], new Set(['h264_nvenc'])), 'h264_qsv');
});

test('trying stops at the first that works and goes on past one set aside', () => {
  const order = candidates('win32');
  assert.deepEqual(toTry(order, []), order);
  assert.deepEqual(toTry(order, [{ encoder: 'h264_nvenc', ok: true }]), []);
  assert.deepEqual(toTry(order, [{ encoder: 'h264_nvenc', ok: true }], new Set(['h264_nvenc'])), ['h264_amf', 'h264_qsv']);
  assert.deepEqual(toTry(order, order.map((encoder) => ({ encoder, ok: false }))), []);
});

test('the trial is the encoder with the settings a video gets, into nothing', () => {
  const a = trialArgs({ ...S, encoder: 'h264_nvenc' });
  const text = a.join(' ');
  assert.match(text, /-f lavfi -i testsrc2=s=1920x1080:r=60/);
  assert.match(text, /-c:v h264_nvenc .*-b:v 6000k/);
  assert.match(text, /-frames:v 30/);
  assert.deepEqual(a.slice(-4), ['-an', '-f', 'null', '-']);
  assert.match(trialArgs({ ...S, encoder: 'h264_vaapi', vaapiDevice: '/dev/dri/renderD129' }).join(' '), /-vaapi_device \/dev\/dri\/renderD129 .*format=nv12,hwupload/);
  assert.match(trialArgs({ ...S, encoder: 'h264_qsv' }).join(' '), /-vf format=nv12 -c:v h264_qsv/);
});

test('one line says why an encoder would not start', () => {
  assert.equal(whyNot('[h264_nvenc @ 000001] Cannot load nvcuda.dll\nError while opening encoder - maybe incorrect parameters\nConversion failed!'), 'Cannot load nvcuda.dll');
  assert.equal(whyNot(''), 'it would not start');
  assert.ok(whyNot('x'.repeat(400)).length <= 140);
});

test('the log names what is used and what would not start', () => {
  assert.equal(pickedLine([{ encoder: 'h264_nvenc', ok: true }], 'h264_nvenc'), 'encoder: Automatic uses NVIDIA graphics card');
  assert.equal(pickedLine([{ encoder: 'h264_nvenc', ok: false }, { encoder: 'h264_amf', ok: false }, { encoder: 'h264_qsv', ok: false }], 'libx264'),
    'encoder: Automatic uses the processor (x264) (would not start: NVIDIA graphics card, AMD graphics card, Intel graphics (Quick Sync))');
  assert.equal(encoderName('h264_qsv'), 'Intel graphics (Quick Sync)');
  assert.equal(trialKey(S), '1920x1080@60');
});

// A stand-in for ffmpeg: says which encoders work, and counts what it was asked.
function standIn(works, opts = {}) {
  const asked = [];
  const run = async (_ffmpeg, args) => {
    const encoder = args[args.indexOf('-c:v') + 1];
    asked.push(encoder);
    if (opts.missing) return { ok: false, error: 'spawn ffmpeg ENOENT', missing: true };
    return works.includes(encoder) ? { ok: true, error: '' } : { ok: false, error: `[${encoder} @ 1] No capable devices found` };
  };
  return { asked, run };
}

test('the picker tries in order, stops at the first that works and remembers it', async () => {
  const ff = standIn(['h264_amf', 'h264_qsv']);
  const logs = [];
  const p = createEncoderPick({ ffmpeg: 'ffmpeg', platform: 'win32', run: ff.run, log: (m) => logs.push(m) });
  assert.equal(await p.pick(S), 'h264_amf');
  assert.deepEqual(ff.asked, ['h264_nvenc', 'h264_amf']);
  assert.equal(await p.pick(S), 'h264_amf');
  assert.equal(ff.asked.length, 2, 'the same picture is not tried twice');
  assert.match(logs[0], /uses AMD graphics card \(would not start: NVIDIA graphics card\)/);
  assert.equal(p.tried[0].why, 'No capable devices found');
});

test('another picture, or a fresh look, is tried again', async () => {
  const ff = standIn(['h264_nvenc']);
  const p = createEncoderPick({ ffmpeg: 'ffmpeg', platform: 'win32', run: ff.run });
  await p.pick(S);
  await p.pick({ ...S, width: 1280, height: 720 });
  assert.equal(ff.asked.length, 2);
  await p.pick({ ...S, width: 1280, height: 720 }, { fresh: true });
  assert.equal(ff.asked.length, 3);
});

test('an encoder that fails a real video is left alone and the next is tried', async () => {
  const ff = standIn(['h264_nvenc', 'h264_qsv']);
  const p = createEncoderPick({ ffmpeg: 'ffmpeg', platform: 'win32', run: ff.run });
  assert.equal(await p.pick(S), 'h264_nvenc');
  p.setAside('h264_nvenc');
  assert.equal(await p.pick(S), 'h264_qsv');
  assert.deepEqual(ff.asked, ['h264_nvenc', 'h264_amf', 'h264_qsv']);
  p.setAside('h264_qsv');
  assert.equal(await p.pick(S), 'libx264');
  assert.equal(await p.pick(S, { fresh: true }), 'h264_nvenc', 'a fresh look takes back what was set aside');
});

test('with none that works it is the processor, and a machine with nothing to try is not asked', async () => {
  const none = standIn([]);
  assert.equal(await createEncoderPick({ ffmpeg: 'ffmpeg', platform: 'linux', run: none.run }).pick(S), 'libx264');
  assert.deepEqual(none.asked, ['h264_nvenc', 'h264_qsv', 'h264_vaapi']);
  const mac = standIn(['h264_nvenc']);
  assert.equal(await createEncoderPick({ ffmpeg: 'ffmpeg', platform: 'darwin', run: mac.run }).pick(S), 'libx264');
  assert.equal(mac.asked.length, 0);
});

test('without ffmpeg nothing is learned, and it is asked again', async () => {
  const ff = standIn(['h264_nvenc'], { missing: true });
  const p = createEncoderPick({ ffmpeg: 'ffmpeg', platform: 'win32', run: ff.run });
  assert.equal(await p.pick(S), 'libx264');
  assert.equal(await p.pick(S), 'libx264');
  assert.equal(ff.asked.length, 2);
});

test('the setting: Automatic for a new install, and a saved choice is kept', () => {
  assert.equal(DEFAULTS.encoder, 'auto');
  assert.equal(cleanSettings({}, DEFAULTS).encoder, 'auto');
  assert.equal(cleanSettings({ encoder: 'libx264' }, DEFAULTS).encoder, 'libx264');
  assert.equal(cleanSettings({ encoder: 'h264_qsv' }, DEFAULTS).encoder, 'h264_qsv');
  assert.equal(cleanSettings({ encoder: 'something else' }, DEFAULTS).encoder, 'auto');
});
