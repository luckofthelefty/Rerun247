import test from 'node:test';
import assert from 'node:assert/strict';
import { problemsOf, stepAlerts, shouldRevive, startLine, cleanHook, cleanMention, hookBody, howLong, CLEAR_MS } from './alerts.js';

const MIN = 60000;
const HOUR = 3600000;
const now = 1800000000000;
const ok = { nowMs: now, wanted: true, state: 'live', note: '', gapSec: 30, toTwitch: true, pushAgeMs: HOUR, twitchConnected: true, twitchNeedsLogin: false, twitchSaysLive: true, twitchAnswerAgeMs: MIN, chatOn: true, chatConnected: true, publishOn: true, publishError: '', publishLastOk: now - MIN, startedAt: now - 5 * HOUR, diskFreeGB: 200 };
const ids = (snap) => problemsOf(snap).map((p) => p.id);

test('lengths of time read plainly', () => {
  assert.equal(howLong(20000), '1 min');
  assert.equal(howLong(12 * MIN), '12 min');
  assert.equal(howLong(2 * HOUR + 10 * MIN), '2 h 10 min');
  assert.equal(howLong(3 * HOUR), '3 h');
  assert.equal(howLong(28 * HOUR), '1 day 4 h');
  assert.equal(howLong(48 * HOUR), '2 days');
});

test('a service with everything working has no problems, and neither has one switched off', () => {
  assert.deepEqual(ids(ok), []);
  assert.deepEqual(ids({ ...ok, wanted: false, state: 'off', chatOn: false, twitchConnected: false, twitchSaysLive: null }), []);
  assert.deepEqual(ids({}), []);
});

test('each thing that can be wrong is named', () => {
  assert.deepEqual(ids({ ...ok, state: 'needs-key' }), ['key']);
  const down = problemsOf({ ...ok, state: 'restarting', note: 'The connection to Twitch dropped. Reconnecting.' })[0];
  assert.equal(down.id, 'down');
  assert.match(down.text, /not reaching Twitch\. The connection to Twitch dropped/);
  assert.deepEqual(ids({ ...ok, state: 'standby', note: 'Getting "A video" (40%)' }), ['standby']);
  assert.deepEqual(ids({ ...ok, twitchSaysLive: false }), ['not-live']);
  assert.deepEqual(ids({ ...ok, twitchNeedsLogin: true, twitchConnected: false }), ['login']);
  assert.deepEqual(ids({ ...ok, chatConnected: false }), ['chat']);
  assert.deepEqual(ids({ ...ok, publishError: 'the page answered 500', publishLastOk: now - 31 * MIN }), ['publish']);
  assert.deepEqual(ids({ ...ok, diskFreeGB: 3.21 }), ['disk']);
  assert.match(problemsOf({ ...ok, diskFreeGB: 3.21 })[0].text, /Only 3\.2 GB/);
});

test('a restart on purpose is given its gap before it counts as off the air', () => {
  assert.equal(problemsOf({ ...ok, state: 'restarting', gapSec: 30 })[0].holdMs, 3 * MIN);
  assert.equal(problemsOf({ ...ok, state: 'restarting', gapSec: 300 })[0].holdMs, 7 * MIN);
});

test('Twitch not showing the channel is a problem only when it can be trusted', () => {
  const off = { ...ok, twitchSaysLive: false };
  assert.deepEqual(ids({ ...off, pushAgeMs: 3 * MIN }), []);            // just started: Twitch lags
  assert.deepEqual(ids({ ...off, twitchAnswerAgeMs: 20 * MIN }), []);  // an old answer
  assert.deepEqual(ids({ ...off, twitchAnswerAgeMs: undefined }), []);
  assert.deepEqual(ids({ ...off, toTwitch: false }), []);              // the preview, not Twitch
  assert.deepEqual(ids({ ...off, twitchConnected: false }), []);
  assert.deepEqual(ids({ ...off, twitchSaysLive: null }), []);
});

test('the schedule page failing is told only after half an hour, counted from the start too', () => {
  assert.deepEqual(ids({ ...ok, publishError: 'x', publishLastOk: now - 10 * MIN }), []);
  assert.deepEqual(ids({ ...ok, publishError: 'x', publishLastOk: 0, startedAt: now - 10 * MIN }), []);
  assert.deepEqual(ids({ ...ok, publishError: 'x', publishLastOk: 0, startedAt: now - 40 * MIN }), ['publish']);
  assert.deepEqual(ids({ ...ok, publishOn: false, publishError: 'x', publishLastOk: 0 }), []);
});

const p = (id, holdMs = 3 * MIN) => ({ id, title: 'The stream is off the air', text: 'The stream is not reaching Twitch.', holdMs });

test('a problem is told after its hold, reminded, and told when it is over', () => {
  let r = stepAlerts({}, [p('down')], now);
  assert.deepEqual(r.send, []);
  r = stepAlerts(r.mem, [p('down')], now + 2 * MIN);
  assert.deepEqual(r.send, []);
  r = stepAlerts(r.mem, [p('down')], now + 3 * MIN);
  assert.deepEqual(r.send.map((x) => [x.kind, x.id]), [['problem', 'down']]);
  r = stepAlerts(r.mem, [p('down')], now + 4 * MIN);
  assert.deepEqual(r.send, []);
  // Six hours after it was told, once more.
  r = stepAlerts(r.mem, [p('down')], now + 3 * MIN + 6 * HOUR);
  assert.equal(r.send[0].kind, 'still');
  assert.match(r.send[0].text, /^Still going on after 6 h 3 min\. The stream is not/);
  r = stepAlerts(r.mem, [p('down')], now + 7 * HOUR);
  assert.deepEqual(r.send, []);
  // Gone: nothing is said until it has stayed away.
  r = stepAlerts(r.mem, [], now + 8 * HOUR);
  assert.deepEqual(r.send, []);
  r = stepAlerts(r.mem, [], now + 8 * HOUR + CLEAR_MS);
  assert.deepEqual(r.send.map((x) => [x.kind, x.text]), [['over', 'Back to normal after 8 h: the stream is off the air.']]);
  assert.deepEqual(r.mem, {});
});

test('one that is over before its hold is never mentioned', () => {
  let r = stepAlerts({}, [p('down')], now);
  r = stepAlerts(r.mem, [], now + MIN);
  r = stepAlerts(r.mem, [], now + MIN + CLEAR_MS);
  assert.deepEqual(r.send, []);
  assert.deepEqual(r.mem, {});
});

test('one that comes and goes is one problem', () => {
  // Down a minute, up a minute, over and over: the time it started is kept, so it is told.
  let r = stepAlerts({}, [p('down')], now);
  r = stepAlerts(r.mem, [], now + MIN);
  r = stepAlerts(r.mem, [p('down')], now + 2 * MIN);
  assert.deepEqual(r.send, []);
  r = stepAlerts(r.mem, [], now + 3 * MIN);
  r = stepAlerts(r.mem, [p('down')], now + 4 * MIN);
  assert.deepEqual(r.send.map((x) => x.kind), ['problem']);
  // And it is told once, however often it comes back.
  r = stepAlerts(r.mem, [], now + 5 * MIN);
  r = stepAlerts(r.mem, [p('down')], now + 6 * MIN);
  assert.deepEqual(r.send, []);
});

test('reminders can be switched off, and two problems are told apart', () => {
  let r = stepAlerts({}, [p('down', 0), { ...p('chat', 5 * MIN), title: 'The chat bot is not connected' }], now, { remindMs: 0 });
  assert.deepEqual(r.send.map((x) => x.id), ['down']);
  r = stepAlerts(r.mem, [p('down', 0), p('chat', 5 * MIN)], now + 5 * MIN, { remindMs: 0 });
  assert.deepEqual(r.send.map((x) => x.id), ['chat']);
  r = stepAlerts(r.mem, [p('down', 0), p('chat', 5 * MIN)], now + 30 * HOUR, { remindMs: 0 });
  assert.deepEqual(r.send, []);
});

test('the broadcast is started over only after Twitch has shown nothing for ten minutes', () => {
  const base = { nowMs: now, notLiveSince: now - 11 * MIN, pushAgeMs: HOUR, lastReviveAt: 0 };
  assert.equal(shouldRevive(base), true);
  assert.equal(shouldRevive({ ...base, notLiveSince: 0 }), false);
  assert.equal(shouldRevive({ ...base, notLiveSince: now - 9 * MIN }), false);
  assert.equal(shouldRevive({ ...base, pushAgeMs: 12 * MIN }), false);        // it only just started sending
  assert.equal(shouldRevive({ ...base, lastReviveAt: now - 20 * MIN }), false); // it was tried a moment ago
  assert.equal(shouldRevive({ ...base, lastReviveAt: now - 31 * MIN }), true);
});

test('the start line says what happened before', () => {
  assert.equal(startLine(null, now, false), 'The rerun service started. The stream is switched off.');
  assert.match(startLine({ seenAt: now - 3 * MIN, clean: true }, now, true), /stopped on purpose .* It was away 3 min\. The stream is switched on and is starting\./);
  assert.match(startLine({ seenAt: now - 2 * HOUR, clean: false }, now, true), /without warning .* away about 2 h\./);
});

test('a notification address has to be https, and a mention a Discord id', () => {
  assert.equal(cleanHook(' https://discord.com/api/webhooks/123456789012345678/abc-DEF_1 '), 'https://discord.com/api/webhooks/123456789012345678/abc-DEF_1');
  assert.equal(cleanHook('http://discord.com/api/webhooks/1/abc'), '');
  assert.equal(cleanHook('https://x.y/a b'), '');
  assert.equal(cleanHook("https://x.y/a'b"), '');
  assert.equal(cleanHook(''), '');
  assert.equal(cleanMention('<@123456789012345678>'), '123456789012345678');
  assert.equal(cleanMention('123456789012345678'), '123456789012345678');
  assert.equal(cleanMention('@everyone'), '');
  assert.equal(cleanMention('12'), '');
});

test('a message for Discord mentions only for a problem, and nobody else ever', () => {
  const url = 'https://discord.com/api/webhooks/1/abc';
  const b = hookBody(url, 'problem', 'The stream is not reaching Twitch. @everyone', '123456789012345678');
  assert.equal(b.content, '<@123456789012345678> **Reruns: problem**\nThe stream is not reaching Twitch. @everyone');
  assert.deepEqual(b.allowed_mentions, { parse: [], users: ['123456789012345678'] });
  assert.deepEqual(hookBody(url, 'over', 'Back to normal.', '123456789012345678'), { content: '**Reruns: back to normal**\nBack to normal.', allowed_mentions: { parse: [], users: [] } });
  assert.deepEqual(hookBody(url, 'problem', 'x'), { content: '**Reruns: problem**\nx', allowed_mentions: { parse: [], users: [] } });
  // Anywhere else gets plain text as well.
  assert.deepEqual(hookBody('https://hooks.example.com/abc12345', 'note', 'Started.'), { text: 'Reruns\nStarted.', content: '**Reruns**\nStarted.' });
});

test('a hot processor and a stream that falls behind are problems', () => {
  assert.deepEqual(ids({ ...ok, cpuC: 65, speed: 1 }), []);
  assert.deepEqual(ids({ ...ok, cpuC: null, speed: null }), []);
  assert.deepEqual(ids({ ...ok, cpuC: 93.4 }), ['hot']);
  assert.match(problemsOf({ ...ok, cpuC: 93.4 })[0].text, /93 °C/);
  assert.deepEqual(ids({ ...ok, speed: 0.8 }), ['slow']);
  assert.match(problemsOf({ ...ok, speed: 0.8 })[0].text, /80% of the speed/);
  // Only while it is on the air: a standby picture or a restart has its own alert.
  assert.deepEqual(ids({ ...ok, wanted: false, state: 'off', speed: 0.5 }), []);
});
