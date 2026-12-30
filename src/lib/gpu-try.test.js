import test from 'node:test';
import assert from 'node:assert/strict';
import { gpuVerdict, fellBehind, GPU_STRIKES } from './gpu-try.js';

test('a try on the graphics chip that got nowhere is played again in software', () => {
  assert.equal(gpuVerdict({ reason: 'failed', played: 0, left: 3600 }), 'again');
  assert.equal(gpuVerdict({ reason: 'failed', played: 2.4, left: null }), 'again');
  // It ended at once with no error and no picture: the file had an hour left.
  assert.equal(gpuVerdict({ reason: 'ended', played: 0, left: 3600 }), 'again');
  assert.equal(gpuVerdict({ reason: 'ended', played: 0, left: null }), 'again');
});

test('a video that got going is left to the usual rules', () => {
  assert.equal(gpuVerdict({ reason: 'failed', played: 20, left: 3600 }), 'leave');   // a bad spot in the file
  assert.equal(gpuVerdict({ reason: 'failed', played: 4000, left: 9000 }), 'worked');
  assert.equal(gpuVerdict({ reason: 'ended', played: 3600, left: 3600 }), 'worked');
  // The last few seconds of a video picked up near its end really do end at once.
  assert.equal(gpuVerdict({ reason: 'ended', played: 3, left: 4 }), 'leave');
  // Stopped from outside (a skip, a restart, the broadcast going down) says nothing about the chip.
  for (const reason of ['skip', 'cut', 'pusher', 'restart', 'ready']) assert.equal(gpuVerdict({ reason, played: 1, left: 3600 }), 'leave');
  assert.ok(GPU_STRIKES >= 2);
});

test('a video on the chip is behind when two minutes made less than 93 of every 100 seconds', () => {
  const run = (rate, seconds, hiccupAt = -1) => {
    const marks = [];
    let sec = 0;
    for (let t = 0; t <= seconds; t += 5) {
      marks.push({ at: t * 1000, sec });
      sec += t >= hiccupAt && t < hiccupAt + 5 ? 0 : 5 * rate;
    }
    return marks;
  };
  assert.ok(!fellBehind(run(1, 600)));
  assert.ok(!fellBehind(run(0.5, 100)), 'not said before a whole window has gone by');
  assert.ok(fellBehind(run(0.9, 130)), 'nine frames of every ten');
  assert.ok(fellBehind(run(0.82, 300)));
  assert.ok(!fellBehind(run(0.96, 300)));
  assert.ok(!fellBehind(run(1, 300, 200)), 'a disk that took five seconds to wake');
  assert.ok(!fellBehind([]) && !fellBehind([{ at: 0, sec: 0 }]));
});
