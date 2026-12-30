// The chat bot's rules: its commands, who may use them and how often, and what it answers. Pure.
import { dayText, clockText } from './graphics.js';

// Who may use a command, lowest first. Each level takes in the ones after it: a moderator
// can use a subscriber's command.
export const LEVELS = ['everyone', 'sub', 'vip', 'mod', 'broadcaster'];
export const rankOf = (level) => Math.max(0, LEVELS.indexOf(level));
const MOD_RANK = 3;

// mod: starts out for the channel's moderators and the channel itself (the level can be
// changed). cooldown: seconds before the command answers again (moderators never wait).
export const COMMANDS = [
  { id: 'nowplaying', names: ['nowplaying', 'np'], mod: false, cooldown: 120, what: 'Shows the Now playing banner and says what is on' },
  { id: 'upnext', names: ['upnext', 'un'], mod: false, cooldown: 120, what: 'Shows the Up next banner and says what follows' },
  { id: 'schedule', names: ['schedule'], mod: false, cooldown: 60, what: 'Posts what is set for today, with the link to the week' },
  { id: 'when', names: ['when'], mod: false, cooldown: 15, what: 'Says when a show is on next: !when fallout' },
  { id: 'vod', names: ['vod', 'youtube'], mod: false, cooldown: 30, what: 'Links the video that is on, on YouTube' },
  { id: 'live', names: ['live', 'main'], mod: false, cooldown: 30, what: 'Links the main channel and says whether it is live' },
  { id: 'commands', names: ['commands', 'help'], mod: false, cooldown: 60, what: 'Lists the commands' },
  { id: 'skip', names: ['skip'], mod: true, cooldown: 0, what: 'Goes to the next video' },
  { id: 'pause', names: ['pause'], mod: true, cooldown: 0, what: 'Holds the video and shows the standby picture' },
  { id: 'play', names: ['play', 'resume'], mod: true, cooldown: 0, what: 'Carries on after a pause' },
  { id: 'restart', names: ['restart'], mod: true, cooldown: 0, what: 'Starts the video that is on over' },
  { id: 'previous', names: ['previous', 'prev'], mod: true, cooldown: 0, what: 'Plays the video before this one again; this one comes back after it' },
  { id: 'rewind', names: ['rewind', 'rw'], mod: true, cooldown: 0, what: 'Goes back: !rewind 30, !rewind 5m' },
  { id: 'ff', names: ['ff', 'forward'], mod: true, cooldown: 0, what: 'Goes forward: !ff 30, !ff 5m' },
  { id: 'seek', names: ['seek'], mod: true, cooldown: 0, what: 'Goes to a time in the video: !seek 1:23:00' },
  { id: 'queue', names: ['queue'], mod: true, cooldown: 0, what: 'Puts a video next: !queue dead aim, or a YouTube link' },
  { id: 'tag', names: ['tag'], mod: true, cooldown: 0, what: 'Hides or shows the banner: !tag off, !tag on' },
];

import { NOTE_DEFAULTS, cleanNotes } from './restart-notes.js';

export const CHAT_DEFAULTS = {
  on: false,              // the bot as a whole; off until switched on
  bannerSec: 10,          // how long a banner asked for in chat stays up
  pauseMaxMin: 30,        // a pause ends by itself after this long
  mainChannel: '',
  liveAnnounce: true,     // say so in chat when the main channel goes live
  timedMin: 30,           // a line every this many minutes while chat is active; 0 for never
  timedText: 'This channel replays past streams 24/7. Type !schedule for what is on today and !live for the main channel.',
  ...NOTE_DEFAULTS,       // the lines around a restart of the broadcast: a switch, how long before, and the three lines
  commands: {},           // id -> { on, names, cooldown, level } where they differ from the list above
  custom: [],             // the streamer's own: { on, names, level, cooldown, text }
};

// What a command of the streamer's own can have filled in: {user}, {title} and so on.
export const CUSTOM_VALUES = ['user', 'touser', 'title', 'date', 'next', 'nexttime', 'vod', 'link', 'main', 'channel'];
// A reply is always plain talk: nothing that Twitch or this bot could read as a command.
const plain = (text) => String(text || '').replace(/\s+/g, ' ').trim().replace(/^[\s/.!\\]+/, '');

const int = (v, min, max, fallback) => {
  const n = Math.round(Number(v));
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
};
const nameOf = (v) => String(v || '').trim().toLowerCase().replace(/^!+/, '').replace(/[^a-z0-9_]/g, '').slice(0, 24);

// The saved chat settings made whole. A name can call one command only: a name already
// taken by a command earlier in the list is dropped from the later one.
export function cleanChat(raw, prev = CHAT_DEFAULTS) {
  const r = { ...CHAT_DEFAULTS, ...(prev || {}), ...(raw || {}) };
  const taken = new Set();
  const commands = {};
  for (const c of COMMANDS) {
    const saved = (r.commands && r.commands[c.id]) || {};
    const asked = Array.isArray(saved.names) ? saved.names : typeof saved.names === 'string' ? saved.names.split(/[\s,]+/) : c.names;
    let names = [...new Set(asked.map(nameOf).filter(Boolean))].filter((n) => !taken.has(n)).slice(0, 5);
    if (!names.length) names = c.names.filter((n) => !taken.has(n));
    names.forEach((n) => taken.add(n));
    commands[c.id] = { on: saved.on !== false, names, cooldown: int(saved.cooldown, 0, 3600, c.cooldown), level: LEVELS.includes(saved.level) ? saved.level : c.mod ? 'mod' : 'everyone' };
  }
  // The streamer's own commands, after the built-in ones: a name those use stays theirs.
  // One with no name left or nothing to say is dropped.
  const custom = [];
  for (const saved of (Array.isArray(r.custom) ? r.custom : []).slice(0, 50)) {
    if (!saved || typeof saved !== 'object') continue;
    const asked = Array.isArray(saved.names) ? saved.names : String(saved.names || '').split(/[\s,]+/);
    const names = [...new Set(asked.map(nameOf).filter(Boolean))].filter((n) => !taken.has(n)).slice(0, 5);
    const text = plain(saved.text).slice(0, 400);
    if (!names.length || !text) continue;
    names.forEach((n) => taken.add(n));
    custom.push({ on: saved.on !== false, names, level: LEVELS.includes(saved.level) ? saved.level : 'everyone', cooldown: int(saved.cooldown, 0, 3600, 30), text });
  }
  return {
    on: r.on === true,
    bannerSec: int(r.bannerSec, 3, 60, 10),
    pauseMaxMin: int(r.pauseMaxMin, 1, 240, 30),
    mainChannel: String(r.mainChannel || '').trim().toLowerCase().replace(/[^a-z0-9_]/g, '').slice(0, 25),
    liveAnnounce: r.liveAnnounce !== false,
    timedMin: int(r.timedMin, 0, 720, 30),
    timedText: String(r.timedText || '').replace(/\s+/g, ' ').trim().slice(0, 400),
    ...cleanNotes(r),
    commands,
    custom,
  };
}

// A chat line as a command, or null. Only a line that starts with "!".
//   { id, name, args, set }  a built-in command and its settings
//   { id: 'custom', key, name, args, set }  one of the streamer's own
export function parseCommand(text, chat) {
  const m = String(text || '').trim().match(/^!([A-Za-z0-9_]+)(?:\s+([\s\S]*))?$/);
  if (!m) return null;
  const name = m[1].toLowerCase();
  const args = (m[2] || '').replace(/\s+/g, ' ').trim();
  for (const c of COMMANDS) {
    const set = chat.commands[c.id];
    if (set && set.names.includes(name)) return { id: c.id, key: c.id, name, args, set };
  }
  for (const set of chat.custom || []) if (set.names.includes(name)) return { id: 'custom', key: `custom:${set.names[0]}`, name, args, set };
  return null;
}

// Who a chat line is from, read off its badges, as a place in LEVELS.
export function rankOfBadges(badges) {
  const has = (...ids) => (badges || []).some((b) => ids.includes(b && b.set_id));
  if (has('broadcaster')) return 4;
  if (has('moderator', 'lead_moderator')) return 3;
  if (has('vip')) return 2;
  if (has('subscriber', 'founder')) return 1;
  return 0;
}

// 'ok', or why not: 'off' (switched off), 'level' (not for this person), 'cooldown' (asked
// too soon). set is the command's settings as parseCommand gives them.
export function mayRun({ set, rank = 0, nowMs, lastAt = 0 }) {
  if (!set || !set.on) return 'off';
  if (rank < rankOf(set.level)) return 'level';
  if (rank < MOD_RANK && lastAt && nowMs - lastAt < set.cooldown * 1000) return 'cooldown';
  return 'ok';
}

// The words of one of the streamer's own commands with its values filled in. A value that
// is not known is left as it was typed; one that is empty leaves nothing.
export function customLine(text, values) {
  const out = String(text || '').replace(/\{([a-z]+)\}/gi, (all, key) => (CUSTOM_VALUES.includes(key.toLowerCase()) ? String(values[key.toLowerCase()] ?? '') : all));
  return fit(plain(out));
}

// A name a viewer typed after a command ("!hug @someone"): its first word, as a Twitch name.
export function nameFrom(args) {
  return String(args || '').trim().split(/\s+/)[0].replace(/^@/, '').replace(/[^A-Za-z0-9_]/g, '').slice(0, 25);
}

// A length of time as typed: "90", "90s", "5m", "1h", "1h5m", "1:23", "1:23:45". Seconds, or null.
export function parseTime(text) {
  const t = String(text || '').trim().toLowerCase();
  if (/^\d+$/.test(t)) return Number(t);
  const clock = t.match(/^(?:(\d+):)?(\d{1,2}):(\d\d)$/);
  if (clock) return Number(clock[1] || 0) * 3600 + Number(clock[2]) * 60 + Number(clock[3]);
  const parts = t.match(/^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?$/);
  if (parts && (parts[1] || parts[2] || parts[3])) return Number(parts[1] || 0) * 3600 + Number(parts[2] || 0) * 60 + Number(parts[3] || 0);
  return null;
}

// Seconds as a position in a video: 1:23:45, or 12:34 under an hour.
export function position(sec) {
  const s = Math.max(0, Math.round(sec || 0));
  const two = (n) => String(n).padStart(2, '0');
  return s >= 3600 ? `${Math.floor(s / 3600)}:${two(Math.floor((s % 3600) / 60))}:${two(s % 60)}` : `${Math.floor(s / 60)}:${two(s % 60)}`;
}

// A stretch of time said plainly: "in 42 min", "in 3 h 5 min".
export function howLong(ms) {
  const min = Math.max(1, Math.round(ms / 60000));
  if (min < 60) return `${min} min`;
  return min % 60 ? `${Math.floor(min / 60)} h ${min % 60} min` : `${Math.floor(min / 60)} h`;
}

const words = (text) => String(text || '').toLowerCase().normalize('NFKD').replace(/[^a-z0-9\s]/g, ' ').split(/\s+/).filter(Boolean);

// The YouTube video id in a link, or ''.
export function youtubeId(text) {
  const m = String(text || '').match(/(?:youtu\.be\/|youtube\.com\/(?:watch\?(?:[^\s]*&)?v=|live\/|shorts\/|embed\/))([A-Za-z0-9_-]{11})/);
  return m ? m[1] : '';
}

// The video a moderator named, by a YouTube link or by words of its title:
//   { id } one video; { many: [titles] } more than one fits; {} none does.
// items: [{ id, key, title }] of the videos that can play.
export function findVideo(asked, items) {
  const yt = youtubeId(asked);
  if (yt) {
    const hit = items.find((v) => v.key === yt || v.id === `yt:${yt}`);
    return hit ? { id: hit.id } : {};
  }
  const want = words(asked);
  if (!want.length) return {};
  const fits = items.filter((v) => { const has = words(v.title); return want.every((w) => has.some((x) => x.startsWith(w))); });
  if (fits.length === 1) return { id: fits[0].id };
  const exact = fits.filter((v) => words(v.title).join(' ') === want.join(' '));
  if (exact.length === 1) return { id: exact[0].id };
  return fits.length ? { many: fits.slice(0, 3).map((v) => v.title), count: fits.length } : {};
}

// The show a viewer asked about, by words of its name; the shortest name that has them all.
export function findShow(asked, shows) {
  const want = words(asked);
  if (!want.length) return null;
  const fits = shows.filter((s) => { const has = words(s.name); return want.every((w) => has.some((x) => x.startsWith(w))); });
  fits.sort((a, b) => a.name.length - b.name.length);
  return fits[0] || null;
}

// Twitch takes 500 characters; a longer answer is cut.
export function fit(text, max = 480) {
  const t = String(text || '').replace(/\s+/g, ' ').trim();
  return t.length <= max ? t : `${t.slice(0, max - 3).trimEnd()}...`;
}

const sameDay = (a, b) => new Date(a).toDateString() === new Date(b).toDateString();
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
function dayOf(ms, nowMs) {
  if (sameDay(ms, nowMs)) return 'today';
  if (sameDay(ms, nowMs + 86400000)) return 'tomorrow';
  return WEEKDAYS[new Date(ms).getDay()];
}

// ---- what the bot answers ----

export function nowLine(cur) {
  if (!cur) return 'Nothing is playing right now.';
  const date = dayText(cur.date);
  const where = cur.duration ? `${position(cur.position)} into ${position(cur.duration)}` : `${position(cur.position)} in`;
  // The video on YouTube, at the moment that is on. The link is never the part cut for length.
  const link = vodLink(cur);
  const text = fit(`Now playing: ${cur.title}${date ? `, streamed ${date}` : ''}. ${where}.`, link ? 480 - link.length - 1 : 480);
  return link ? `${text} ${link}` : text;
}

// Where the video that is on can be watched on YouTube, or '' when it is not there. One of
// her own recordings may not line up with the upload, so it is linked from its start.
export function vodLink(cur) {
  if (!cur || !cur.key) return '';
  const at = !cur.own && cur.position > 30 ? `?t=${Math.floor(cur.position)}` : '';
  return `https://youtu.be/${cur.key}${at}`;
}

export function nextLine(next, nowMs, zone) {
  if (!next || !next.title) return 'Nothing is lined up after this yet.';
  return fit(`Up next: ${next.title} at ${clockText(next.startsAt)}${zone ? ` ${zone}` : ''}, in ${howLong(next.startsAt - nowMs)}.`);
}

// showings: [{ startsAt, name }] of the week ahead, in order.
export function scheduleLine(showings, nowMs, zone, url) {
  const link = url ? ` The week: ${url}` : '';
  const today = showings.filter((s) => sameDay(s.startsAt, nowMs));
  if (today.length) {
    // As many as fit, so the link at the end is never cut off.
    const head = `Still to come today${zone ? ` (${zone})` : ''}: `;
    const tail = `. Past streams at random in between.${link}`;
    let list = '';
    let n = 0;
    for (const s of today) {
      const add = `${n ? ', ' : ''}${clockText(s.startsAt)} ${s.name}`;
      if ((head + list + add + ' and 99 more' + tail).length > 480) break;
      list += add;
      n += 1;
    }
    if (n < today.length) list += ` and ${today.length - n} more`;
    return fit(head + list + tail);
  }
  const next = showings[0];
  if (!next) return fit(`Nothing is on a schedule right now: past streams play at random.${link}`);
  return fit(`Nothing more is set for today, past streams play at random. Next: ${next.name}, ${dayOf(next.startsAt, nowMs)} at ${clockText(next.startsAt)}${zone ? ` ${zone}` : ''}.${link}`);
}

export function whenLine(asked, show, showing, nowMs, zone) {
  if (!String(asked || '').trim()) return 'Name a show: !when fallout';
  if (!show) return fit(`There is no show called "${String(asked).slice(0, 40)}". Type !schedule for what is on.`);
  if (!showing) return fit(`${show.name} has no set time this week. Its streams still come up at random.`);
  return fit(`${show.name} is on ${dayOf(showing.startsAt, nowMs)} at ${clockText(showing.startsAt)}${zone ? ` ${zone}` : ''}.`);
}

// cur: { title, key, position, own } where key is the YouTube id ('' for a file that is not
// on YouTube) and own says the picture comes from her own recording, whose times may differ.
export function vodLine(cur) {
  if (!cur) return 'Nothing is playing right now.';
  if (!cur.key) return fit(`${cur.title} is not on YouTube.`);
  return fit(`${cur.title}: ${vodLink(cur)}`);
}

export function liveLine(login, live) {
  if (!login) return 'No main channel is set.';
  if (live && live.live) return fit(`${live.name || login} is live right now: https://twitch.tv/${login}`);
  return fit(`The live streams are at https://twitch.tv/${login} . This channel replays the past ones.`);
}

// The commands the person asking can use.
export function commandsLine(chat, rank = 0) {
  const sets = [...COMMANDS.map((c) => chat.commands[c.id]), ...(chat.custom || [])];
  const list = sets.filter((s) => s.on && rank >= rankOf(s.level)).map((s) => `!${s.names[0]}`);
  return fit(`Commands: ${list.join(' ')}`);
}
