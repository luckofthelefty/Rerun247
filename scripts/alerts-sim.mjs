// The alerts run against stand-ins: a made-up engine, Twitch, chat bot and schedule sender,
// a clock that is moved by hand, and an address that only collects what it is sent.
// node scripts/alerts-sim.mjs
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createStore } from '../src/store.js';
import { createAlerts } from '../src/alerts.js';
import { cleanSettings } from '../src/lib/settings.js';

const MIN = 60000;
const dir = mkdtempSync(join(tmpdir(), 'alerts-sim-'));
let failed = 0;
const check = (what, ok, got) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}${ok ? '' : `  -> ${JSON.stringify(got)}`}`); if (!ok) failed += 1; };

const store = createStore(dir);
const set = (change) => { store.data.settings = cleanSettings(change, store.data.settings); };
let now = 1800000000000;
const clock = () => now;
const sent = [];
let refuse = false;
const send = async (url, body) => { if (refuse) throw new Error('the address answered 500'); sent.push({ url, ...body }); };
const logs = [];
const log = (m) => logs.push(m);

const status = { state: 'off', note: '', twitch: null, twitchAt: 0, notLiveSince: 0 };
let revived = 0;
const engine = { status, gapSec: () => 30, health: () => ({ toTwitch: status.state === 'live', pushAgeMs: status.state === 'live' ? 60 * MIN : 0 }), revive: () => { revived += 1; status.notLiveSince = 0; } };
const tw = { connected: true, needsLogin: false };
const twitch = { status: () => tw };
const chatState = { link: 'off', note: '' };
const chat = { status: () => chatState };
const pub = { on: false, error: '', lastOk: 0 };
const publisher = { status: () => pub };
const make = () => createAlerts({ store, engine, twitch, chat, publisher, log, send, clock, tickMs: 3600000 });
const texts = () => sent.map((m) => m.content);
const last = () => (sent[sent.length - 1] || {}).content || '';
const step = async (a, minutes = 0) => { now += minutes * MIN; await a.tick(); };

// ---- no address: nothing is sent, the problems are still listed ----
let a = make();
a.start();
set({ streaming: true });
status.state = 'needs-key';
await step(a);
await step(a, 2);
check('with no address nothing is sent', sent.length === 0, sent);
check('and the problem is still listed for the page', a.status().problems.map((p) => p.id).join() === 'key' && a.status().on === false, a.status());
check('a test says there is no address', (await a.test()).ok === false);
a.stop();
check('a stop on purpose is noted', JSON.parse(readFileSync(join(dir, 'alive.json'), 'utf8')).clean === true);

// ---- with an address ----
set({ alertsUrl: 'https://discord.com/api/webhooks/123456789012345678/abcDEF', alertsMention: '123456789012345678' });
check('the address is never among the settings the page gets', !JSON.stringify((await import('../src/lib/settings.js')).publicSettings(store.data.settings)).includes('abcDEF'));
now += 4 * MIN;
status.state = 'live';
status.twitch = { live: true };
status.twitchAt = now;
a = make();
a.start();
await step(a);
check('a start after a stop on purpose says so', /stopped on purpose .*away 4 min\. The stream is switched on/.test(last()), texts());
check('the start line does not mention anyone', !last().includes('<@'), last());
check('a test is sent', (await a.test()).ok && /Reruns: test/.test(last()), last());

// The connection drops: told after three minutes, with a mention.
const before = sent.length;
status.state = 'restarting';
status.note = 'The connection to Twitch dropped. Reconnecting.';
await step(a, 1);
await step(a, 1);
check('a dropped connection is not told in its first minutes', sent.length === before, texts().slice(before));
await step(a, 2);
check('after three minutes it is told, mentioning the person', sent.length === before + 1 && /^<@123456789012345678> \*\*Reruns: problem\*\*\nThe stream is not reaching Twitch\. The connection to Twitch dropped/.test(last()), last());
check('only that person may be mentioned', JSON.stringify(sent[sent.length - 1].allowed_mentions) === '{"parse":[],"users":["123456789012345678"]}', sent[sent.length - 1]);
await step(a, 30);
check('it is not told a second time', sent.length === before + 1);
// Sending fails for a while: the message waits and goes out later.
status.state = 'live';
status.note = '';
refuse = true;
await step(a, 1);
await step(a, 2);
check('a message that cannot be sent waits', a.status().waiting === 1 && /500/.test(a.status().error), a.status());
refuse = false;
await step(a, 1);
check('and is sent when the address works again', a.status().waiting === 0 && /Reruns: back to normal\*\*\nBack to normal after 3\d min: the stream is off the air\./.test(last()) && !last().includes('<@'), last());

// A problem that lasts is said again after six hours.
tw.needsLogin = true;
tw.connected = false;
await step(a, 1);
await step(a, 1);
check('the Twitch sign-in running out is told', /sign-in has run out/.test(last()), last());
const n = sent.length;
await step(a, 6 * 60);
check('and said again six hours on', sent.length === n + 1 && /still a problem\*\*\nStill going on after 6 h/.test(last()), last());
tw.needsLogin = false;
tw.connected = true;
await step(a, 1);
await step(a, 3);

// Twitch shows nothing while the service sends: told, then the broadcast is started over, once.
status.twitch = { live: false };
status.twitchAt = now;
status.notLiveSince = now;
const m = sent.length;
for (let i = 0; i < 5; i += 1) { status.twitchAt = now + MIN; await step(a, 1); }
check('Twitch not showing the channel is told', texts().slice(m).some((t) => /does not show the channel as live/.test(t)), texts().slice(m));
check('the broadcast is not started over yet', revived === 0);
for (let i = 0; i < 6; i += 1) { status.twitchAt = now + MIN; await step(a, 1); }
check('after ten minutes it is started over, and that is said', revived === 1 && texts().some((t) => /broadcast is being started over/.test(t)), revived);
status.notLiveSince = now - 20 * MIN;
await step(a, 5);
check('not a second time within half an hour', revived === 1, revived);
status.twitch = { live: true };
status.notLiveSince = 0;
await step(a, 3);
await step(a, 3);

// The main switch.
set({ streaming: false });
status.state = 'off';
await step(a, 1);
check('the stream being switched off is said', /The stream was switched off/.test(last()), last());
set({ streaming: true });
status.state = 'live';
await step(a, 1);
check('and being switched on', /The stream was switched on\./.test(last()), last());

// Alerts switched off: nothing goes out. Then the service dies without a word.
set({ alerts: 'off' });
const k = sent.length;
status.state = 'standby';
await step(a, 15);
check('switched off, nothing is sent', sent.length === k && a.status().problems.length === 1, texts().slice(k));
set({ alerts: 'on' });
status.state = 'live';
await step(a, 5);
now += 40 * MIN; // no stop(): a crash or a power cut
a = make();
a.start();
await step(a);
check('a start after a stop without warning says so', /stopping without warning .*away about 40 min/.test(last()), last());
check('nothing logged holds the address', !logs.join('\n').includes('abcDEF'));
a.stop();

rmSync(dir, { recursive: true, force: true });
console.log(failed ? `ALERTS SIM FAILED (${failed})` : 'ALERTS SIM OK');
process.exit(failed ? 1 : 0);
