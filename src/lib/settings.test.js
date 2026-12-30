import { test } from 'node:test';
import assert from 'node:assert/strict';
import { channelName, cleanSettings, DEFAULTS, withEarlier } from './settings.js';

test('a Twitch channel is taken as its name, however it is typed', () => {
  assert.equal(channelName('ExampleReruns'), 'examplereruns');
  assert.equal(channelName(' @example_reruns '), 'example_reruns');
  assert.equal(channelName('https://www.twitch.tv/ExampleReruns'), 'examplereruns');
  assert.equal(channelName('https://twitch.tv/examplereruns/videos?x=1'), 'examplereruns');
  assert.equal(channelName('not a name'), '');
  assert.equal(channelName('https://example.com/someone'), '');
  assert.equal(channelName(''), '');
});

test('the channel name is kept with the settings and can be emptied', () => {
  const a = cleanSettings({ twitchChannel: 'ExampleReruns' }, DEFAULTS);
  assert.equal(a.twitchChannel, 'examplereruns');
  assert.equal(cleanSettings({ category: 'Always On' }, a).twitchChannel, 'examplereruns');
  assert.equal(cleanSettings({ twitchChannel: '' }, a).twitchChannel, '');
});

test('the restart every few hours is off at 0, and a video is waited for two hours unless set otherwise', async () => {
  const { cleanSettings, DEFAULTS } = await import('./settings.js');
  assert.equal(cleanSettings({}, DEFAULTS).restartEveryHours, 0);
  assert.equal(cleanSettings({}, DEFAULTS).restartWaitHours, 2);
  const s = cleanSettings({ restartEveryHours: '8', restartWaitHours: '0' }, DEFAULTS);
  assert.deepEqual([s.restartEveryHours, s.restartWaitHours], [8, 0]);
  assert.deepEqual([cleanSettings({ category: 'X' }, s).restartEveryHours, cleanSettings({ category: 'X' }, s).restartWaitHours], [8, 0]);
  assert.equal(cleanSettings({ restartEveryHours: 0.3 }, DEFAULTS).restartEveryHours, 1);
  assert.equal(cleanSettings({ fadeSec: 9 }, DEFAULTS).fadeSec, 5);
});

test('a time zone is kept by its name, and one this machine does not know is not taken', () => {
  assert.equal(cleanSettings({ timeZone: 'America/Chicago' }).timeZone, 'America/Chicago');
  assert.equal(cleanSettings({}).timeZone, '');
  const had = cleanSettings({ timeZone: 'Europe/Berlin' });
  assert.equal(cleanSettings({ timeZone: 'Mars/Olympus' }, had).timeZone, 'Europe/Berlin');
  assert.equal(cleanSettings({ timeZone: '' }, had).timeZone, '');
  assert.equal(cleanSettings({ fadeSec: 2 }, had).timeZone, 'Europe/Berlin');
});

test('the tag is neutral on a new install and takes two colors', () => {
  assert.equal(cleanSettings({}).tagColor, '#16181d');
  const s = cleanSettings({ tagColor: '#5A0877', tagAccent: '#fffe00' });
  assert.deepEqual([s.tagColor, s.tagAccent], ['#5a0877', '#fffe00']);
  assert.equal(cleanSettings({ tagColor: 'purple' }, s).tagColor, '#5a0877');
});

test('an install saved before the tag had colors keeps the ones it was drawn in', () => {
  const old = withEarlier({ graphics: 'corner', fadeSec: 1 });
  assert.deepEqual([cleanSettings(old).tagColor, cleanSettings(old).tagAccent], ['#5a0877', '#fffe00']);
  const newer = withEarlier({ graphics: 'corner', tagColor: '#102030', tagAccent: '#ffffff' });
  assert.equal(cleanSettings(newer).tagColor, '#102030');
  assert.equal(withEarlier(undefined), undefined);
});
