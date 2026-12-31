// Enhanced Broadcasting in the engine, run against stand-ins: a player that starts nothing, a
// library with one video, and a made-up answer from Twitch. It goes through when Twitch is
// asked, what the broadcast is started with, and every way it ends up back in one quality.
// Takes about a minute: the engine's own waits are real.
//   node scripts/enhanced-sim.mjs
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createStore } from '../src/store.js';
import { createEngine } from '../src/engine.js';
import { cleanSettings } from '../src/lib/settings.js';
import { readConfig } from '../src/lib/enhanced.js';

const dir = mkdtempSync(join(tmpdir(), 'enhanced-sim-'));
let failed = 0;
const check = (what, ok, got) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}${ok ? '' : `  -> ${JSON.stringify(got)}`}`); if (!ok) failed += 1; };
const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));
const until = async (test, ms = 20000) => { const end = Date.now() + ms; while (Date.now() < end) { if (test()) return true; await sleep(50); } return false; };

const KEY = 'live_777_theStreamKey';
const OTHER = 'sk_theBroadcastsOwnKey';
const answer = (n = 5) => ({
  meta: { config_id: 'cfg-123' },
  ingest_endpoints: [{ protocol: 'RTMPS', url_template: 'rtmps://ingest.global-contribute.live-video.net/app/{stream_key}', authentication: OTHER }],
  encoder_configurations: [[1920, 1080, 60, 6000], [1280, 720, 60, 2500], [852, 480, 30, 1000], [640, 360, 30, 500], [284, 160, 30, 200]].slice(0, n)
    .map(([width, height, fps, bitrate]) => ({ type: 'obs_nvenc_h264_tex', width, height, framerate: { numerator: fps, denominator: 1 }, settings: { bitrate, bf: 3, keyint_sec: 2, preset: 'p5', profile: 'high' } })),
  audio_configurations: { live: [{ settings: { bitrate: 192 } }] },
});

const store = createStore(dir);
const { data } = store;
const set = (change) => { data.settings = cleanSettings(change, data.settings); };
set({ streamKey: KEY, ingest: 'rtmps://live.twitch.tv/app', restartGapSec: 5, encoder: 'h264_nvenc' });
data.sources = [{ id: 's1', type: 'folder', name: 'Folder' }];
data.videos = { v1: { id: 'v1', title: 'The one video', duration: 3600, sources: ['s1'], fileAt: 1 } };

const logs = [];
const log = (m) => logs.push(String(m));

// The player: remembers what it was asked, and lets the test say how each thing plays.
const p = { pusher: null, started: [], played: [], cut: null, script: () => ({}) };
p.startPusher = (target, opts = {}) => {
  let end;
  const exited = new Promise((ok) => { end = ok; });
  const mine = { target, tracks: opts.tracks || 1, startedAt: Date.now(), exited };
  mine.end = () => { if (p.pusher === mine) p.pusher = null; end(); if (p.cut) p.cut({ reason: 'pusher' }); };
  p.pusher = mine;
  p.started.push({ target, tracks: opts.tracks || 1, hide: opts.hide || [] });
  return mine;
};
p.stopPusher = async () => { if (p.pusher) p.pusher.end(); };
const run = (kind, settings, opts = {}) => new Promise((resolve) => {
  const tracks = settings.tracks ? settings.tracks.length : 1;
  const how = p.script(kind, tracks) || {};
  p.played.push({ kind, tracks, audioK: settings.audioBitrateK });
  const start = opts.startSec || 0;
  const done = (r) => { clearTimeout(timer); p.cut = null; resolve({ position: start, error: '', ...r }); };
  const timer = setTimeout(() => done({ reason: how.reason || 'ended', position: start + (how.played ?? 30), error: how.error || '' }), how.afterMs ?? 400);
  p.cut = done;
});
p.playStandby = (settings) => run('standby', settings);
p.playFile = (settings, _file, opts) => run('video', settings, opts);
p.stop = (reason) => { if (p.cut) p.cut({ reason }); };
p.probe = async () => ({});

const failedVideos = [];
let ready = false; // whether the one video can play yet; until then it is the standby picture
const library = { isReady: () => ready, playing: () => ({ file: 'one.mp4', hasAudio: true, own: false }), downloads: new Map(), fail: (v, why) => failedVideos.push(why), work: async () => {} };
const twitch = { canTitle: false, connected: false, setChannel: async () => {}, stream: async () => null };

let asked = 0;
let reply = () => readConfig(answer(), { key: KEY });
const enhance = { available: true, plan: async () => { asked += 1; return reply(); } };
const engine = createEngine({ store, player: p, library, twitch, enhance, log });
const last = () => p.started[p.started.length - 1];
const plainTarget = `rtmps://live.twitch.tv/app/${KEY}`;
const manyTarget = `rtmps://ingest.global-contribute.live-video.net/app/${OTHER}?clientConfigId=cfg-123`;

// ---- switched off: Twitch is never asked ----
engine.start();
set({ streaming: true });
await until(() => p.started.length === 1);
check('with it off the broadcast starts as it always did, and Twitch is not asked', asked === 0 && last().target === plainTarget && last().tracks === 1 && engine.status.enhanced === null, [asked, last()]);
await until(() => p.played.length >= 1);
check('and what plays is made in one quality', p.played[0].tracks === 1 && p.played[0].kind === 'standby', p.played[0]);

// ---- switched on: the settings change restarts the broadcast with Twitch's qualities ----
set({ enhanced: 'on' });
check('switching it on is a change that restarts the broadcast', await until(() => p.started.length === 2, 25000), p.started.length);
check('Twitch was asked once, and the broadcast goes where it said with its key', asked === 1 && last().target === manyTarget && last().tracks === 5, [asked, last().tracks]);
check('that key is handed over to be kept out of the log', last().hide.join() === OTHER, last().hide);
await until(() => p.played.some((x) => x.tracks === 5));
const many = p.played.find((x) => x.tracks === 5);
check('the standby picture is made in the five qualities, with the sound Twitch named', many && many.kind === 'standby' && many.audioK === 192, many);
check('the page is told the qualities', engine.status.enhanced && engine.status.enhanced.on && engine.status.enhanced.tracks.map((t) => t.name).join() === '1080p60,720p60,480p30,360p30,160p30' && engine.status.enhanced.videoK === 10200, engine.status.enhanced);
ready = true;
await until(() => p.played.some((x) => x.kind === 'video' && x.tracks === 5));
check('and so is a video', p.played.some((x) => x.kind === 'video' && x.tracks === 5), p.played.slice(-3));
check('no key and no address is in the log', !logs.join('\n').includes(KEY) && !logs.join('\n').includes(OTHER) && !logs.join('\n').includes('clientConfigId'), logs.filter((l) => /live_|sk_|clientConfig/.test(l)));

// ---- the encoder will not make that many: back to one quality, the video is not blamed ----
p.script = (kind, tracks) => (tracks > 1 ? { reason: 'failed', played: 0, afterMs: 100, error: 'Error while opening encoder for output stream #0:3' } : {});
engine.restart();
check('after a restart by hand Twitch is asked again', await until(() => asked === 2, 25000), asked);
check('when nothing can be made in five qualities the broadcast is started over in one', await until(() => p.started.length >= 4 && last().tracks === 1 && last().target === plainTarget, 25000), p.started.map((x) => x.tracks));
check('the page says why', engine.status.enhanced && engine.status.enhanced.on === false && /would not make 5 qualities/.test(engine.status.enhanced.why), engine.status.enhanced);
await until(() => p.played[p.played.length - 1].tracks === 1 && p.played[p.played.length - 1].kind === 'video');
check('the video that was on plays in one quality and was never set aside', failedVideos.length === 0 && p.played[p.played.length - 1].kind === 'video', [failedVideos, p.played.slice(-2)]);
check('Twitch is not asked again until the next restart on purpose', asked === 2, asked);

// ---- sent in several qualities and dropped at once: one quality from then on ----
p.script = () => ({ afterMs: 60000 });
engine.restart();
await until(() => asked === 3 && last().tracks === 5, 25000);
await sleep(300);
p.pusher.end(); // Twitch closes the connection moments after it opened
check('a stream that is dropped at once in several qualities comes back in one', await until(() => last().tracks === 1 && p.started.length >= 6, 25000), p.started.map((x) => x.tracks));
check('and the page says so', engine.status.enhanced && /not taken in several qualities/.test(engine.status.enhanced.why), engine.status.enhanced);

// ---- Twitch says no, or does not answer: this broadcast in one quality, asked again at the next ----
reply = () => { throw new Error('Twitch said: This graphics card is not supported.'); };
engine.restart();
await until(() => asked === 4, 25000);
await until(() => engine.status.enhanced && engine.status.enhanced.on === false && /graphics card/.test(engine.status.enhanced.why || ''));
check('when Twitch refuses, its words are passed on and the stream goes out in one quality', last().tracks === 1 && /Twitch said: This graphics card is not supported/.test(engine.status.enhanced.why), [last().tracks, engine.status.enhanced]);
reply = () => readConfig(answer(1), { key: KEY });
engine.restart();
await until(() => asked === 5, 25000);
await until(() => engine.status.enhanced && /one quality only/.test(engine.status.enhanced.why || ''));
check('one quality from Twitch is sent the ordinary way', last().tracks === 1 && last().target === plainTarget, last());
reply = () => readConfig(answer(3), { key: KEY });
engine.restart();
await until(() => asked === 6 && last().tracks === 3, 25000);
check('and the restart after that has several again', last().tracks === 3 && engine.status.enhanced.on && engine.status.enhanced.tracks.length === 3, engine.status.enhanced);

// ---- not to Twitch: never asked ----
set({ ingest: 'preview' });
check('the preview restarts the broadcast', await until(() => last().target === 'preview', 25000), last().target);
check('for the preview Twitch is not asked', asked === 6 && last().tracks === 1 && /not going to Twitch/.test(engine.status.enhanced.why), [asked, engine.status.enhanced]);

// ---- off again ----
set({ ingest: 'rtmps://live.twitch.tv/app', enhanced: 'off' });
await until(() => last().target === plainTarget && engine.status.enhanced === null, 25000);
check('switched off, it is one quality and nothing is said about it', asked === 6 && last().tracks === 1 && engine.status.enhanced === null, [asked, engine.status.enhanced]);

// ---- where there is no Enhanced Broadcasting (the Docker image) ----
set({ streaming: false });
await until(() => !p.pusher && engine.status.state === 'off', 10000);
await engine.close();
const linux = createEngine({ store, player: p, library, twitch, enhance: { available: false, plan: async () => { asked += 1; return reply(); } }, log });
set({ enhanced: 'on', streaming: true });
linux.start();
const before = p.started.length;
await until(() => p.started.length > before, 10000);
check('on a machine without it the setting does nothing but say so', asked === 6 && last().tracks === 1 && /only in the Windows app/.test(linux.status.enhanced.why) && linux.canEnhance === false, linux.status.enhanced);
set({ streaming: false });
await linux.close();

rmSync(dir, { recursive: true, force: true });
console.log(failed ? `${failed} FAILED` : 'ENHANCED SIM OK');
process.exit(failed ? 1 : 0);
