const { test } = require('node:test');
const assert = require('node:assert/strict');
const { startState, updatePlan, menuItem, readyQuestion, readyBalloon, shouldAsk } = require('./updates');

test('an installed copy looks for updates, a run from source does not', () => {
  assert.deepEqual(updatePlan({}, true), { on: true, url: '' });
  assert.deepEqual(updatePlan({}, false), { on: false, url: '' });
});

test('it can be switched off, and pointed at a stand-in', () => {
  assert.equal(updatePlan({ RERUN247_UPDATE: 'off' }, true).on, false);
  assert.equal(updatePlan({ RERUN247_UPDATE: 'OFF', RERUN247_UPDATE_URL: 'http://127.0.0.1:9/' }, true).on, false);
  assert.deepEqual(updatePlan({ RERUN247_UPDATE_URL: 'http://127.0.0.1:9/u' }, false), { on: true, url: 'http://127.0.0.1:9/u' });
  assert.deepEqual(updatePlan({ RERUN247_UPDATE_URL: 'file:///c:/x' }, false), { on: false, url: '' });
});

test('the tray line says where things stand', () => {
  const s = startState();
  assert.deepEqual(menuItem(s, '0.2.0'), { label: 'Look for an update (this is 0.2.0)', enabled: true, does: 'check' });
  assert.equal(menuItem({ ...s, phase: 'checking' }, '0.2.0').enabled, false);
  assert.equal(menuItem({ ...s, phase: 'downloading', version: '0.3.0', percent: 41.6 }, '0.2.0').label, 'Getting version 0.3.0 (42%)');
  assert.equal(menuItem({ ...s, phase: 'downloading', version: '0.3.0' }, '0.2.0').label, 'Getting version 0.3.0');
  assert.deepEqual(menuItem({ ...s, phase: 'ready', version: '0.3.0' }, '0.2.0'), { label: 'Restart to update to 0.3.0', enabled: true, does: 'install' });
  assert.equal(menuItem({ ...s, phase: 'current' }, '0.2.0').does, 'check');
  assert.equal(menuItem({ ...s, phase: 'failed', error: 'x' }, '0.2.0').does, 'check');
});

test('while the stream is on the question says it will stop', () => {
  const live = readyQuestion('0.3.0', true);
  assert.match(live.detail, /stream stops for about a minute/);
  assert.equal(live.buttons[0], 'Update now (the stream restarts)');
  const off = readyQuestion('0.3.0', false);
  assert.doesNotMatch(off.detail, /stream/);
  assert.deepEqual(off.buttons, ['Update now', 'Later']);
  assert.match(readyBalloon('0.3.0').content, /next time you quit/);
});

test('a version is asked about once', () => {
  const ready = { ...startState(), phase: 'ready', version: '0.3.0' };
  assert.equal(shouldAsk(ready, ''), true);
  assert.equal(shouldAsk(ready, '0.3.0'), false);
  assert.equal(shouldAsk(ready, '0.2.9'), true);
  assert.equal(shouldAsk({ ...ready, phase: 'downloading' }, ''), false);
});
