// Tries the real pipeline without going live: makes three small clips that differ in size,
// frame rate and sound, plays them back to back with a standby in between and a skip, and
// then a recording stored in pieces from its middle, and checks that what came out is one
// unbroken stream of the expected length.
//   node scripts/smoke.mjs [folder for the work files]
import { spawnSync } from 'node:child_process';
import { mkdirSync, existsSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { createPlayer } from '../src/player.js';
import { parseProbe } from '../src/lib/ffargs.js';
import { findFfmpeg } from '../src/tools.js';
import { readFragmented } from '../src/fragmented.js';

const ffmpeg = await findFfmpeg();
const dir = resolve(process.argv[2] || join(tmpdir(), 'rerun247-smoke'));
mkdirSync(dir, { recursive: true });
const run = (args) => spawnSync(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-y', ...args], { encoding: 'utf8' });

const clips = [
  { file: join(dir, 'a.mp4'), args: ['-f', 'lavfi', '-i', 'testsrc2=s=1280x720:r=30', '-f', 'lavfi', '-i', 'sine=f=440:r=44100', '-t', '6', '-c:v', 'libx264', '-preset', 'ultrafast', '-c:a', 'aac'] },
  { file: join(dir, 'b.mp4'), args: ['-f', 'lavfi', '-i', 'smptebars=s=1920x1080:r=60', '-t', '5', '-c:v', 'libx264', '-preset', 'ultrafast'] }, // no sound
  // Stored in pieces of half a second with no index, as a Twitch recording is.
  { file: join(dir, 'd.mp4'), args: ['-f', 'lavfi', '-i', 'testsrc2=s=1280x720:r=30', '-f', 'lavfi', '-i', 'sine=f=660:r=48000', '-t', '10', '-c:v', 'libx264', '-preset', 'ultrafast', '-g', '15', '-c:a', 'aac', '-movflags', '+frag_keyframe+empty_moov+default_base_moof', '-frag_duration', '500000'] },
  { file: join(dir, 'c.mkv'), args: ['-f', 'lavfi', '-i', 'testsrc=s=640x480:r=25', '-f', 'lavfi', '-i', 'sine=f=880:r=48000', '-t', '8', '-c:v', 'libx264', '-preset', 'ultrafast', '-c:a', 'aac'] }, // 4:3
];
for (const c of clips) {
  if (!existsSync(c.file)) {
    const r = run([...c.args, c.file]);
    if (r.status !== 0) throw new Error(`could not make ${c.file}: ${r.stderr}`);
  }
}

const settings = { width: 1280, height: 720, fps: 30, videoBitrateK: 2500, audioBitrateK: 128, encoder: 'libx264', preset: 'ultrafast' };
const out = join(dir, 'out.flv');
const notes = [];
const player = createPlayer({ ffmpeg, log: (m) => notes.push(m) });

const results = [];
const started = Date.now();
player.startPusher(out);
for (const c of [clips[0], clips[1]]) {
  const info = await player.probe(c.file);
  results.push(await player.playFile(settings, c.file, { hasAudio: info.hasAudio }));
}
results.push(await player.playStandby(settings, { seconds: 3 }));
const third = player.playFile(settings, clips[3].file, { startSec: 2 });
setTimeout(() => player.stop('skip'), 3000); // a skip part way through
results.push(await third);
results.push(await player.playFile(settings, clips[0].file, {}));
const pieces = await readFragmented(clips[2].file);
const notPieces = await readFragmented(clips[0].file);
const fromPieces = pieces ? await player.playFile(settings, clips[2].file, { startSec: 6, pieces }) : { reason: 'not read as pieces' };
results.push(fromPieces);
await player.stopPusher();
const took = (Date.now() - started) / 1000;

const probe = parseProbe(spawnSync(ffmpeg, ['-hide_banner', '-i', out], { encoding: 'utf8' }).stderr);
const decode = spawnSync(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-i', out, '-f', 'null', '-'], { encoding: 'utf8' });
// Every packet's time in order, to find a gap or a step backwards at a join.
const packets = spawnSync(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-i', out, '-map', '0:v:0', '-c', 'copy', '-f', 'framecrc', '-'], { encoding: 'utf8', maxBuffer: 64e6 }).stdout
  .split('\n').filter((l) => /^\d/.test(l)).map((l) => Number(l.split(',')[1]));
let worstGap = 0;
let backwards = 0;
for (let i = 1; i < packets.length; i += 1) {
  const step = packets[i] - packets[i - 1];
  if (step < 0) backwards += 1;
  worstGap = Math.max(worstGap, step);
}

// What the decoder complained about. A join between two videos is noted as a timestamp
// that does not climb, which is expected; when ffmpeg prints that twice in a row the second
// arrives as "Last message repeated", which belongs to the line before it.
function decodeErrors(text) {
  let expectedLine = false;
  return text.split('\n').map((l) => l.trim()).filter(Boolean).filter((l) => {
    if (/^Last message repeated/.test(l)) return !expectedLine;
    expectedLine = /non monotonically increasing dts to muxer/.test(l);
    return !expectedLine;
  });
}

const expected = 6 + 5 + 3 + 3 + 6 + 4; // the skip leaves about 3 seconds of the third clip; the last starts 6 seconds into 10
const report = {
  reasons: results.map((r) => r.reason),
  errors: results.map((r) => r.error).filter(Boolean),
  outputSeconds: probe.duration,
  pieces: pieces && { duration: Math.round(pieces.duration * 10) / 10, start: pieces.start, startedAt: fromPieces.position != null ? Math.round((fromPieces.position - 4) * 10) / 10 : null },
  expectedSeconds: expected,
  wallSeconds: Math.round(took * 10) / 10,
  size: `${probe.width}x${probe.height}`,
  hasAudio: probe.hasAudio,
  videoPackets: packets.length,
  dtsStepsBackwards: backwards,
  worstDtsGapMs: worstGap,
  decodeErrors: decodeErrors(decode.stderr).slice(0, 5),
  bytes: existsSync(out) ? statSync(out).size : 0, // none when the sending half never started
  notes: notes.slice(0, 30),
};
console.log(JSON.stringify(report, null, 2));
const ok = report.reasons.join() === 'ended,ended,ended,skip,ended,ended'
  && pieces && Math.abs(pieces.duration - 10) < 0.6 && notPieces === null
  && Math.abs(probe.duration - expected) < 2.5
  && backwards === 0 && worstGap < 500 && probe.hasAudio && report.decodeErrors.length === 0
  && probe.width === 1280;
console.log(ok ? 'SMOKE OK' : 'SMOKE FAILED');
process.exit(ok ? 0 : 1);
