// Tries the real pipeline with several qualities at once, as Enhanced Broadcasting sends them,
// without going live: clips of different sizes and rates are played back to back with a
// standby and a skip, into a file, and every quality in it is checked to be one unbroken
// stream of the expected length and size.
//   node scripts/smoke-tracks.mjs [folder for the work files] [B-frames, 0 to 3]
// It needs an ffmpeg that writes several video streams into one FLV (the Windows app's own
// 9.1 does; 6.1, which npm fetches, does not): set FFMPEG_PATH to one.
import { spawnSync } from 'node:child_process';
import { mkdirSync, existsSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { createPlayer } from '../src/player.js';
import { findFfmpeg } from '../src/tools.js';

const ffmpeg = await findFfmpeg();
const dir = resolve(process.argv[2] || join(tmpdir(), 'rerun247-smoke-tracks'));
const bf = Math.min(3, Math.max(0, Number(process.argv[3] ?? 2) || 0));
mkdirSync(dir, { recursive: true });
const run = (args, more = {}) => spawnSync(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-y', ...args], { encoding: 'utf8', ...more });

const clips = [
  { file: join(dir, 'a.mp4'), args: ['-f', 'lavfi', '-i', 'testsrc2=s=1280x720:r=30', '-f', 'lavfi', '-i', 'sine=f=440:r=44100', '-t', '6', '-c:v', 'libx264', '-preset', 'ultrafast', '-c:a', 'aac'] },
  { file: join(dir, 'b.mp4'), args: ['-f', 'lavfi', '-i', 'smptebars=s=1920x1080:r=60', '-t', '5', '-c:v', 'libx264', '-preset', 'ultrafast'] }, // no sound
  { file: join(dir, 'c.mkv'), args: ['-f', 'lavfi', '-i', 'testsrc=s=640x480:r=25', '-f', 'lavfi', '-i', 'sine=f=880:r=48000', '-t', '8', '-c:v', 'libx264', '-preset', 'ultrafast', '-c:a', 'aac'] }, // 4:3
];
for (const c of clips) {
  if (!existsSync(c.file)) {
    const r = run([...c.args, c.file]);
    if (r.status !== 0) throw new Error(`could not make ${c.file}: ${r.stderr}`);
  }
}

// Three qualities of a 720p60 stream, as lib/enhanced.js would hand them over.
const track = (width, height, fps, bitrateK, profile) => ({ encoder: 'libx264', width, height, fps, fpsText: String(fps), bitrateK, bf, keyintSec: 2, profile, preset: 'ultrafast', lookahead: false, aq: false, tune: '', multipass: '' });
const tracks = [track(1280, 720, 60, 2500, 'high'), track(852, 480, 30, 1000, 'high'), track(640, 360, 30, 500, 'main')];
const settings = { width: 1280, height: 720, fps: 60, videoBitrateK: 2500, audioBitrateK: 128, encoder: 'libx264', preset: 'ultrafast', tracks };
const out = join(dir, `out-bf${bf}.flv`);
const notes = [];
const player = createPlayer({ ffmpeg, log: (m) => notes.push(m) });

const results = [];
player.startPusher(out, { tracks: tracks.length });
for (const c of [clips[0], clips[1]]) {
  const info = await player.probe(c.file);
  results.push(await player.playFile(settings, c.file, { hasAudio: info.hasAudio, fadeSec: 1, duration: info.duration }));
}
results.push(await player.playStandby(settings, { seconds: 3 }));
const third = player.playFile(settings, clips[2].file, { startSec: 2 });
setTimeout(() => player.stop('skip'), 3000); // a skip part way through
results.push(await third);
results.push(await player.playFile(settings, clips[0].file, {}));
await player.stopPusher();

if (notes.some((n) => /at most one video stream/i.test(n)) || !existsSync(out) || statSync(out).size === 0) {
  console.log(notes.slice(0, 5).join('\n'));
  console.log('This ffmpeg cannot write several video streams into one FLV. Set FFMPEG_PATH to a newer one (9.1 does).');
  process.exit(2);
}

const about = spawnSync(ffmpeg, ['-hide_banner', '-i', out], { encoding: 'utf8' }).stderr;
const sizes = [...about.matchAll(/Stream #0:\d+.*Video: h264.*?, (\d+)x(\d+)/g)].map((m) => `${m[1]}x${m[2]}`);
const expected = 6 + 5 + 3 + 3 + 6;
const lines = [];
let ok = results.map((r) => r.reason).join() === 'ended,ended,ended,skip,ended'
  && sizes.join() === tracks.map((t) => `${t.width}x${t.height}`).join() && /Audio: aac/.test(about);
for (const m of [...tracks.map((_, i) => `v:${i}`), 'a:0']) {
  // Every packet's time in order, to find a gap or a step backwards at a join.
  const t = run(['-i', out, '-map', `0:${m}`, '-c', 'copy', '-f', 'framecrc', '-'], { maxBuffer: 64e6 }).stdout
    .split('\n').filter((l) => /^\d/.test(l)).map((l) => Number(l.split(',')[1]));
  let worst = 0;
  let backwards = 0;
  for (let i = 1; i < t.length; i += 1) { const step = t[i] - t[i - 1]; if (step < 0) backwards += 1; worst = Math.max(worst, step); }
  const seconds = t.length ? t[t.length - 1] / 1000 : 0;
  lines.push({ stream: m, packets: t.length, seconds: Math.round(seconds * 10) / 10, worstGapMs: worst, backwards });
  if (backwards || worst > 500 || Math.abs(seconds - expected) > 2.5) ok = false;
}
const decode = run(['-i', out, '-map', '0:v', '-map', '0:a', '-f', 'null', '-']).stderr
  .split('\n').map((l) => l.trim()).filter((l) => l && !/non monotonically increasing dts|Last message repeated/.test(l));
if (decode.length) ok = false;

console.log(JSON.stringify({ bFrames: bf, reasons: results.map((r) => r.reason), errors: results.map((r) => r.error).filter(Boolean), sizes, expectedSeconds: expected, streams: lines, decodeErrors: decode.slice(0, 5), notes: notes.slice(0, 20) }, null, 2));
console.log(ok ? 'SMOKE OK' : 'SMOKE FAILED');
process.exit(ok ? 0 : 1);
