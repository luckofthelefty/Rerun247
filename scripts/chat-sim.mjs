// The chat bot against a stand-in Twitch: a WebSocket that speaks EventSub's messages and the
// few Helix calls the bot makes. The bot's own code runs unchanged (src/chat.js, src/twitch.js);
// only the engine is a stand-in that notes what it was asked to do.
//
//   node --experimental-websocket scripts/chat-sim.mjs     (Node 20; Node 22 needs no flag)
import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import { mkdtempSync, writeFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));
const until = async (what, fn, ms = 8000) => { const end = Date.now() + ms; while (Date.now() < end) { if (fn()) return; await sleep(50); } throw new Error(`waited for: ${what}`); };

// ---- the stand-in Twitch ----
const twitch = { subs: [], said: [], asked: [], live: false, socks: [], sessions: 0 };
function frame(text) {
  const body = Buffer.from(text);
  const head = body.length < 126 ? Buffer.from([0x81, body.length]) : Buffer.from([0x81, 126, body.length >> 8, body.length & 255]);
  return Buffer.concat([head, body]);
}
const server = createServer((req, res) => {
  let raw = '';
  req.on('data', (d) => { raw += d; });
  req.on('end', () => {
    const body = raw ? JSON.parse(raw) : {};
    const send = (code, json) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(json)); };
    const token = (req.headers.authorization || '').replace('Bearer ', '');
    if (!['good-token', 'bot-token'].includes(token)) return send(401, { message: 'Invalid OAuth token' });
    if (req.method === 'POST' && req.url === '/helix/eventsub/subscriptions') { twitch.subs.push({ ...body, token }); return send(202, { data: [{ id: `sub${twitch.subs.length}` }] }); }
    if (req.method === 'POST' && req.url === '/helix/chat/messages') { const id = `bot-${twitch.said.length + 1}`; twitch.said.push({ ...body, id, token }); return send(200, { data: [{ message_id: id, is_sent: true }] }); }
    if (req.method === 'GET' && req.url.startsWith('/helix/users?login=')) { twitch.asked.push(req.url); return send(200, { data: req.url.endsWith('=examplereruns') ? [{ id: '4242', login: 'examplereruns' }] : [] }); }
    if (req.method === 'GET' && req.url.startsWith('/helix/streams')) return send(200, { data: twitch.live ? [{ user_name: 'ExampleStreamer' }] : [] });
    return send(404, { message: 'no such call' });
  });
});
server.on('upgrade', (req, socket) => {
  const accept = createHash('sha1').update(`${req.headers['sec-websocket-key']}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64');
  socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
  const sock = { socket, id: `session${twitch.sessions += 1}`, path: req.url, open: true };
  socket.on('close', () => { sock.open = false; });
  socket.on('error', () => { sock.open = false; });
  // The only thing the bot ever sends is a close, which is answered with one, as Twitch does.
  socket.on('data', (d) => { if ((d[0] & 0x0f) === 8) { sock.open = false; socket.end(Buffer.from([0x88, 0])); } });
  sock.send = (type, payload, extra = {}) => { if (sock.open) socket.write(frame(JSON.stringify({ metadata: { message_type: type, ...extra }, payload }))); };
  twitch.socks.push(sock);
  sock.send('session_welcome', { session: { id: sock.id, keepalive_timeout_seconds: 10 } });
});
await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
const port = server.address().port;
process.env.TWITCH_HELIX_URL = `http://127.0.0.1:${port}/helix`;
process.env.TWITCH_EVENTSUB_URL = `ws://127.0.0.1:${port}/ws`;

let n = 0;
const current = () => twitch.socks.filter((s) => s.open).pop();
function chatLine(text, { mod = false, badge = '', name = 'viewer1', userId = '', id = `m${n += 1}`, via = current() } = {}) {
  const badges = [mod ? 'moderator' : '', badge].filter(Boolean).map((set_id) => ({ set_id }));
  via.send('notification', { event: { message_id: id, chatter_user_id: userId, chatter_user_name: name, badges, message: { text } } }, { subscription_type: 'channel.chat.message' });
  return id;
}

// ---- the bot, with the real Twitch module and a stand-in engine ----
const dir = mkdtempSync(join(tmpdir(), 'chat-sim-'));
const dirs = [dir];
let chat2 = null;
writeFileSync(join(dir, 'twitch.json'), JSON.stringify({ clientId: 'cid', access: 'good-token', refresh: 'r', userId: '4242', login: 'examplereruns', scopes: ['channel:manage:broadcast', 'user:read:chat', 'user:write:chat'] }));
const { createTwitch } = await import('../src/twitch.js');
const { createChat } = await import('../src/chat.js');
const { cleanSettings } = await import('../src/lib/settings.js');
const { emptyPlan, guide } = await import('../src/lib/planner.js');

const logs = [];
const log = (t) => logs.push(t);
const store = { data: { settings: cleanSettings({ chat: {
  mainChannel: 'examplestreamer',
  on: true,
  // Start over is opened up to VIPs, and two commands are the streamer's own.
  commands: { restart: { level: 'vip', cooldown: 300 } },
  custom: [
    { names: '!hug', cooldown: 30, text: '{user} hugs {touser}. On now: {title}, streamed {date}.' },
    { names: 'lurk', level: 'sub', cooldown: 0, text: 'Thanks for lurking, {user}.' },
  ],
} }), plan: emptyPlan(), videos: {}, sources: [] }, save() {} };
const did = [];
const playing = { title: 'A long night', date: '2026-08-07', position: 4985, duration: 9000, key: 'AAAAAAAAAAA' };
// What the engine tells the bot about the broadcast, changed by the restart scenario below.
const air = { state: 'live', up: true, upMs: 3600000, push: 1, forecastMs: null, down: '', title: 'A long night', sending: true };
const engine = {
  air: () => ({ ...air }),
  status: { paused: null },
  nowInfo: () => (air.state === 'restarting' ? null : playing),
  week: () => guide(store.data.plan, { videos: store.data.videos, sources: store.data.sources, nowMs: Date.now(), minSec: 0, graceMs: 7200000 }, Date.now(), Date.now() + 7 * 86400000),
  nextInfo: () => ({ title: 'Fallout New Vegas', startsAt: Date.now() + 42 * 60000 }),
  flash: (kind, sec) => { did.push(`flash ${kind} ${sec}`); return true; },
  skip: () => { did.push('skip'); return true; },
  pauseAir: (by) => { did.push(`pause by ${by}`); return true; },
  resumeAir: () => { did.push('play'); return true; },
  seekTo: (sec) => { did.push(`seek ${sec}`); return sec; },
  previous: () => { did.push('previous'); return 'The one before'; },
  playNext: (id) => did.push(`next ${id}`),
  setTagHidden: (h) => did.push(`tag hidden ${h}`),
  tagHidden: false,
};
const tw = createTwitch({ dir, getSettings: () => store.data.settings, log });
// The run says more in a few seconds than the bot lets itself say in thirty.
const chat = createChat({ store, engine, twitch: tw, log, livePollMs: 300, maxLines: 100 });

let failed = 0;
const check = (what, ok, more = '') => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}${more ? `  ${more}` : ''}`); if (!ok) failed += 1; };
const lastSaid = () => twitch.said[twitch.said.length - 1];
const quiet = async (what) => { const before = twitch.said.length; await sleep(400); check(what, twitch.said.length === before, twitch.said.length === before ? '' : `said: ${lastSaid().message}`); };

try {
  chat.start();
  await until('the bot to listen to chat', () => twitch.subs.length === 1 && chat.status().link === 'on');
  const sub = twitch.subs[0];
  check('it asks for the chat of its own channel, as itself', sub.type === 'channel.chat.message' && sub.condition.broadcaster_user_id === '4242' && sub.condition.user_id === '4242' && sub.transport.session_id === 'session1');

  let id = chatLine('!np');
  await until('an answer to !np', () => twitch.said.length === 1);
  check('!np is answered as a reply to the line, with the banner put up for 10 seconds', lastSaid().reply_parent_message_id === id && lastSaid().message.startsWith('Now playing: A long night') && did.includes('flash now 10'), lastSaid().message);
  check('the reply goes to its own channel as itself', lastSaid().broadcaster_id === '4242' && lastSaid().sender_id === '4242');

  chatLine('!nowplaying', { name: 'viewer2' });
  await quiet('a second viewer inside the 120 seconds gets no answer');
  chatLine('!np', { mod: true, name: 'amod' });
  await until('an answer for a moderator', () => twitch.said.length === 2);
  check('a moderator never waits', true);

  chatLine('!un');
  await until('an answer to !un', () => twitch.said.length === 3);
  check('!un says what is next and puts that banner up', /^Up next: Fallout New Vegas at .* in 42 min\.$/.test(lastSaid().message) && did.includes('flash next 10'), lastSaid().message);

  chatLine('!skip');
  await quiet('a viewer typing !skip gets nothing');
  check('and nothing was skipped', !did.includes('skip'));
  chatLine('!skip', { mod: true, name: 'amod' });
  await until('the skip', () => did.includes('skip'));
  check('a moderator typing !skip skips, and it is in the log with their name', logs.some((l) => l.includes('amod ran !skip')));

  chatLine('!pause', { mod: true, name: 'amod' });
  chatLine('!rewind 5m', { mod: true, name: 'amod' });
  chatLine('!seek 1:00:00', { mod: true, name: 'amod' });
  chatLine('!restart', { mod: true, name: 'amod' });
  chatLine('!previous', { mod: true, name: 'amod' });
  chatLine('!tag off', { mod: true, name: 'amod' });
  await until('the moderator commands', () => did.includes('tag hidden true'));
  check('pause, rewind, seek, restart, previous and tag reach the engine', ['pause by amod', 'seek 4685', 'seek 3600', 'seek 0', 'previous', 'tag hidden true'].every((x) => did.includes(x)), did.slice(-7).join(' | '));

  // Levels, and the streamer's own commands.
  did.length = 0;
  chatLine('!restart');
  chatLine('!restart', { badge: 'subscriber', name: 'asub' });
  await quiet('a command set to VIPs is not for a viewer or a subscriber');
  check('and nothing started over', !did.includes('seek 0'));
  chatLine('!restart', { badge: 'vip', name: 'avip' });
  await until('a VIP starting the video over', () => did.includes('seek 0'));
  check('a VIP can use it, and it is in the log with their name', logs.some((l) => l.includes('avip ran !restart')));
  did.length = 0;
  chatLine('!restart', { badge: 'vip', name: 'avip2' });
  await quiet('a VIP waits out its cooldown');
  check('and it did not start over again', !did.includes('seek 0'));

  let before = twitch.said.length;
  chatLine('!hug @Someone_Else and more', { name: 'viewer3' });
  await until('an answer to !hug', () => twitch.said.length > before);
  check('a command of her own answers with its values filled in', lastSaid().message === 'viewer3 hugs Someone_Else. On now: A long night, streamed Aug 7, 2026.', lastSaid().message);
  chatLine('!hug', { name: 'viewer4' });
  await quiet('and it has a cooldown of its own');
  chatLine('!lurk');
  await quiet('one set to subscribers is not for a viewer');
  before = twitch.said.length;
  chatLine('!lurk', { badge: 'founder', name: 'afounder' });
  await until('an answer to !lurk', () => twitch.said.length > before);
  check('a subscriber gets it', lastSaid().message === 'Thanks for lurking, afounder.', lastSaid().message);

  const said = twitch.said.length;
  id = chatLine('!vod', { id: 'dup1' });
  chatLine('!vod', { id: 'dup1' });
  await until('an answer to !vod', () => twitch.said.length > said);
  await sleep(300);
  check('a line Twitch sends twice is answered once, with the link at the right time', twitch.said.length === said + 1 && lastSaid().message === 'A long night: https://youtu.be/AAAAAAAAAAA?t=4985', lastSaid().message);

  // The bot's own lines come back from Twitch like anyone's. One that reads as a command must not run.
  did.length = 0;
  current().send('notification', { event: { message_id: lastSaid().id, chatter_user_name: 'examplereruns', badges: [{ set_id: 'broadcaster' }], message: { text: '!skip' } } }, { subscription_type: 'channel.chat.message' });
  await sleep(400);
  check('the bot never answers a line it wrote itself', !did.includes('skip'));

  chatLine('hello everyone');
  chatLine('what is !np');
  await quiet('ordinary chat gets no answer');

  // Twitch asks the bot to move to another connection.
  const old = current();
  old.send('session_reconnect', { session: { id: old.id, reconnect_url: `ws://127.0.0.1:${port}/moved` } });
  await until('the move', () => twitch.socks.length === 2 && !old.open);
  check('after a move it listens on the new connection without asking again', current().path === '/moved' && twitch.subs.length === 1);
  chatLine('!commands');
  await until('an answer after the move', () => lastSaid().message.startsWith('Commands:'));
  check('and answers there', lastSaid().message === 'Commands: !nowplaying !upnext !schedule !when !vod !live !commands !hug', lastSaid().message);

  // The connection drops.
  current().socket.destroy();
  await until('a new connection after the drop', () => twitch.subs.length === 2 && chat.status().link === 'on', 15000);
  check('after a drop it connects and asks for chat again', twitch.subs[1].transport.session_id === current().id);

  // The main channel.
  chatLine('!live', { mod: true });
  await until('an answer to !live', () => /twitch\.tv\/examplestreamer/.test(lastSaid().message));
  check('!live links the main channel while it is offline', lastSaid().message.startsWith('The live streams are at'), lastSaid().message);
  twitch.live = true;
  await until('the went-live line', () => /just went live/.test(lastSaid().message), 5000);
  check('it says so once when the main channel goes live', lastSaid().message === 'ExampleStreamer just went live: https://twitch.tv/examplestreamer' && twitch.said.filter((s) => /just went live/.test(s.message)).length === 1, lastSaid().message);

  // ---- around a restart of the broadcast (the bot looks every two seconds) ----
  {
    const from = twitch.said.length;
    const since = () => twitch.said.slice(from).map((s) => s.message);
    air.forecastMs = 4.4 * 60000;
    await until('the warning', () => since().length === 1);
    await sleep(2600);
    check('a restart that is five minutes off is warned of, once', since().length === 1 && since()[0] === 'Heads up: the stream restarts in about 4 minutes. It will be right back.' && !lastSaid().reply_parent_message_id, since().join(' | '));
    Object.assign(air, { state: 'restarting', up: false, upMs: 0, down: 'restart', forecastMs: null, sending: false });
    await until('the line as it restarts', () => since().length === 2);
    await sleep(2600);
    check('it says so as the stream goes down, once', since().length === 2 && since()[1] === 'The stream is restarting now. It will be right back.', since().join(' | '));
    Object.assign(air, { state: 'live', up: true, upMs: 5000, push: 2, down: '', sending: true });
    await sleep(2600);
    check('back for five seconds is not yet "back"', since().length === 2, since().join(' | '));
    air.upMs = 25000;
    await until('the line once it is back', () => since().length === 3);
    check('and says it is back with what is playing and its link', since()[2] === 'The stream is back. Now playing: A long night https://youtu.be/AAAAAAAAAAA', since()[2]);
    // Her own wording, and the switch.
    store.data.settings = cleanSettings({ chat: { restartSoonText: 'Restart in {minutes}, hang tight.', restartLeadMin: 10 } }, store.data.settings);
    air.forecastMs = 9 * 60000;
    await until('a warning in her own words', () => since().length === 4);
    check('the warning uses her wording and her lead time', since()[3] === 'Restart in 9 minutes, hang tight.', since()[3]);
    // The values her own commands take, in a restart line: the video's link after its title.
    store.data.settings = cleanSettings({ chat: { restartNowText: 'Restarting. {title} is here meanwhile: {vod} Next: {next}' } }, store.data.settings);
    Object.assign(air, { state: 'restarting', up: false, upMs: 0, down: 'restart', forecastMs: null, sending: false });
    await until('a restart line with values in it', () => since().length === 5);
    check('a restart line can name the video, its link and what follows', since()[4] === 'Restarting. A long night is here meanwhile: https://youtu.be/AAAAAAAAAAA Next: Fallout New Vegas', since()[4]);
    store.data.settings = cleanSettings({ chat: { restartNowText: '' } }, store.data.settings);
    Object.assign(air, { state: 'live', up: true, upMs: 5000, push: 3, down: '', sending: true });
    store.data.settings = cleanSettings({ chat: { restartNotes: false } }, store.data.settings);
    Object.assign(air, { push: 4, forecastMs: 60000 });
    await sleep(2600);
    check('switched off, nothing is said', since().length === 5 && (await chat.stopping()) === false, since().join(' | '));
    // The service being stopped for an update says the restart line before it goes.
    store.data.settings = cleanSettings({ chat: { restartNotes: true } }, store.data.settings);
    air.forecastMs = null;
    const told = await chat.stopping();
    check('a service that is stopped while the stream is out says so first', told === true && since().length === 6 && since()[5] === 'The stream is restarting now. It will be right back.', since().join(' | '));
    air.sending = false;
    check('and says nothing when no stream was going out', (await chat.stopping()) === false && since().length === 6);
    Object.assign(air, { sending: true, push: 1 });
  }

  // Switched off, it lets go of chat.
  store.data.settings = cleanSettings({ chat: { on: false } }, store.data.settings);
  await until('the bot to let go', () => chat.status().link === 'off' && !current(), 6000);
  check('switched off, the connection is closed', true);
  chat.stop();

  // ---- a bot account of its own, in a channel known only by its name ----
  const dir2 = mkdtempSync(join(tmpdir(), 'chat-sim-'));
  dirs.push(dir2);
  // The mistake this was built after: the bot's account signed in where the channel's goes.
  writeFileSync(join(dir2, 'twitch.json'), JSON.stringify({ clientId: 'cid', access: 'bot-token', refresh: 'r', userId: '777', login: 'examplebot', scopes: ['channel:manage:broadcast', 'user:read:chat', 'user:write:chat'] }));
  const store2 = { data: { ...store.data, settings: cleanSettings({ twitchChannel: 'https://www.twitch.tv/ExampleReruns', chat: { on: true } }) }, save() {} };
  const tw2 = createTwitch({ dir: dir2, getSettings: () => store2.data.settings, log });
  let t = tw2.status();
  check('a channel sign-in for another account than the one named cannot set the title', t.login === 'examplereruns' && t.owner.login === 'examplebot' && !t.owner.isChannel && !t.canTitle && !tw2.canTitle, JSON.stringify(t));
  let refused = '';
  await tw2.setChannel({ title: 'x', category: '' }).catch((e) => { refused = e.message; });
  check('and it does not try to', refused === 'the rerun channel is not signed in', refused);
  tw2.ownerToBot();
  t = tw2.status();
  check('moved over, it is the bot\'s sign-in and the channel\'s is empty', t.bot.connected && t.bot.login === 'examplebot' && !t.owner.connected && existsSync(join(dir2, 'twitch-bot.json')) && !existsSync(join(dir2, 'twitch.json')), JSON.stringify(t));
  check('Twitch can still be asked about the channel, by its name', tw2.connected && tw2.login === 'examplereruns' && t.chatLogin === 'examplebot');

  did.length = 0;
  const subsBefore = twitch.subs.length;
  chat2 = createChat({ store: store2, engine, twitch: tw2, log, livePollMs: 300, maxLines: 100 });
  chat2.start();
  await until('the bot account to listen to chat', () => twitch.subs.length === subsBefore + 1 && chat2.status().link === 'on');
  const sub2 = twitch.subs[subsBefore];
  check('it looks the channel up by name, once', twitch.asked.length === 1 && twitch.asked[0].endsWith('login=examplereruns'), twitch.asked.join(' '));
  check('it asks for the channel\'s chat as the bot account, with the bot\'s sign-in', sub2.condition.broadcaster_user_id === '4242' && sub2.condition.user_id === '777' && sub2.token === 'bot-token', JSON.stringify(sub2.condition));
  check('the page is told who answers where', chat2.status().login === 'examplebot' && chat2.status().channel === 'examplereruns');
  before = twitch.said.length;
  id = chatLine('!np');
  await until('an answer from the bot account', () => twitch.said.length > before);
  check('the answer is written in the channel by the bot account', lastSaid().broadcaster_id === '4242' && lastSaid().sender_id === '777' && lastSaid().token === 'bot-token' && lastSaid().reply_parent_message_id === id, JSON.stringify(lastSaid()));
  chatLine('!skip', { mod: true, name: 'examplebot', userId: '777' });
  await sleep(400);
  check('a line by the bot account itself runs nothing, moderator or not', !did.includes('skip'));
  chatLine('!skip', { badge: 'broadcaster', name: 'examplereruns', userId: '4242' });
  await until('the channel\'s own skip', () => did.includes('skip'));
  check('the channel itself can still run a moderator command', true);

  // A name Twitch does not know.
  store2.data.settings = cleanSettings({ twitchChannel: 'nosuchchannel' }, store2.data.settings);
  await until('the bot to let go of a channel that is not there', () => chat2.status().link === 'off' && /no channel called nosuchchannel/.test(chat2.status().note), 6000);
  check('a channel name Twitch does not know is said, and nothing is read', tw2.status().unknown === true, chat2.status().note);
} catch (e) {
  check(e.message, false, logs.slice(-5).join(' | '));
} finally {
  chat.stop();
  if (chat2) chat2.stop();
  server.closeAllConnections();
  server.close();
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
}
console.log(failed ? `CHAT SIM FAILED (${failed})` : 'CHAT SIM OK');
process.exit(failed ? 1 : 0);
