// The Encoder setting's Automatic in the engine, run against stand-ins: a player that starts
// nothing, a library with one video, and an ffmpeg whose encoders work or not as the test
// says. It goes through when the graphics cards are tried, what a video is made with, and
// what happens when the chosen one will not start for a real video.
// Takes about half a minute: the engine's own waits are real.
//   node scripts/encoder-sim.mjs
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createStore } from '../src/store.js';
import { createEngine } from '../src/engine.js';
import { createEncoderPick } from '../src/encoder-pick.js';
import { cleanSettings } from '../src/lib/settings.js';
import { readConfig } from '../src/lib/enhanced.js';
import { errorText } from '../src/lib/ffargs.js';

const dir = mkdtempSync(join(tmpdir(), 'encoder-sim-'));
let failed = 0;
const check = (what, ok, got) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}${ok ? '' : `  -> ${JSON.stringify(got)}`}`); if (!ok) failed += 1; };
const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));
const until = async (test, ms = 20000) => { const end = Date.now() + ms; while (Date.now() < end) { if (test()) return true; await sleep(50); } return false; };

const store = createStore(dir);
const { data } = store;
const set = (change) => { data.settings = cleanSettings(change, data.settings); };
set({ streamKey: 'live_777_theStreamKey', ingest: 'rtmps://live.twitch.tv/app', restartGapSec: 5 });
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
  p.started.push({ target, tracks: opts.tracks || 1 });
  return mine;
};
p.stopPusher = async () => { if (p.pusher) p.pusher.end(); };
const run = (kind, settings, opts = {}) => new Promise((resolve) => {
  const how = p.script(kind, settings.encoder) || {};
  p.played.push({ kind, encoder: settings.encoder, tracks: settings.tracks ? settings.tracks.length : 1 });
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
let ready = true; // whether the one video is on disk; while it is not, the standby picture plays
const library = { isReady: () => ready, playing: () => ({ file: 'one.mp4', hasAudio: true, own: false }), downloads: new Map(), fail: (v, why) => failedVideos.push(why), work: async () => {} };
const twitch = { canTitle: false, connected: false, setChannel: async () => {}, stream: async () => null };

// The stand-in ffmpeg for the trials: which encoders work is the test's to say.
let works = ['h264_nvenc', 'h264_qsv'];
const trials = [];
const trial = async (_ffmpeg, args) => {
  const encoder = args[args.indexOf('-c:v') + 1];
  trials.push(encoder);
  return works.includes(encoder) ? { ok: true, error: '' } : { ok: false, error: `[${encoder} @ 1] No capable devices found` };
};
const encoders = createEncoderPick({ ffmpeg: 'ffmpeg', platform: 'win32', run: trial, log });
const planned = [];
const enhance = { available: true, plan: async (s) => { planned.push(s.encoder); return readConfig({
  meta: { config_id: 'cfg-1' },
  ingest_endpoints: [{ protocol: 'RTMPS', url_template: 'rtmps://ingest.global-contribute.live-video.net/app/{stream_key}' }],
  encoder_configurations: [[1920, 1080, 6000], [1280, 720, 2500]].map(([width, height, bitrate]) => ({ type: 'obs_nvenc_h264_tex', width, height, framerate: { numerator: 60, denominator: 1 }, settings: { bitrate, bf: 2, keyint_sec: 2, preset: 'p5', profile: 'high' } })),
  audio_configurations: { live: [{ settings: { bitrate: 160 } }] },
}, { key: 'live_777_theStreamKey' }); } };
const engine = createEngine({ store, player: p, library, twitch, enhance, encoders, log });
const lastPlay = () => p.played[p.played.length - 1];

// ---- a new install: Automatic, and the stream still off ----
check('a new install has the encoder on Automatic', data.settings.encoder === 'auto', data.settings.encoder);
engine.start();
check('the graphics cards are tried before the stream is ever switched on, so Settings can say what it found', await until(() => engine.status.encoder && engine.status.encoder.name === 'h264_nvenc'), engine.status.encoder);
check('the first that works ends the trying', trials.join() === 'h264_nvenc', trials);
check('and the page gets its plain name', engine.status.encoder.label === 'NVIDIA graphics card' && engine.status.encoder.auto === true, engine.status.encoder);

// ---- switched on: videos are made with what was found ----
set({ streaming: true });
await until(() => p.played.some((x) => x.kind === 'video'));
check('a video is made with the encoder that was found', lastPlay().encoder === 'h264_nvenc' && lastPlay().kind === 'video', lastPlay());
check('and the trials were not run again for it', trials.length === 1, trials);

// ---- the chosen encoder will not start for a real video ----
p.script = (kind, encoder) => (encoder === 'h264_nvenc' ? { reason: 'failed', played: 0, afterMs: 100, error: 'Error while opening encoder for output stream #0:0 - maybe incorrect parameters' } : { afterMs: 600 });
const startsBefore = p.started.length;
check('when it will not start for a video, the broadcast starts over with the next that works', await until(() => p.started.length > startsBefore && lastPlay().encoder === 'h264_qsv', 25000), [p.started.length, lastPlay()]);
check('the one before it was tried on the way and would not start', trials.join() === 'h264_nvenc,h264_amf,h264_qsv', trials);
check('the video is not blamed', failedVideos.length === 0, failedVideos);
check('the page names the one in use now', engine.status.encoder.name === 'h264_qsv', engine.status.encoder);
check('the log says which was left alone', logs.some((l) => /NVIDIA graphics card would not start for a video/.test(l)), logs.filter((l) => /encoder:/.test(l)));

// ---- a file that will not play is still the file's fault ----
p.script = (kind) => (kind === 'video' ? { reason: 'failed', played: 0, afterMs: 100, error: 'moov atom not found' } : {});
check('a file that cannot be read is set aside as before, and no encoder is', await until(() => failedVideos.length === 1, 15000) && engine.status.encoder.name === 'h264_qsv', [failedVideos, engine.status.encoder]);
p.script = () => ({ afterMs: 600 });

// ---- a restart on purpose looks again from the start ----
const before = trials.length;
engine.restart();
check('after a restart by hand the graphics cards are tried afresh', await until(() => trials.length > before && engine.status.encoder.name === 'h264_nvenc', 25000), [trials, engine.status.encoder]);

// ---- the standby picture, with what ffmpeg 9.1 prints for an NVIDIA encoder that will not open ----
const SAID = errorText([
  '[h264_nvenc @ 0000019659e85500] No capable devices found',
  '[vost#0:0/h264_nvenc @ 0000019659e85280] [enc:h264_nvenc @ 0000019659dde8c0] Error while opening encoder - maybe incorrect parameters such as bit_rate, rate, width or height.',
  '[vf#0:0 @ 0000019659ea34c0] Error sending frames to consumers: Generic error in an external library',
  '[vf#0:0 @ 0000019659ea34c0] Task finished with error: Generic error in an external library',
  '[vf#0:0 @ 0000019659ea34c0] Terminating thread with error: Generic error in an external library',
  '[vost#0:0/h264_nvenc @ 0000019659e85280] [enc:h264_nvenc @ 0000019659dde8c0] Could not open encoder before EOF',
  '[vost#0:0/h264_nvenc @ 0000019659e85280] Task finished with error: Invalid argument',
  '[vost#0:0/h264_nvenc @ 0000019659e85280] Terminating thread with error: Invalid argument',
  '[out#0/mpegts @ 0000019659df6b00] Nothing was written into output file, because at least one of its streams received no packets.',
]);
ready = false;
p.script = (kind, encoder) => (encoder === 'h264_nvenc' ? { reason: 'failed', played: 0, afterMs: 100, error: SAID } : { afterMs: 600 });
p.stop('skip');
check('when it will not start for the standby picture, Automatic goes on to the next that works', await until(() => lastPlay().kind === 'standby' && lastPlay().encoder === 'h264_qsv', 25000), lastPlay());
check('and the log has the reason ffmpeg gave', logs.some((l) => /standby failed: .*No capable devices found/.test(l)), logs.filter((l) => /standby failed/.test(l)));
ready = true;
p.script = () => ({ afterMs: 600 });

// ---- none works ----
works = [];
engine.restart();
check('with no graphics encoder that works it is the processor', await until(() => engine.status.encoder.name === 'libx264' && lastPlay().encoder === 'libx264', 30000), [engine.status.encoder, lastPlay()]);
works = ['h264_nvenc', 'h264_qsv'];

// ---- Enhanced Broadcasting is told the encoder that was found, not the word "auto" ----
set({ enhanced: 'on' });
check('Twitch is asked with the encoder that was found', await until(() => planned.length >= 1 && planned[planned.length - 1] === 'h264_nvenc', 30000), planned);
set({ enhanced: 'off' });
await until(() => p.started.length && p.started[p.started.length - 1].tracks === 1 && p.pusher, 25000);

// ---- a choice made by hand is left alone ----
const asked = trials.length;
set({ encoder: 'libx264' });
check('an encoder chosen by hand is used as it is', await until(() => lastPlay().encoder === 'libx264' && engine.status.encoder === null, 25000), [lastPlay(), engine.status.encoder]);
check('and nothing is tried for it', trials.length === asked, trials.slice(asked));

// ---- chosen by hand, and it will not start for the standby picture ----
const saidBefore = logs.filter((l) => l.startsWith('standby failed')).length;
ready = false;
p.script = () => ({ reason: 'failed', played: 0, afterMs: 100, error: SAID });
set({ encoder: 'h264_nvenc' });
p.stop('skip');
check('one chosen by hand that will not start for the standby picture is said on the page', await until(() => /NVIDIA graphics card would not start, so nothing is going out/.test(engine.status.note), 25000), engine.status.note);
await sleep(11000);
check('the log says it once, not every five seconds', logs.filter((l) => l.startsWith('standby failed')).length === saidBefore + 1, logs.filter((l) => l.startsWith('standby failed')).length - saidBefore);
check('and nothing is tried for it either', trials.length === asked, trials.slice(asked));
ready = true;
p.script = () => ({ afterMs: 600 });
set({ encoder: 'libx264' });
check('the page stops saying so once something plays', await until(() => lastPlay().kind === 'video' && engine.status.note === '', 25000), engine.status.note);

// ---- a service with no picker (nothing to try with) ----
set({ streaming: false });
await until(() => !p.pusher && engine.status.state === 'off', 10000);
await engine.close();
const bare = createEngine({ store, player: p, library, twitch, log });
set({ encoder: 'auto', streaming: true });
bare.start();
const n = p.played.length;
await until(() => p.played.length > n, 10000);
check('without a picker Automatic is the processor', lastPlay().encoder === 'libx264', lastPlay());
set({ streaming: false });
await bare.close();

rmSync(dir, { recursive: true, force: true });
console.log(failed ? `${failed} FAILED` : 'ENCODER SIM OK');
process.exit(failed ? 1 : 0);
