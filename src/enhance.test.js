import test from 'node:test';
import assert from 'node:assert/strict';
import { createEnhance } from './enhance.js';

const KEY = 'live_123_abcDEF';
const answer = (type) => JSON.stringify({
  meta: { config_id: 'cfg-1' },
  ingest_endpoints: [{ protocol: 'RTMPS', url_template: 'rtmps://ingest.global-contribute.live-video.net/app/{stream_key}' }],
  encoder_configurations: [[1920, 1080, 6000], [1280, 720, 2500]].map(([width, height, bitrate]) => ({ type, width, height, framerate: { numerator: 60, denominator: 1 }, settings: { bitrate, bframes: 2, keyint_sec: 2, profile: 'high', target_usage: 'TU4' } })),
  audio_configurations: { live: [{ settings: { bitrate: 160 } }] },
});
const settings = { streamKey: KEY, ingest: 'rtmps://live.twitch.tv/app', encoder: 'h264_qsv', width: 1920, height: 1080, fps: 60, enhancedTracks: 0, enhancedBitrateK: 0 };
const machine = { osRelease: 'NAME="Debian GNU/Linux"\nVERSION_ID="12"\n', cards: [{ vendor: '0x8086', device: '0x46d1' }], driver: 'Intel iHD driver - 25.2.6', uname: { sysname: 'Linux', release: '6.1', version: '#1', machine: 'x86_64' } };

test('on Windows it is offered at once, with no ffmpeg tried', async () => {
  let ran = 0;
  const e = createEnhance({ platform: 'win32', run: async () => { ran += 1; return { code: 0, text: '' }; }, ask: async () => ({}), send: async () => ({ ok: true, status: 200, text: '{}' }) });
  assert.ok(e.available);
  await e.ready;
  assert.equal(ran, 0);
  assert.equal(e.why, '');
});

test('on Linux it is offered once the ffmpeg there has written two video streams into one', async () => {
  const logs = [];
  const runs = [];
  const good = createEnhance({ platform: 'linux', ffmpeg: '/usr/local/bin/ffmpeg', log: (l) => logs.push(l), run: async (ff, args) => { runs.push([ff, args.join(' ')]); return { code: 0, text: '' }; }, ask: async () => machine, send: async () => ({ ok: true, status: 200, text: answer('obs_qsv11_v2') }) });
  assert.ok(!good.available, 'not before it was tried');
  assert.match(good.why, /not been tried yet/);
  await good.ready;
  assert.ok(good.available);
  assert.equal(good.why, '');
  assert.equal(runs.length, 1);
  assert.equal(runs[0][0], '/usr/local/bin/ffmpeg');
  assert.match(runs[0][1], /-f flv pipe:1$/);
  assert.equal(logs.length, 0);

  const old = createEnhance({ platform: 'linux', log: (l) => logs.push(l), run: async () => ({ code: 234, text: 'at most one video stream' }) });
  await old.ready;
  assert.ok(!old.available);
  assert.match(old.why, /ffmpeg 8 or newer/);
  assert.match(logs[0], /^Enhanced Broadcasting is not offered: /);

  const none = createEnhance({ platform: 'linux', run: async () => ({ code: null, text: '' }) });
  await none.ready;
  assert.ok(!none.available);
  assert.match(none.why, /did not start/);

  const mac = createEnhance({ platform: 'darwin', run: async () => ({ code: 0, text: '' }) });
  await mac.ready;
  assert.ok(!mac.available);
  assert.match(mac.why, /Windows and Linux/);
});

test('on Linux Twitch is told what the machine\'s own files say, and the plan uses the machine\'s encoder', async () => {
  let sent = null;
  let asked = 0;
  const e = createEnhance({ platform: 'linux', version: '9.9.9', run: async () => ({ code: 0, text: '' }), ask: async (s) => { asked += 1; assert.equal(s.streamKey, KEY); return machine; }, send: async (body) => { sent = body; return { ok: true, status: 200, text: answer('ffmpeg_vaapi_tex') }; } });
  await e.ready;
  const p = await e.plan(settings);
  assert.equal(sent.client.name, 'rerun247');
  assert.equal(sent.client.version, '9.9.9');
  assert.equal(sent.authentication, KEY);
  assert.deepEqual([sent.capabilities.system.name, sent.capabilities.system.release, sent.capabilities.system.build], ['Debian GNU/Linux', '12', 0]);
  assert.deepEqual([sent.capabilities.gpu[0].vendor_id, sent.capabilities.gpu[0].device_id, sent.capabilities.gpu[0].driver_version], [0x8086, 0x46d1, 'Intel iHD driver - 25.2.6']);
  assert.deepEqual(p.tracks.map((t) => t.encoder), ['h264_qsv', 'h264_qsv'], 'VAAPI named by Twitch is encoded with the Quick Sync the machine uses');
  assert.match(p.target, /^rtmps:\/\/ingest\.global-contribute\.live-video\.net\/app\/live_123_abcDEF\?clientConfigId=cfg-1$/);
  await e.plan(settings);
  assert.equal(asked, 1, 'the machine is asked once');
});

test('on Linux a machine with no graphics chip to be seen says what to do about it', async () => {
  const e = createEnhance({ platform: 'linux', run: async () => ({ code: 0, text: '' }), ask: async () => ({ cards: [] }), send: async () => { throw new Error('not reached'); } });
  await e.ready;
  await assert.rejects(() => e.plan(settings), /\/dev\/dri has to be passed to the container/);
});
