// The chat bot: reads the channel's chat over Twitch's EventSub WebSocket, answers commands
// as the bot's own account (or as the channel itself when there is none), says when the main
// channel goes live, and posts a line now and then.
// Documented Twitch calls only. Rules and wording are in lib/chat-commands.js.
import {
  parseCommand, rankOfBadges, mayRun, parseTime, position, howLong, findVideo, findShow, fit,
  nowLine, nextLine, scheduleLine, whenLine, vodLine, liveLine, commandsLine, customLine, nameFrom, LEVELS,
} from './lib/chat-commands.js';
import { restartNote, noteMemory, noteText } from './lib/restart-notes.js';
import { dayText, clockText } from './lib/graphics.js';
import { playable } from './lib/planner.js';
import { videoTitle } from './lib/titles.js';
import { weekShowings } from './lib/public-schedule.js';

const WS_URL = process.env.TWITCH_EVENTSUB_URL || 'wss://eventsub.wss.twitch.tv/ws';
const MIN = 60000;

export function createChat({ store, engine, twitch, log, livePollMs = 2 * MIN, maxLines = 15 }) {
  const { data } = store;
  const chat = () => data.settings.chat;
  const state = { link: 'off', note: '', lines: 0, answered: 0, lastCommand: null };
  let ws = null;
  let moving = null;         // the connection Twitch asked the bot to move to, until it says hello
  let wantedFor = '';        // the channel and the account the open connection is for
  let retryAt = 0;
  let backoff = 2000;
  let lastFrame = 0;
  let keepalive = 30;
  const seen = [];           // ids of the last lines read: Twitch may send one twice
  const mine = new Set();    // ids of the lines the bot wrote, so it never answers itself
  const lastRun = new Map(); // command -> when it last answered a viewer
  const sent = [];           // when the last lines were written, to stay under Twitch's limit
  let sinceTimed = 0;        // lines by others since the last timed line
  let timedAt = Date.now();
  let live = { at: 0, known: false, live: false, name: '' };
  // The lines around a restart. A service that starts with the stream switched on is coming
  // back from an update or a reboot, so it says so once a video is going out again.
  let lastOn = null;         // the video last seen on air, for a line said while nothing is
  let notes = noteMemory(data.settings.streaming === true);

  const zone = () => (new Intl.DateTimeFormat('en-US', { timeZoneName: 'short' }).formatToParts(new Date()).find((p) => p.type === 'timeZoneName') || {}).value || '';

  // The week's showings by name, for !schedule and !when.
  function showings(nowMs = Date.now()) {
    return weekShowings({ videos: data.videos, sources: data.sources, rows: engine.week().filter((g) => g.entryId) }, nowMs);
  }

  async function mainLive(force = false) {
    const login = chat().mainChannel;
    if (!login || !twitch.connected) return { live: false, name: '' };
    if (force || Date.now() - live.at > 60000) {
      try {
        const now = await twitch.userLive(login);
        const wentLive = live.known && !live.live && now.live;
        live = { at: Date.now(), known: true, ...now };
        if (wentLive && chat().liveAnnounce && state.link === 'on') say(fit(`${now.name || login} just went live: https://twitch.tv/${login}`));
      } catch (e) {
        live.at = Date.now();
      }
    }
    return live;
  }

  // What a line of her own wording can name: what is on, what follows and where to find it.
  // The streamer's own commands and the lines around a restart take the same ones.
  // While the broadcast restarts nothing is on, so a restart line names the video that was
  // on and will carry on (`lastOn`, kept by the tick).
  function airValues(orLast = false) {
    const cur = engine.nowInfo() || (orLast ? lastOn : null);
    const next = engine.nextInfo();
    const main = chat().mainChannel;
    return {
      title: cur ? cur.title : '', date: cur ? dayText(cur.date) : '',
      next: next ? next.title : '', nexttime: next ? clockText(next.startsAt) : '',
      vod: cur && cur.key ? `https://youtu.be/${cur.key}` : '',
      link: data.settings.scheduleUrl, main: main ? `https://twitch.tv/${main}` : '', channel: twitch.login,
    };
  }

  // ---- what each command does. Answers the line to say, or '' for nothing. ----
  const RUN = {
    nowplaying: () => { const cur = engine.nowInfo(); if (cur) engine.flash('now', chat().bannerSec); return nowLine(cur); },
    upnext: () => { const next = engine.nextInfo(); if (next) engine.flash('next', chat().bannerSec); return nextLine(next, Date.now(), zone()); },
    schedule: () => scheduleLine(showings(), Date.now(), zone(), data.settings.scheduleUrl),
    when: (args) => {
      const names = data.sources.filter((s) => s.type !== 'singles' && !s.channel).map((s) => ({ id: s.id, name: s.name }));
      const show = findShow(args, names);
      const next = show ? showings().find((x) => x.source === show.id) : null;
      return whenLine(args, show, next, Date.now(), zone());
    },
    vod: () => vodLine(engine.nowInfo()),
    live: async () => liveLine(chat().mainChannel, await mainLive()),
    commands: (args, who) => commandsLine(chat(), who.rank),
    // One of the streamer's own: its words, with what is on and who asked filled in.
    custom: (args, who, cmd) => {
      return customLine(cmd.set.text, { user: who.name, touser: nameFrom(args) || who.name, ...airValues() });
    },
    skip: () => (engine.skip() ? 'Skipped.' : 'Nothing is playing to skip.'),
    pause: (args, who) => (engine.pauseAir(who.name) ? `Paused. It resumes in ${howLong(chat().pauseMaxMin * MIN)}, or with !${chat().commands.play.names[0]}.` : engine.status.paused ? 'It is already paused.' : 'Nothing is playing to pause.'),
    play: () => (engine.resumeAir() ? 'Carrying on.' : 'It is not paused.'),
    restart: () => (engine.seekTo(0) === null ? 'Nothing is playing to start over.' : 'Starting this video over.'),
    previous: () => { const title = engine.previous(); return title ? fit(`Going back to: ${title}`) : 'There is no earlier video to go back to.'; },
    rewind: (args) => jump(args, -1),
    ff: (args) => jump(args, 1),
    seek: (args) => {
      const sec = parseTime(args);
      if (sec === null) return 'Say where: !seek 1:23:00';
      const to = engine.seekTo(sec);
      return to === null ? 'Nothing is playing.' : `Going to ${position(to)}.`;
    },
    queue: (args) => {
      if (!args) return 'Name the video: !queue dead aim, or paste its YouTube link.';
      const now = Date.now();
      const items = Object.values(data.videos).filter((v) => playable(v, now, 0)).map((v) => ({ id: v.id, key: v.key || '', title: videoTitle(v) }));
      const hit = findVideo(args, items);
      if (hit.id) { engine.playNext(hit.id); return fit(`Up after this one: ${videoTitle(data.videos[hit.id])}`); }
      if (hit.many) return fit(`${hit.count} videos fit that, such as: ${hit.many.join(' / ')}. Say more of the title.`);
      return 'No video fits that.';
    },
    tag: (args) => {
      const word = args.toLowerCase();
      if (word === 'off' || word === 'hide') { engine.setTagHidden(true); return 'The banner is hidden.'; }
      if (word === 'on' || word === 'show') { engine.setTagHidden(false); return 'The banner is back.'; }
      return `The banner is ${engine.tagHidden ? 'hidden' : 'showing'}. !tag off hides it, !tag on brings it back.`;
    },
  };
  function jump(args, way) {
    const cur = engine.nowInfo();
    if (!cur) return 'Nothing is playing.';
    const sec = args ? parseTime(args) : 30;
    if (sec === null) return way < 0 ? 'Say how far: !rewind 30 or !rewind 5m' : 'Say how far: !ff 30 or !ff 5m';
    const to = engine.seekTo(cur.position + way * sec);
    return to === null ? 'Nothing is playing.' : `Going to ${position(to)}.`;
  }

  // One line of chat, from Twitch or from the page's "try a command" box.
  //   who: { name, rank } where rank is the person's place in LEVELS.
  // Answers { said } with the reply ('' when it stays quiet) and why.
  const NEEDS = { sub: 'subscribers', vip: 'VIPs', mod: 'moderators', broadcaster: 'the channel itself' };
  async function handle(text, who, nowMs = Date.now()) {
    const cmd = parseCommand(text, chat());
    if (!cmd) return { said: '', why: 'not a command' };
    const may = mayRun({ set: cmd.set, rank: who.rank, nowMs, lastAt: lastRun.get(cmd.key) || 0 });
    // A command that is off, not theirs or asked too soon gets no answer: one would only add noise.
    if (may !== 'ok') return { said: '', why: may === 'level' ? `only for ${NEEDS[cmd.set.level] || 'others'}` : may === 'cooldown' ? 'still on its cooldown' : 'switched off' };
    if (who.rank < LEVELS.indexOf('mod')) lastRun.set(cmd.key, nowMs);
    let said = '';
    try {
      said = (await RUN[cmd.id](cmd.args, who, cmd)) || '';
    } catch (e) {
      log(`chat: !${cmd.name} failed: ${e.message}`);
      return { said: '', why: 'it failed; see the log' };
    }
    state.lastCommand = { at: nowMs, name: cmd.name, by: who.name };
    if (['skip', 'pause', 'play', 'restart', 'previous', 'rewind', 'ff', 'seek', 'queue', 'tag'].includes(cmd.id)) log(`chat: ${who.name} ran !${cmd.name}${cmd.args ? ` ${cmd.args}` : ''}`);
    return { said, why: '' };
  }

  // Writes a line, at most 15 in any 30 seconds (Twitch allows a moderator and the channel itself far more).
  async function say(text, replyTo = '') {
    const now = Date.now();
    while (sent.length && now - sent[0] > 30000) sent.shift();
    if (!text || sent.length >= maxLines) return;
    sent.push(now);
    try {
      const r = await twitch.sendChat(text, replyTo);
      if (r.id) { mine.add(r.id); if (mine.size > 300) mine.delete(mine.values().next().value); }
      state.answered += 1;
    } catch (e) {
      log(`chat: could not write to chat: ${e.message}`);
    }
  }

  async function onMessage(ev) {
    const id = ev.message_id || '';
    if (id && (seen.includes(id) || mine.has(id))) return;
    // The bot's own account never runs a command: its lines come back from Twitch like anyone's.
    const as = twitch.chatAs;
    if (as && as.isBot && ev.chatter_user_id && ev.chatter_user_id === as.userId) return;
    seen.push(id);
    if (seen.length > 300) seen.shift();
    state.lines += 1;
    sinceTimed += 1;
    const who = { name: ev.chatter_user_name || ev.chatter_user_login || '', rank: rankOfBadges(ev.badges) };
    const r = await handle((ev.message && ev.message.text) || '', who);
    if (r.said) await say(r.said, id);
  }

  // ---- the connection ----
  function close() {
    const old = [ws, moving];
    ws = null;
    moving = null;
    for (const s of old) if (s) { try { s.close(); } catch { /* gone */ } }
  }

  async function subscribe(sessionId) {
    const as = twitch.chatAs;
    if (!as) throw new Error('no Twitch sign-in can read chat');
    await twitch.chatApi('POST', '/eventsub/subscriptions', {
      type: 'channel.chat.message', version: '1',
      condition: { broadcaster_user_id: twitch.userId, user_id: as.userId },
      transport: { method: 'websocket', session_id: sessionId },
    });
  }

  function open(url, carriesOver = false) {
    if (typeof WebSocket === 'undefined') { state.link = 'error'; state.note = 'This Node has no WebSocket: the chat bot needs Node 22 or newer.'; retryAt = Date.now() + 3600000; return; }
    const sock = new WebSocket(url);
    // A move: the connection in use stays the one in use until the new one says hello.
    if (carriesOver) { if (moving) { try { moving.close(); } catch { /* gone */ } } moving = sock; } else { close(); state.link = 'connecting'; state.note = ''; ws = sock; }
    lastFrame = Date.now();
    sock.onmessage = async (m) => {
      if (ws !== sock && moving !== sock) return;
      lastFrame = Date.now();
      let f;
      try { f = JSON.parse(m.data); } catch { return; }
      const type = f.metadata && f.metadata.message_type;
      if (type === 'session_welcome') {
        keepalive = (f.payload.session && f.payload.session.keepalive_timeout_seconds) || 30;
        if (moving === sock) { // Twitch moved the session; what it listens to came along
          const old = ws;
          ws = sock;
          moving = null;
          if (old) { try { old.close(); } catch { /* gone */ } }
          return;
        }
        try {
          await subscribe(f.payload.session.id);
          if (ws !== sock) return;
          state.link = 'on';
          state.note = '';
          backoff = 2000;
          log(`chat: reading the chat of ${twitch.login} as ${(twitch.chatAs || {}).login || twitch.login}`);
        } catch (e) {
          if (ws !== sock) return;
          state.link = 'error';
          state.note = `Twitch would not let the bot read chat: ${e.message}`;
          log(`chat: ${state.note}`);
          close();
          retryAt = Date.now() + 5 * MIN;
        }
      } else if (type === 'notification') {
        if (f.metadata.subscription_type === 'channel.chat.message') onMessage(f.payload.event || {}).catch((e) => log(`chat: ${e.message}`));
      } else if (type === 'session_reconnect') {
        open(f.payload.session.reconnect_url, true);
      } else if (type === 'revocation') {
        state.link = 'error';
        state.note = 'Twitch withdrew the bot\'s permission to read chat. Connect its Twitch account again in Settings.';
        log(`chat: ${state.note}`);
        close();
        retryAt = Date.now() + 5 * MIN;
      }
    };
    sock.onclose = () => {
      if (moving === sock) moving = null;
      if (ws !== sock) return;
      ws = null;
      if (state.link === 'on' || state.link === 'connecting') { state.link = 'connecting'; state.note = 'The connection to Twitch chat dropped. Trying again.'; }
      retryAt = Math.max(retryAt, Date.now() + backoff);
      backoff = Math.min(60000, backoff * 2);
    };
    sock.onerror = () => { /* onclose follows */ };
  }

  // Looked at every two seconds: is the bot wanted, is it connected, is the connection alive.
  function tick() {
    const as = chat().on ? twitch.chatAs : null;
    if (!as) {
      if (ws) close();
      wantedFor = '';
      retryAt = 0;
      state.link = 'off';
      const t = twitch.status();
      state.note = !chat().on ? ''
        : !t.login ? 'Connect Twitch in Settings first.'
          : t.unknown ? `Twitch has no channel called ${t.login}. Check the rerun channel's name in Settings.`
            : !t.canChat ? 'No Twitch sign-in can read and write chat. Connect the chat bot\'s account in Settings, or connect the rerun channel again.'
              : 'Asking Twitch about the channel.';
      return;
    }
    const key = `${twitch.userId} ${as.userId}`;
    if (wantedFor && wantedFor !== key) close(); // another channel, or another account signed in
    wantedFor = key;
    if (ws && Date.now() - lastFrame > (keepalive + 15) * 1000) { log('chat: nothing from Twitch for a while; connecting again'); close(); retryAt = 0; }
    if (!ws && Date.now() >= retryAt) open(WS_URL);
    const c = chat();
    // Around a restart: a warning before one that can be seen coming, a line as it goes
    // down and a line once it is back. Looked at even while the lines are switched off, so
    // switching them on mid-restart does not say a stale one.
    try {
      const on = engine.nowInfo();
      if (on) lastOn = on;
      const step = restartNote(notes, engine.air(), { leadMs: c.restartLeadMin * MIN });
      notes = step.mem;
      if (step.say && c.restartNotes && state.link === 'on') say(fit(noteText(step.say, c, airValues(true))));
    } catch (e) {
      log(`chat: restart lines: ${e.message}`);
    }
    // A line now and then, only while people are talking.
    if (state.link === 'on' && c.timedMin > 0 && c.timedText && Date.now() - timedAt >= c.timedMin * MIN && sinceTimed >= 5) {
      timedAt = Date.now();
      sinceTimed = 0;
      say(c.timedText);
    }
  }

  const timers = [];
  return {
    start() {
      timers.push(setInterval(() => { try { tick(); } catch (e) { log(`chat: ${e.message}`); } }, 2000));
      timers.push(setInterval(() => { if (state.link === 'on') mainLive(true).catch(() => {}); }, livePollMs));
    },
    stop() { timers.forEach(clearInterval); close(); },
    // The service is being stopped while the stream is going out (an update, a reboot of
    // the machine): the same line as for a restart of the broadcast. Waits for it to be sent.
    async stopping() {
      const c = chat();
      if (!c.on || !c.restartNotes || state.link !== 'on' || !engine.air().sending) return false;
      await say(fit(noteText({ kind: 'now' }, c, airValues(true))));
      return true;
    },
    handle,
    status: () => ({ link: state.link, note: state.note, lines: state.lines, answered: state.answered, lastCommand: state.lastCommand, login: (twitch.chatAs || {}).login || '', channel: twitch.login, mainLive: live.known ? live.live : null }),
  };
}
