// The player's choice between the graphics chip and the processor, run against a stand-in
// for ffmpeg: no process is started. Each stand-in is told how its run goes.
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { createPlayer } from './player.js';

const PROBE = '  Duration: 01:00:00.00, start: 0.000000\n  Stream #0:0: Video: h264 (High), yuv420p(tv, bt709), 1920x1080 [SAR 1:1 DAR 16:9], 60 fps\n  Stream #0:1: Audio: aac\n';
const qsv = { width: 1920, height: 1080, fps: 60, videoBitrateK: 6000, audioBitrateK: 160, encoder: 'h264_qsv', preset: 'veryfast', gpuPicture: true };

// script(kind, args) says what a feeder does: { seconds, code, error }.
function rig(script, probeText = PROBE, options = {}) {
  const runs = [];
  const spawn = (cmd, args) => {
    const child = new EventEmitter();
    child.stdin = new PassThrough();
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.kill = () => setImmediate(() => child.emit('close', null));
    child.stdin.resume();
    const isPusher = args.includes('pipe:0') && args.includes('copy');
    const isProbe = !isPusher && !args.includes('pipe:1');
    if (isProbe) {
      setImmediate(() => { child.stderr.end(probeText); child.emit('close', 1); });
    } else if (isPusher) {
      child.stdin.on('finish', () => child.emit('close', 0));
    } else {
      const gpu = args.includes('-hwaccel');
      runs.push(gpu ? 'gpu' : 'software');
      const how = script(gpu ? 'gpu' : 'software', args);
      if (how.rate) {
        // Keeps writing, at this many seconds of video for each second that passes, until stopped.
        const began = Date.now();
        const timer = setInterval(() => {
          child.stdout.write(Buffer.alloc(188));
          child.stderr.write(`out_time_us=${Math.round((Date.now() - began) * 1000 * how.rate)}\n`);
        }, 5);
        child.kill = () => { clearInterval(timer); setImmediate(() => { child.stdout.end(); child.stderr.end(); child.emit('close', null); }); };
        return child;
      }
      setImmediate(() => {
        if (how.seconds > 0) {
          child.stdout.write(Buffer.alloc(188));
          child.stderr.write(`out_time_us=${Math.round(how.seconds * 1e6)}\n`);
        }
        if (how.error) child.stderr.write(`${how.error}\n`);
        setImmediate(() => { child.stdout.end(); child.stderr.end(); child.emit('close', how.code); });
      });
    }
    return child;
  };
  const logs = [];
  const player = createPlayer({ ffmpeg: 'ffmpeg', log: (line) => logs.push(line), spawn, chipChain: true, ...options });
  player.startPusher('preview');
  return { player, runs, logs };
}

test('a video the graphics chip takes plays there and nowhere else', async () => {
  const { player, runs } = rig(() => ({ seconds: 3600, code: 0 }));
  const r = await player.playFile(qsv, 'a.mp4', { duration: 3600 });
  assert.deepEqual(runs, ['gpu']);
  assert.equal(r.reason, 'ended');
  assert.equal(r.position, 3600);
  await player.stopPusher();
});

test('a video the chip refuses is played again at once the software way', async () => {
  const { player, runs, logs } = rig((kind) => (kind === 'gpu' ? { seconds: 0, code: 1, error: 'Failed to setup VAAPI decoding' } : { seconds: 3600, code: 0 }));
  const r = await player.playFile(qsv, 'a.mp4', { startSec: 100, duration: 3700 });
  assert.deepEqual(runs, ['gpu', 'software']);
  assert.equal(r.reason, 'ended');
  assert.equal(r.position, 3700);
  assert.ok(logs.some((l) => /graphics chip would not/.test(l) && /Failed to setup VAAPI decoding/.test(l)));
  await player.stopPusher();
});

test('a try on the chip that ends at once with nothing written is not taken as the video played', async () => {
  const { player, runs } = rig((kind) => (kind === 'gpu' ? { seconds: 0, code: 0 } : { seconds: 3600, code: 0 }));
  const r = await player.playFile(qsv, 'a.mp4', { duration: 3600 });
  assert.deepEqual(runs, ['gpu', 'software']);
  assert.equal(r.position, 3600);
  await player.stopPusher();
});

test('after three refusals in a row the chip is left alone, and a video that works clears the count', async () => {
  let chipWorks = false;
  const { player, runs, logs } = rig((kind) => (kind === 'gpu' && !chipWorks ? { seconds: 0, code: 1, error: 'no' } : { seconds: 600, code: 0 }));
  for (let i = 0; i < 2; i += 1) await player.playFile(qsv, 'a.mp4', { duration: 600 });
  chipWorks = true;
  await player.playFile(qsv, 'a.mp4', { duration: 600 });   // works: the two before it are forgotten
  chipWorks = false;
  for (let i = 0; i < 4; i += 1) await player.playFile(qsv, 'a.mp4', { duration: 600 });
  assert.deepEqual(runs, ['gpu', 'software', 'gpu', 'software', 'gpu', 'gpu', 'software', 'gpu', 'software', 'gpu', 'software', 'software']);
  assert.equal(player.stats().gpuGaveUp, 'refused');
  assert.ok(logs.some((l) => /3 videos in a row/.test(l)));
  // Switching the setting off and on tries the chip again.
  await player.playFile({ ...qsv, gpuPicture: false }, 'a.mp4', { duration: 600 });
  chipWorks = true;
  await player.playFile(qsv, 'a.mp4', { duration: 600 });
  assert.deepEqual(runs.slice(-2), ['software', 'gpu']);
  assert.ok(!player.stats().gpuGaveUp);
  await player.stopPusher();
});

test('the chip is not tried for a picture of another shape, with another encoder, or switched off', async () => {
  const tall = PROBE.replace('1920x1080', '1440x1080');
  const a = rig(() => ({ seconds: 600, code: 0 }), tall);
  await a.player.playFile(qsv, 'a.mp4', { duration: 600 });
  assert.deepEqual(a.runs, ['software']);
  await a.player.stopPusher();
  const b = rig(() => ({ seconds: 600, code: 0 }));
  await b.player.playFile({ ...qsv, encoder: 'libx264' }, 'a.mp4', { duration: 600 });
  await b.player.playFile({ ...qsv, gpuPicture: false }, 'a.mp4', { duration: 600 });
  assert.deepEqual(b.runs, ['software', 'software']);
  await b.player.stopPusher();
});

test('a bad spot an hour into a video on the chip is left to the usual rules', async () => {
  const { player, runs } = rig(() => ({ seconds: 3000, code: 1, error: 'Invalid data found when processing input' }));
  const r = await player.playFile(qsv, 'a.mp4', { duration: 3600 });
  assert.deepEqual(runs, ['gpu']);
  assert.equal(r.reason, 'failed');
  assert.equal(r.position, 3000);
  await player.stopPusher();
});

test('a video the chip makes too slowly carries on the software way from where it was', async () => {
  const starts = [];
  const { player, runs, logs } = rig((kind, args) => {
    starts.push(args.includes('-ss') ? Number(args[args.indexOf('-ss') + 1]) : 0);
    return kind === 'gpu' ? { rate: 0.5 } : { seconds: 100, code: 0 };
  }, PROBE, { watchMs: 20, slowWindowMs: 150 });
  const r = await player.playFile(qsv, 'a.mp4', { startSec: 1000, duration: 9000 });
  assert.deepEqual(runs, ['gpu', 'software']);
  assert.equal(starts[0], 1000);
  // It picks up where the chip had got to (a fraction of a second in this test), two seconds back.
  assert.ok(starts[1] >= 998 && starts[1] <= 1001, String(starts[1]));
  assert.equal(r.reason, 'ended');
  assert.ok(logs.some((l) => /fell behind/.test(l)));
  assert.equal(player.stats().gpuGaveUp, 'slow');
  // Every video after it is made the software way, until the setting is switched off and on.
  await player.playFile(qsv, 'b.mp4', { duration: 600 });
  assert.equal(runs.at(-1), 'software');
  await player.playFile({ ...qsv, gpuPicture: false }, 'b.mp4', { duration: 600 });
  assert.equal(player.stats().gpuGaveUp, '');
  await player.stopPusher();
});

test('a video the chip keeps up with is left on the chip', async () => {
  // A shade over 1: the stand-in's clock ticks coarsely, and a tenth of a second of lag is a
  // large part of a window this short.
  const { player, runs } = rig(() => ({ rate: 1.1 }), PROBE, { watchMs: 20, slowWindowMs: 300 });
  const playing = player.playFile(qsv, 'a.mp4', { duration: 9000 });
  await new Promise((resolve) => setTimeout(resolve, 900));
  const seen = [...runs];
  const onChip = player.stats().gpu;
  player.stop('skip');
  const r = await playing;
  await player.stopPusher();
  assert.deepEqual(seen, ['gpu']);
  assert.ok(onChip);
  assert.equal(r.reason, 'skip');
});

test('on a machine without the chip chain, a Windows PC, Quick Sync only encodes and the chip is never tried', async () => {
  const { player, runs } = rig(() => ({ seconds: 600, code: 0 }), undefined, { chipChain: false });
  const r = await player.playFile(qsv, 'a.mp4', { duration: 600 });
  assert.deepEqual(runs, ['software']);
  assert.equal(r.reason, 'ended');
  assert.equal(player.stats().gpuGaveUp, '');
  await player.stopPusher();
});
