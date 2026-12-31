import test from 'node:test';
import assert from 'node:assert/strict';
import { createGate, gateStream, FIRST_PID } from './ts-gate.js';

// One MPEG-TS packet: its stream, whether a frame starts in it, and a number to know it by.
function pkt(pid, start, n) {
  const b = Buffer.alloc(188, 0xff);
  b[0] = 0x47;
  b[1] = (start ? 0x40 : 0) | ((pid >> 8) & 0x1f);
  b[2] = pid & 0xff;
  b[3] = 0x10;
  b.writeUInt32BE(n, 4);
  return b;
}
const V = FIRST_PID;
const read = (pieces) => {
  const all = Buffer.concat(pieces);
  const out = [];
  for (let i = 0; i + 188 <= all.length; i += 188) out.push({ pid: ((all[i + 1] & 0x1f) << 8) | all[i + 2], start: !!(all[i + 1] & 0x40), n: all.readUInt32BE(i + 4) });
  return out;
};
// A feeder's first moments: the tables, then sound before the picture, as an encoder with no
// B-frames writes it.
function soundFirst(video = 1) {
  const A = V + video;
  const list = [pkt(0, true, 1), pkt(0x1000, true, 2), pkt(A, true, 3), pkt(A, false, 4)];
  let n = 5;
  for (let frame = 0; frame < 4; frame += 1) {
    for (let t = 0; t < video; t += 1) { list.push(pkt(V + t, true, n)); n += 1; list.push(pkt(V + t, false, n)); n += 1; }
    list.push(pkt(A, true, n)); n += 1;
  }
  return list;
}

test('sound that leads is held until the picture has begun its second frame', () => {
  const gate = createGate({ video: 1 });
  const input = soundFirst(1);
  const out = read(gate.push(Buffer.concat(input)));
  assert.ok(gate.open);
  assert.equal(out.length, input.length, 'every packet comes out');
  const firstSound = out.findIndex((p) => p.pid === V + 1);
  const secondFrame = out.findIndex((p, i) => p.pid === V && p.start && out.slice(0, i).some((q) => q.pid === V && q.start));
  assert.ok(secondFrame >= 0 && firstSound > secondFrame, 'the sound comes after the second frame starts');
  // The tables are never held.
  assert.deepEqual(out.slice(0, 2).map((p) => p.pid), [0, 0x1000]);
  // Each stream's own packets are still in the order they were written.
  for (const pid of [V, V + 1]) {
    const mine = out.filter((p) => p.pid === pid).map((p) => p.n);
    assert.deepEqual(mine, [...mine].sort((a, b) => a - b));
  }
});

test('with several video tracks none gets to its third frame before all have begun their second', () => {
  const gate = createGate({ video: 3 });
  // Track 0 runs ahead of the others, as a 60 fps track does beside 30 fps ones.
  const input = [pkt(V, true, 1), pkt(V, true, 2), pkt(V, true, 3), pkt(V, true, 4), pkt(V + 3, true, 5),
    pkt(V + 1, true, 6), pkt(V + 2, true, 7), pkt(V + 1, true, 8), pkt(V, true, 9), pkt(V + 2, true, 10), pkt(V + 2, true, 11)];
  const out = read(gate.push(Buffer.concat(input)));
  assert.equal(out.length, input.length);
  const seen = [0, 0, 0];
  for (const p of out) {
    if (p.pid >= V + 3) { assert.ok(seen.every((n) => n >= 2), 'sound only after every track has begun twice'); continue; }
    seen[p.pid - V] += 1;
    if (seen[p.pid - V] >= 3) assert.ok(seen.every((n) => n >= 2), `track ${p.pid - V} was let run ahead`);
  }
  assert.deepEqual(out.filter((p) => p.pid === V).map((p) => p.n), [1, 2, 3, 4, 9]);
});

test('the pieces can be cut anywhere, and nothing is lost or changed', () => {
  const input = Buffer.concat(soundFirst(2));
  const whole = Buffer.concat(createGate({ video: 2 }).push(input));
  for (const size of [1, 7, 187, 188, 189, 1000]) {
    const gate = createGate({ video: 2 });
    const pieces = [];
    for (let i = 0; i < input.length; i += size) pieces.push(...gate.push(input.subarray(i, i + size)));
    pieces.push(...gate.end());
    assert.ok(Buffer.concat(pieces).equals(whole), `cut every ${size} bytes`);
  }
  assert.equal(whole.length, input.length);
  // Once open, what comes in goes straight out.
  const gate = createGate({ video: 2 });
  gate.push(input);
  const more = Buffer.from('anything at all');
  assert.deepEqual(gate.push(more), [more]);
});

test('anything that is not the expected stream opens the gate and passes untouched', () => {
  const gate = createGate({ video: 1 });
  const junk = Buffer.alloc(400, 1);
  assert.ok(Buffer.concat(gate.push(junk)).equals(junk));
  assert.ok(gate.open);
  // Held sound is let go ahead of it.
  const g2 = createGate({ video: 1 });
  const first = g2.push(Buffer.concat([pkt(V + 1, true, 1), pkt(V + 1, false, 2)]));
  assert.equal(first.length, 0);
  const out = Buffer.concat(g2.push(junk));
  assert.equal(out.length, 188 * 2 + 400);
  assert.ok(out.subarray(376).equals(junk));
});

test('a video that ends before the gate opens still hands everything on, and so does one that holds too much', () => {
  const gate = createGate({ video: 1 });
  const input = [pkt(V + 1, true, 1), pkt(V, true, 2), pkt(V + 1, true, 3)];
  const part = Buffer.concat([...input, Buffer.from([0x47, 1, 2])]);
  const out = [...gate.push(part), ...gate.end()];
  assert.equal(Buffer.concat(out).length, part.length);
  const small = createGate({ video: 1, max: 188 * 3 });
  const many = [];
  for (let i = 0; i < 10; i += 1) many.push(pkt(V + 1, true, i));
  assert.equal(Buffer.concat(small.push(Buffer.concat(many))).length, 1880);
  assert.ok(small.open);
});

test('as a stream it passes a feeder through', async () => {
  const s = gateStream({ video: 1 });
  const got = [];
  s.on('data', (d) => got.push(d));
  const input = Buffer.concat(soundFirst(1));
  s.write(input.subarray(0, 500));
  s.end(input.subarray(500));
  await new Promise((ok) => s.on('end', ok));
  assert.equal(Buffer.concat(got).length, input.length);
  assert.equal(read(got)[2].pid, V, 'the picture leads');
});
