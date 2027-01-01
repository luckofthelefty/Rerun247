import test from 'node:test';
import assert from 'node:assert/strict';
import { moveUpNext } from './up-next.js';

const rows = (text) => text.split(' ').map((w) => ({ videoId: w, from: { q: 'queue', s: 'schedule', h: 'held', r: 'rotation' }[w[0]] }));
const plan = (queue, bag) => ({ queue: [...queue], bag: [...bag], seen: [...bag] });

test('a rotation row moved among rotation rows changes the rotation order and stays out of the queue', () => {
  const p = plan([], ['r1', 'r2', 'r3', 'r4']);
  assert.deepEqual(moveUpNext(p, rows('r1 r2 r3'), 2, 0), { ok: true });
  assert.deepEqual([p.bag, p.queue], [['r3', 'r1', 'r2', 'r4'], []]);
  moveUpNext(p, rows('r3 r1 r2'), 0, 2);
  assert.deepEqual(p.bag, ['r1', 'r2', 'r3', 'r4']);
});

test('a rotation row dropped above a showing joins the queue and plays first', () => {
  const p = plan([], ['r1', 'r2']);
  assert.deepEqual(moveUpNext(p, rows('s1 s2 r1 r2'), 3, 0), { ok: true });
  assert.deepEqual(p.queue, ['r2']);
  // Behind what is already queued when that is all that is above it.
  const q = plan(['q1'], ['r1']);
  moveUpNext(q, rows('q1 s1 r1'), 2, 1);
  assert.deepEqual(q.queue, ['q1', 'r1']);
});

test('a rotation row dropped among queued rows is queued at that place', () => {
  const p = plan(['q1', 'q2'], ['r1']);
  moveUpNext(p, rows('q1 q2 r1'), 2, 1);
  assert.deepEqual(p.queue, ['q1', 'r1', 'q2']);
});

test('queued rows change places in the queue', () => {
  const p = plan(['q1', 'q2', 'q3'], ['r1']);
  moveUpNext(p, rows('q1 q2 q3 r1'), 0, 2);
  assert.deepEqual([p.queue, p.bag], [['q2', 'q3', 'q1'], ['r1']]);
  moveUpNext(p, rows('q2 q3 q1 r1'), 2, 0);
  assert.deepEqual(p.queue, ['q1', 'q2', 'q3']);
});

test('a queued row dropped down among the rotation leaves the queue, when the rotation may play it', () => {
  const p = plan(['q1'], ['r1', 'r2']);
  assert.deepEqual(moveUpNext(p, rows('q1 s1 r1 r2'), 0, 3), { ok: true });
  assert.deepEqual([p.queue, p.bag], [[], ['r1', 'r2', 'q1']]);
  assert.ok(p.seen.includes('q1'));
  const no = plan(['q1'], ['r1', 'r2']);
  assert.match(moveUpNext(no, rows('q1 s1 r1 r2'), 0, 2, () => false).error, /not in the rotation/);
  assert.deepEqual([no.queue, no.bag], [['q1'], ['r1', 'r2']]);
});

test('a rotation row goes behind the rotation row above it when a showing is under it', () => {
  const p = plan([], ['r1', 'r2', 'r3']);
  moveUpNext(p, rows('r1 s1 r2 r3'), 3, 1);
  assert.deepEqual(p.bag, ['r1', 'r3', 'r2']);
});

test('scheduled rows and the video that carries on keep their places, and nothing goes between two scheduled rows', () => {
  const p = plan([], ['r1']);
  assert.match(moveUpNext(p, rows('s1 s2 r1'), 0, 1).error, /keep their order/);
  assert.match(moveUpNext(p, rows('h1 r1 r2'), 0, 1).error, /carries on/);
  assert.match(moveUpNext(p, rows('s1 s2 r1'), 2, 1).error, /between scheduled/);
  assert.deepEqual([p.queue, p.bag], [[], ['r1']]);
});

test('a list that no longer matches the plan is refused', () => {
  const p = plan([], ['r1', 'r2']);
  assert.match(moveUpNext(p, rows('r1 r2 r9'), 0, 2).error, /has changed/);
  assert.match(moveUpNext(p, rows('r1 r2'), 5, 0).error, /has changed/);
  assert.deepEqual(moveUpNext(p, rows('r1 r2'), 1, 1), { ok: true });
  assert.deepEqual(p.bag, ['r1', 'r2']);
});
