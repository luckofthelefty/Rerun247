// What is wrong with the service right now, and when to say so. Pure.
//
// A problem is told once it has lasted its hold time, told again every few hours while it
// lasts, and told a last time when it is over. One that comes and goes (a connection that
// drops every minute) counts as one problem: it is over only after staying away a while.

const MIN = 60000;
const HOUR = 3600000;

export const CLEAR_MS = 2 * MIN;   // a problem has to stay away this long to be over
export const NOT_LIVE_MS = 10 * MIN; // Twitch showing nothing this long restarts the broadcast
export const LOW_DISK_GB = 5;
export const HOT_C = 90;           // the processor at or over this is running hot
export const SLOW_SPEED = 0.95;    // video made slower than this falls behind what is played

// "3 min", "2 h 10 min", "1 day 4 h"
export function howLong(ms) {
  const m = Math.max(1, Math.round(ms / MIN));
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h} h${m % 60 ? ` ${m % 60} min` : ''}`;
  return `${Math.floor(h / 24)} day${h >= 48 ? 's' : ''}${h % 24 ? ` ${h % 24} h` : ''}`;
}

// The problems in a snapshot of the service: [{ id, title, text, holdMs }].
//   snap: { nowMs, wanted, state, note, gapSec, toTwitch, pushAgeMs,
//           twitchConnected, twitchNeedsLogin, twitchSaysLive, twitchAnswerAgeMs,
//           chatOn, chatConnected, chatNote,
//           publishOn, publishError, publishLastOk, startedAt, diskFreeGB,
//           cpuC (the processor's temperature), speed (seconds of video made a second,
//           steady over two minutes; null when not known) }
// title names the problem in a few words (it is what "back to normal" is said about); text
// is the sentence that is sent.
export function problemsOf(snap) {
  const s = snap || {};
  const out = [];
  const add = (id, title, text, holdMs) => out.push({ id, title, text, holdMs });
  const note = s.note ? ` ${s.note}` : '';
  if (s.wanted && s.state === 'needs-key') {
    add('key', 'No stream key', 'The stream is switched on but there is no stream key.', MIN);
  }
  if (s.wanted && s.state === 'restarting') {
    // A restart on purpose (the 48 hour one, a settings change) is over in its gap.
    add('down', 'The stream is off the air', `The stream is not reaching Twitch.${note}`, Math.max(3 * MIN, ((s.gapSec || 0) + 120) * 1000));
  }
  if (s.wanted && s.state === 'standby') {
    add('standby', 'Only the standby picture is on', `Only the standby picture is on: no video is ready to play.${note}`, 10 * MIN);
  }
  // The service is sending, and Twitch has answered lately that the channel is not live.
  if (s.wanted && s.state === 'live' && s.toTwitch && s.twitchConnected && s.twitchSaysLive === false
    && (s.pushAgeMs || 0) > 6 * MIN && (s.twitchAnswerAgeMs ?? Infinity) < 5 * MIN) {
    add('not-live', 'Twitch does not show the channel live', 'The service is sending the stream, but Twitch does not show the channel as live.', 4 * MIN);
  }
  if (s.twitchNeedsLogin) {
    add('login', 'The Twitch sign-in ran out', 'The Twitch sign-in has run out or was withdrawn. The stream title, the category and the chat bot stop working until Twitch is connected again in Settings.', MIN);
  }
  if (s.chatOn && s.twitchConnected && !s.chatConnected) {
    add('chat', 'The chat bot is not connected', `The chat bot is switched on but is not connected to chat.${s.chatNote ? ` ${s.chatNote}` : ''}`, 5 * MIN);
  }
  if (s.publishOn && s.publishError && s.nowMs - Math.max(s.publishLastOk || 0, s.startedAt || 0) > 30 * MIN) {
    add('publish', 'The schedule page is not being updated', `The schedule page has not taken the week for ${howLong(s.nowMs - Math.max(s.publishLastOk || 0, s.startedAt || 0))}: ${s.publishError}. It will show the channel as off air.`, 0);
  }
  if (Number.isFinite(s.diskFreeGB) && s.diskFreeGB < LOW_DISK_GB) {
    add('disk', 'The disk is almost full', `Only ${s.diskFreeGB.toFixed(1)} GB is free where the videos are kept. Downloads will start to fail.`, 10 * MIN);
  }
  if (Number.isFinite(s.cpuC) && s.cpuC >= HOT_C) {
    add('hot', 'The machine is running hot', `The processor of the machine this runs on is at ${Math.round(s.cpuC)} °C. Over about 100 °C it slows itself down, and the stream would stutter. Check that its fan runs and its vents are clear.`, 10 * MIN);
  }
  if (s.wanted && s.state === 'live' && Number.isFinite(s.speed) && s.speed < SLOW_SPEED) {
    add('slow', 'The stream is falling behind', `The video is being made at ${Math.round(s.speed * 100)}% of the speed it plays at. The machine is too busy, or the connection to Twitch is too slow for the bitrate.`, 3 * MIN);
  }
  return out;
}

// One look at the problems. mem is what the last look left: { id: { since, toldAt, lastAt, goneAt, title } }.
// Gives the new mem and what to send: [{ kind: 'problem' | 'still' | 'over', id, title, text }].
export function stepAlerts(mem, problems, nowMs, { remindMs = 6 * HOUR, clearMs = CLEAR_MS } = {}) {
  const next = {};
  const send = [];
  const here = new Map((problems || []).map((p) => [p.id, p]));
  for (const [id, p] of here) {
    const m = { since: nowMs, toldAt: 0, lastAt: 0, ...((mem || {})[id] || {}), goneAt: 0, title: p.title };
    if (!m.toldAt && nowMs - m.since >= (p.holdMs || 0)) {
      m.toldAt = nowMs;
      m.lastAt = nowMs;
      send.push({ kind: 'problem', id, title: p.title, text: p.text });
    } else if (m.toldAt && remindMs > 0 && nowMs - m.lastAt >= remindMs) {
      m.lastAt = nowMs;
      send.push({ kind: 'still', id, title: p.title, text: `Still going on after ${howLong(nowMs - m.since)}. ${p.text}` });
    }
    next[id] = m;
  }
  for (const [id, m] of Object.entries(mem || {})) {
    if (here.has(id)) continue;
    const goneAt = m.goneAt || nowMs;
    if (nowMs - goneAt < clearMs) { next[id] = { ...m, goneAt }; continue; }
    if (m.toldAt) send.push({ kind: 'over', id, title: m.title, text: `Back to normal after ${howLong(goneAt - m.since)}: ${String(m.title || '').replace(/^./, (c) => c.toLowerCase())}.` });
  }
  return { mem: next, send };
}

// Should the broadcast be started over because Twitch shows nothing. Only when Twitch has
// said so for a good while, the service has been sending all that time, and the last
// restart for it was not just now.
export function shouldRevive({ nowMs, notLiveSince = 0, pushAgeMs = 0, lastReviveAt = 0 }) {
  if (!notLiveSince) return false;
  return nowMs - notLiveSince >= NOT_LIVE_MS && pushAgeMs >= NOT_LIVE_MS + 5 * MIN && nowMs - lastReviveAt >= 30 * MIN;
}

// The line said when the service starts: what happened before, and for how long it was away.
//   last: { seenAt, clean } from the run before, or null on a first start
export function startLine(last, nowMs, wanted) {
  const stream = wanted ? 'The stream is switched on and is starting.' : 'The stream is switched off.';
  if (!last || !last.seenAt) return `The rerun service started. ${stream}`;
  const away = howLong(nowMs - last.seenAt);
  return last.clean
    ? `The rerun service started again after being stopped on purpose (an update or a restart). It was away ${away}. ${stream}`
    : `The rerun service started again after stopping without warning (a crash, a power cut or the machine restarting). It was away about ${away}. ${stream}`;
}

// A notification address: https only. '' for anything else.
export function cleanHook(value) {
  const v = String(value ?? '').trim();
  return /^https:\/\/[^\s"'<>\\]{8,400}$/.test(v) ? v : '';
}

// A Discord user id to mention, or ''.
export function cleanMention(value) {
  const v = String(value ?? '').trim().replace(/^<@!?(\d+)>$/, '$1');
  return /^\d{15,22}$/.test(v) ? v : '';
}

const HEAD = { problem: 'Reruns: problem', still: 'Reruns: still a problem', over: 'Reruns: back to normal', note: 'Reruns', test: 'Reruns: test' };

// The request that carries one message to the address. Discord's webhooks take `content`
// and a list of who may be mentioned; anything else is sent `text` as well, which is what
// Slack and its look-alikes read.
export function hookBody(url, kind, text, mention = '') {
  const line = `**${HEAD[kind] || HEAD.note}**\n${String(text).slice(0, 1500)}`;
  const discord = /^https:\/\/([a-z0-9-]+\.)?(discord\.com|discordapp\.com)\//i.test(url);
  // Only a problem pings: a reminder or "back to normal" arrives quietly.
  const who = discord && mention && (kind === 'problem' || kind === 'test') ? mention : '';
  if (discord) return { content: who ? `<@${who}> ${line}` : line, allowed_mentions: { parse: [], users: who ? [who] : [] } };
  return { text: line.replace(/\*\*/g, ''), content: line };
}
