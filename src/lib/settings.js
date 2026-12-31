// The settings, their defaults and what a saved value may be. Pure.
import { ENCODERS } from './ffargs.js';
import { ORDERS } from './planner.js';
import { DATE_STYLES } from './titles.js';
import { CHAT_DEFAULTS, cleanChat } from './chat-commands.js';
import { cleanHook, cleanMention } from './alerts.js';
import { MAX_TRACKS } from './enhanced.js';

export const DEFAULTS = {
  streaming: false,                       // the main switch; nothing is sent to Twitch while off
  ingest: 'rtmps://live.twitch.tv/app',
  streamKey: '',
  width: 1920, height: 1080, fps: 60,
  videoBitrateK: 6000, audioBitrateK: 160,
  encoder: 'auto',                        // a graphics card if one works, else the processor (lib/encoder-pick.js)
  preset: 'veryfast', vaapiDevice: '/dev/dri/renderD128',
  gpuPicture: true,                       // with Quick Sync: the picture is decoded and fitted on the graphics chip too, when the file allows it
  enhanced: false,                        // Twitch Enhanced Broadcasting: several qualities are sent, the ones Twitch asks this PC for (Windows)
  enhancedTracks: 0,                      // the most qualities to send; 0 leaves it to Twitch
  enhancedBitrateK: 0,                    // the most bitrate for all of them together; 0 leaves it to Twitch
  order: 'shuffle',
  minMinutes: 10,                         // nothing shorter plays from the rotation
  titleTemplate: '[{date}] {title}',
  dateStyle: 'short',
  category: 'Always On',
  sessionHours: 47,                       // the broadcast is restarted before it is this old
  restartGapSec: 30,
  restartEveryHours: 0,                   // the broadcast is also restarted on purpose when it is this old; 0 is only before Twitch's limit
  restartWaitHours: 2,                    // a video that ends within this long of that age is let finish first
  prefetch: 2,                            // how many coming videos are downloaded ahead
  cacheMaxGB: 60,
  scheduleGraceMin: 120,
  randomWhole: false,                     // a random stream plays to its end: nothing cuts in on it, and the showings that came due meanwhile play after it, however late
  standbyImage: '',
  graphics: 'off',                        // off | corner: the "Now playing" and "Up next" tag, top right
  tagColor: '#16181d',                    // the tag's panel
  tagAccent: '#e9ecef',                   // its rule along the top and the words "Now playing"
  timeZone: '',                           // the clock the schedule and the stream dates go by, such as America/Chicago; empty is the machine's own
  fadeSec: 0,                             // a fade to black at the end of each video and from black at the start of the next, this long; 0 is a plain cut
  graphicsNowSec: 20,                     // how long "Now playing" stays up
  graphicsEveryMin: 30,                   // and how often it comes back; 0 for only as a video starts
  graphicsNextMin: 5,                     // "Up next" shows this long before the next video
  twitchClientId: '',
  twitchChannel: '',                      // the rerun channel's name on Twitch; empty means the account the channel sign-in is for
  cookiesFile: '',
  ytdlpArgs: '',
  chat: cleanChat(CHAT_DEFAULTS),         // the chat bot: its switch, its commands and their names
  scheduleUrl: '',                        // the public page with the week, linked by !schedule
  publishUrl: '',                         // where the week is sent for that page
  publishKey: '',                         // the key that address asks for; never shown again
  alerts: true,                           // tell the address below when something is wrong
  alertsUrl: '',                          // a Discord webhook; whoever has it can post there, so it is never shown again
  alertsMention: '',                      // a Discord user id to mention when a problem starts
  alertsRemindHours: 6,                   // a problem that lasts is told again this often; 0 for once
};

export const QUALITY_PRESETS = [
  { name: '1080p60', width: 1920, height: 1080, fps: 60, videoBitrateK: 6000 },
  { name: '1080p30', width: 1920, height: 1080, fps: 30, videoBitrateK: 4500 },
  { name: '720p60', width: 1280, height: 720, fps: 60, videoBitrateK: 4500 },
  { name: '720p30', width: 1280, height: 720, fps: 30, videoBitrateK: 3000 },
];

const int = (v, min, max, fallback) => {
  const n = Math.round(Number(v));
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
};
const text = (v, max = 300) => String(v ?? '').trim().slice(0, max);
const pick = (v, list, fallback) => (list.includes(v) ? v : fallback);
// A Twitch channel as it is typed: its name, or its address, or the name with an @.
export const channelName = (v) => {
  const name = text(v, 100).replace(/^https?:\/\/(www\.)?twitch\.tv\//i, '').replace(/^@/, '').replace(/[/?#].*$/, '').toLowerCase();
  return /^[a-z0-9_]{1,25}$/.test(name) ? name : '';
};
const hex = (v, fallback) => (/^#[0-9a-f]{6}$/i.test(text(v, 7)) ? text(v, 7).toLowerCase() : fallback);
// A time zone by its name, if this machine knows it.
export const zoneName = (v) => {
  const name = text(v, 60);
  if (!name) return '';
  try { return new Intl.DateTimeFormat('en-US', { timeZone: name }).resolvedOptions().timeZone; } catch { return ''; }
};
const web = (v) => (/^https?:\/\/[^\s]+$/i.test(text(v, 300)) ? text(v, 300) : '');

// A change from the page laid over what was saved. A key that is left out stays as it was,
// and an empty stream key means "no change", since the page is never sent the key.
export function cleanSettings(raw, prev = DEFAULTS) {
  const r = { ...prev, ...(raw || {}) };
  const out = {
    streaming: r.streaming === true,
    ingest: text(r.ingest) || DEFAULTS.ingest,
    streamKey: text(raw && raw.streamKey ? raw.streamKey : prev.streamKey, 200),
    width: int(r.width, 320, 3840, 1920) & ~1,
    height: int(r.height, 240, 2160, 1080) & ~1,
    fps: int(r.fps, 15, 60, 60),
    videoBitrateK: int(r.videoBitrateK, 500, 8500, 6000),
    audioBitrateK: int(r.audioBitrateK, 64, 320, 160),
    encoder: pick(r.encoder, ['auto', ...ENCODERS], 'auto'),
    preset: pick(r.preset, ['ultrafast', 'superfast', 'veryfast', 'faster', 'fast', 'medium'], 'veryfast'),
    vaapiDevice: text(r.vaapiDevice) || DEFAULTS.vaapiDevice,
    gpuPicture: r.gpuPicture !== false && r.gpuPicture !== 'off',
    enhanced: r.enhanced === true || r.enhanced === 'on',
    enhancedTracks: Number(r.enhancedTracks) >= 2 ? int(r.enhancedTracks, 2, MAX_TRACKS, 0) : 0,
    enhancedBitrateK: Number(r.enhancedBitrateK) > 0 ? int(r.enhancedBitrateK, 1500, 30000, 0) : 0,
    order: pick(r.order, ORDERS, 'shuffle'),
    minMinutes: int(r.minMinutes, 0, 600, 10),
    titleTemplate: text(r.titleTemplate, 140).includes('{title}') ? text(r.titleTemplate, 140) : DEFAULTS.titleTemplate,
    dateStyle: pick(r.dateStyle, DATE_STYLES, 'short'),
    category: text(r.category, 80) || DEFAULTS.category,
    sessionHours: Math.min(47.25, Math.max(1, Number(r.sessionHours) || 47)),
    restartGapSec: int(r.restartGapSec, 5, 600, 30),
    restartEveryHours: Number(r.restartEveryHours) > 0 ? Math.min(40, Math.max(1, Math.round(Number(r.restartEveryHours) * 4) / 4)) : 0,
    restartWaitHours: Number.isFinite(Number(r.restartWaitHours)) && r.restartWaitHours !== '' ? Math.min(6, Math.max(0, Math.round(Number(r.restartWaitHours) * 4) / 4)) : 2,
    prefetch: int(r.prefetch, 1, 5, 2),
    cacheMaxGB: int(r.cacheMaxGB, 5, 5000, 60),
    scheduleGraceMin: int(r.scheduleGraceMin, 5, 1440, 120),
    randomWhole: r.randomWhole === true || r.randomWhole === 'on',
    standbyImage: text(r.standbyImage, 500),
    graphics: pick(r.graphics, ['off', 'corner'], 'off'),
    tagColor: hex(r.tagColor, hex(prev.tagColor, DEFAULTS.tagColor)),
    tagAccent: hex(r.tagAccent, hex(prev.tagAccent, DEFAULTS.tagAccent)),
    timeZone: raw && raw.timeZone != null && raw.timeZone !== '' && !zoneName(raw.timeZone) ? zoneName(prev.timeZone) : zoneName(r.timeZone),
    fadeSec: int(r.fadeSec, 0, 5, 0),
    graphicsNowSec: int(r.graphicsNowSec, 5, 120, 20),
    graphicsEveryMin: int(r.graphicsEveryMin, 0, 240, 30),
    graphicsNextMin: int(r.graphicsNextMin, 0, 30, 5),
    twitchClientId: text(r.twitchClientId, 60),
    twitchChannel: channelName(r.twitchChannel),
    cookiesFile: text(r.cookiesFile, 500),
    ytdlpArgs: text(r.ytdlpArgs, 300),
    chat: cleanChat(raw && raw.chat, prev.chat),
    scheduleUrl: web(r.scheduleUrl),
    publishUrl: web(r.publishUrl),
    publishKey: text(raw && raw.publishKey ? raw.publishKey : prev.publishKey, 200),
    alerts: r.alerts !== false && r.alerts !== 'off',
    alertsUrl: raw && raw.alertsUrl === 'none' ? '' : (cleanHook(raw && raw.alertsUrl) || cleanHook(prev.alertsUrl)),
    alertsMention: cleanMention(r.alertsMention),
    alertsRemindHours: int(r.alertsRemindHours, 0, 48, 6),
  };
  return out;
}

// Settings that were added later, for an install that was saved before them: it keeps what
// it had then. The tag used to be drawn in one pair of colors, the first channel's own.
export function withEarlier(saved) {
  if (!saved || typeof saved !== 'object') return saved;
  const out = { ...saved };
  if (out.tagColor == null) { out.tagColor = '#5a0877'; out.tagAccent = '#fffe00'; }
  return out;
}

// What the page is shown: everything but the key itself.
export function publicSettings(s) {
  const { streamKey, publishKey, alertsUrl, ...rest } = s;
  return { ...rest, hasStreamKey: !!streamKey, hasPublishKey: !!publishKey, hasAlertsUrl: !!alertsUrl };
}

// A change to any of these means the pusher and feeder have to start over to take it.
export function needsRestart(a, b) {
  return ['ingest', 'streamKey', 'width', 'height', 'fps', 'videoBitrateK', 'audioBitrateK', 'encoder', 'preset', 'vaapiDevice', 'enhanced', 'enhancedTracks', 'enhancedBitrateK'].some((k) => a[k] !== b[k]);
}
