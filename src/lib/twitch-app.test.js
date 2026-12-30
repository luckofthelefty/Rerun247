import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SHARED_CLIENT_ID, sharedClientId, clientIdFor, appInfo } from './twitch-app.js';

test('the person\'s own Client ID is used when they typed one', () => {
  assert.equal(clientIdFor({ twitchClientId: ' mine ' }, { TWITCH_SHARED_CLIENT_ID: 'shared' }), 'mine');
});

test('with none of their own the shared app is used', () => {
  assert.equal(clientIdFor({ twitchClientId: '' }, { TWITCH_SHARED_CLIENT_ID: 'shared' }), 'shared');
  assert.equal(clientIdFor({}, { TWITCH_SHARED_CLIENT_ID: ' shared ' }), 'shared');
  assert.equal(clientIdFor(null, { TWITCH_SHARED_CLIENT_ID: 'shared' }), 'shared');
});

test('with neither there is nothing to sign in with', () => {
  assert.equal(clientIdFor({ twitchClientId: '' }, {}), SHARED_CLIENT_ID);
});

test('the environment stands in for the built-in app', () => {
  assert.equal(sharedClientId({ TWITCH_SHARED_CLIENT_ID: 'x' }), 'x');
  assert.equal(sharedClientId({}), SHARED_CLIENT_ID);
});

test('the built-in Client ID is empty or shaped like one', () => {
  assert.match(SHARED_CLIENT_ID, /^([a-z0-9]{30})?$/);
});

test('the page is told which apps there are', () => {
  assert.deepEqual(appInfo({ twitchClientId: 'mine' }, { TWITCH_SHARED_CLIENT_ID: 's' }), { shared: true, own: true });
  assert.deepEqual(appInfo({ twitchClientId: '' }, { TWITCH_SHARED_CLIENT_ID: 's' }), { shared: true, own: false });
  assert.equal(appInfo({}, {}).shared, !!SHARED_CLIENT_ID);
});
