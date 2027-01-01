import test from 'node:test';
import assert from 'node:assert/strict';
import { downloadPlan } from './download-plan.js';

const missing = (...ids) => (id) => ids.includes(id);

test('the first coming video that is not on disk is downloaded', () => {
  assert.deepEqual(downloadPlan({ wanted: ['a', 'b', 'c'], can: missing('b', 'c') }), { start: 'b', stop: '' });
  assert.deepEqual(downloadPlan({ wanted: ['a'], can: missing() }), { start: '', stop: '' });
});

test('a download that is still the first one needed is left alone', () => {
  assert.deepEqual(downloadPlan({ wanted: ['a', 'b'], can: missing('a', 'b'), current: 'a' }), { start: '', stop: '' });
});

test('a download gives way when another video is needed first, or when its own is no longer coming', () => {
  // Play next put "n" ahead of the show whose first episode was downloading.
  assert.deepEqual(downloadPlan({ wanted: ['n', 'show1'], can: missing('n', 'show1'), current: 'show1' }), { start: '', stop: 'sooner' });
  // The show was taken off the schedule.
  assert.deepEqual(downloadPlan({ wanted: ['a', 'b'], can: missing('b'), current: 'show1' }), { start: '', stop: 'unwanted' });
  // A video put ahead that is already on disk changes nothing.
  assert.deepEqual(downloadPlan({ wanted: ['n', 'show1'], can: missing('show1'), current: 'show1' }), { start: '', stop: '' });
});

test('on hold, nothing starts and the running download is stopped', () => {
  assert.deepEqual(downloadPlan({ wanted: ['a'], can: missing('a'), paused: true }), { start: '', stop: '' });
  assert.deepEqual(downloadPlan({ wanted: ['a'], can: missing('a'), current: 'a', paused: true }), { start: '', stop: 'paused' });
});
