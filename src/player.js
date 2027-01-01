// Runs the ffmpeg processes: one pusher for the broadcast, one feeder per video.
import { spawn as realSpawn } from 'node:child_process';
import { feederArgs, standbyArgs, pusherArgs, parseProbe, parseProgress, withoutKey, gpuFits, errorText } from './lib/ffargs.js';
import { gpuVerdict, fellBehind, GPU_STRIKES, SLOW_WINDOW_MS } from './lib/gpu-try.js';
import { streamFrom } from './fragmented.js';
import { gateStream } from './lib/ts-gate.js';

const STALL_MS = 45000; // a feeder that writes nothing for this long is taken as stuck
const GPU_START_MS = 12000; // one on the graphics chip that has written nothing at all by now is given up on

// `spawn` is only ever handed in by the tests, which stand in for ffmpeg.
// `watchMs` (how often a feeder is looked at) and `slowWindowMs` are shortened by the tests.
// chipChain: whether this machine can make the picture on the graphics chip at all. The
// chain is VAAPI into Quick Sync, which is Linux; on Windows Quick Sync only encodes.
export function createPlayer({ ffmpeg, log, getKey = () => '', spawn = realSpawn, watchMs = 5000, slowWindowMs = SLOW_WINDOW_MS, chipChain = process.platform === 'linux' }) {
  let pusher = null;   // { child, startedAt, exited: Promise }
  let feeder = null;   // { child, stop(reason) }
  const taps = new Set(); // functions handed every piece of the stream, for the local preview
  // Never in the log: the stream key, and with Enhanced Broadcasting the key Twitch gave for
  // the broadcast that is on.
  let secrets = [];
  const clean = (text) => secrets.reduce((out, secret) => withoutKey(out, secret), withoutKey(text, getKey()));
  // What has gone to the pusher, for the bitrate and for whether the video is being made as
  // fast as it plays: bytes in all, and for the video that is on how far ffmpeg has written.
  const meter = { bytes: 0, feeder: 0, outSec: 0, fps: null, drop: 0, gpu: false };
  let feeders = 0;
  // The graphics chip refusing video after video is not tried for ever: after a few in a row
  // every video is made the software way until the service starts again or the setting is
  // switched off and on.
  let gpuStrikes = 0;
  let gpuSlow = false;   // a video on the chip fell behind: the chip is not used again this run

  function lines(stream, onLine) {
    let rest = '';
    stream.setEncoding('utf8');
    stream.on('data', (chunk) => {
      const parts = (rest + chunk).split(/\r?\n/);
      rest = parts.pop();
      for (const line of parts) if (line.trim()) onLine(line);
    });
  }

  // Length, and whether the file has sound, read from what ffmpeg says about it.
  function probe(file) {
    return new Promise((resolve) => {
      const child = spawn(ffmpeg, ['-hide_banner', '-nostdin', '-i', file], { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true });
      let text = '';
      child.stderr.on('data', (d) => { text += d; });
      child.on('error', () => resolve(parseProbe('')));
      child.on('close', () => resolve(parseProbe(text)));
    });
  }

  // tracks: how many video streams each feeder will write (several with Enhanced Broadcasting).
  // hide: more text that must never reach the log.
  function startPusher(target, { tracks = 1, hide = [] } = {}) {
    if (pusher) return pusher;
    secrets = hide.filter(Boolean);
    const child = spawn(ffmpeg, pusherArgs(target, { tracks }), { stdio: ['pipe', 'ignore', 'pipe'], windowsHide: true });
    const mine = { child, startedAt: Date.now(), target, tracks, exitCode: null };
    mine.exited = new Promise((resolve) => {
      child.on('error', (err) => { log(`pusher could not start: ${clean(err.message)}`); resolve(); });
      child.on('close', (code) => { mine.exitCode = code; resolve(); });
    });
    child.stdin.on('error', () => {}); // a closed pipe is reported by the exit
    lines(child.stderr, (line) => {
      // ffmpeg notes every join between two videos; those are expected.
      // So is its remark that few programs read a stream with several pictures in it.
      if (/timestamp discontinuity|Continuity check failed|non.monoton|Packet corrupt|PES packet size mismatch|more than one video stream|DTS \d+ < \d+ out of order|Last message repeated/i.test(line)) return;
      log(`pusher: ${clean(line)}`);
    });
    mine.exited.then(() => {
      if (pusher === mine) pusher = null;
      if (feeder) feeder.stop('pusher');
    });
    pusher = mine;
    return mine;
  }

  // Ends the broadcast the tidy way: the pusher sees the end of its input, tells Twitch the
  // stream is over and exits. Killed only if it will not go.
  async function stopPusher() {
    const mine = pusher;
    if (!mine) return;
    if (feeder) feeder.stop('pusher');
    try { mine.child.stdin.end(); } catch { /* already closed */ }
    const timer = setTimeout(() => { try { mine.child.kill(); } catch { /* gone */ } }, 10000);
    await mine.exited;
    clearTimeout(timer);
    if (pusher === mine) pusher = null;
  }

  // Plays one thing into the pusher. Resolves with why it stopped and how far it got:
  //   ended     it played to its end
  //   stopped   stop() was called; the reason given is passed on (skip, cut, restart)
  //   pusher    the broadcast went down under it
  //   failed    ffmpeg gave up on the file
  // `input` is a stream to hand ffmpeg as the file, for the one kind it cannot seek in itself.
  function play(args, { startSec = 0, onProgress, input = null, gpu = false } = {}) {
    return new Promise((resolve) => {
      const out = pusher;
      if (!out) {
        if (input) input.destroy();
        return resolve({ reason: 'pusher', position: startSec });
      }
      const child = spawn(ffmpeg, args, { stdio: [input ? 'pipe' : 'ignore', 'pipe', 'pipe'], windowsHide: true });
      let position = startSec;
      feeders += 1;
      const no = feeders;
      Object.assign(meter, { feeder: no, outSec: 0, fps: null, drop: 0, gpu });
      let stopReason = '';
      let lastData = Date.now();
      let wrote = false;
      const began = Date.now();
      let outSec = 0;
      const marks = [];   // where the video had got to at each look, for whether the chip keeps up
      const errors = [];
      let done = false;
      const gate = gateStream({ video: out.tracks || 1 });
      gate.on('error', () => {}); // nothing is written to it once its video is over

      const finish = (reason) => {
        if (done) return;
        done = true;
        clearInterval(watch);
        if (input) input.destroy();
        if (feeder === mine) feeder = null;
        if (meter.feeder === no) { meter.feeder = 0; meter.gpu = false; }
        // The last of this video is through the gate before the next one is started. With
        // the pusher gone there is nowhere for it to go and nothing to wait for.
        let gone = false;
        const letGo = () => {
          if (gone) return;
          gone = true;
          clearTimeout(timer);
          gate.unpipe(out.child.stdin);
          resolve({ reason, position, error: errorText(errors) });
        };
        const timer = setTimeout(letGo, 1000);
        if (pusher !== out || gate.destroyed) return letGo();
        gate.once('close', letGo);
        gate.end();
      };
      const mine = {
        child,
        stop(reason) {
          stopReason = stopReason || reason || 'stopped';
          try { child.kill(); } catch { /* gone */ }
        },
      };
      feeder = mine;
      if (input) {
        child.stdin.on('error', () => {}); // ffmpeg going away is reported by its exit
        input.on('error', (err) => { errors.push(clean(`reading the file: ${err.message}`)); mine.stop('unreadable'); });
        input.pipe(child.stdin);
      }

      child.stdout.on('data', (chunk) => {
        wrote = true;
        lastData = Date.now();
        meter.bytes += chunk.length;
        for (const tap of taps) { try { tap(chunk); } catch { /* a viewer that went away */ } }
      });
      // Through the gate that puts each video's first moments in the order the pusher joins
      // cleanly (lib/ts-gate.js); after those it is a plain pipe.
      child.stdout.pipe(gate).pipe(out.child.stdin, { end: false });
      lines(child.stderr, (line) => {
        const sec = parseProgress(line);
        if (sec != null) {
          position = startSec + sec;
          outSec = sec;
          if (meter.feeder === no) meter.outSec = sec;
          if (onProgress) onProgress(position);
        } else if (/^[a-z_0-9]+=/.test(line)) {
          const m = /^(fps|drop_frames)=\s*([\d.]+)/.exec(line);
          if (m && meter.feeder === no) meter[m[1] === 'fps' ? 'fps' : 'drop'] = Number(m[2]);
        } else {
          errors.push(clean(line));
          if (errors.length > 80) errors.splice(0, 40); // a long video with a bad file can say a great deal
        }
      });
      const watch = setInterval(() => {
        if (Date.now() - lastData > STALL_MS) {
          errors.push('no output for 45 seconds');
          mine.stop('stalled');
        } else if (gpu && !wrote && Date.now() - began > GPU_START_MS) {
          errors.push('the graphics chip wrote nothing in its first 12 seconds');
          mine.stop('stalled');
        } else if (gpu && wrote) {
          marks.push({ at: Date.now(), sec: outSec });
          while (marks.length > 2 && Date.now() - marks[1].at > slowWindowMs) marks.shift();
          if (fellBehind(marks, slowWindowMs)) {
            errors.push('the graphics chip fell behind: the video was being made slower than it plays');
            mine.stop('slow');
          }
        }
      }, watchMs);
      child.on('error', (err) => { errors.push(clean(err.message)); finish('failed'); });
      child.on('close', (code) => {
        if (stopReason === 'pusher') return finish('pusher');
        if (stopReason === 'stalled' || stopReason === 'unreadable') return finish('failed');
        if (stopReason) return finish(stopReason);
        finish(code === 0 ? 'ended' : 'failed');
      });
    });
  }

  return {
    probe,
    startPusher,
    stopPusher,
    // A recording stored in pieces is handed over from the piece that holds the moment asked
    // for; ffmpeg would read everything before it to get there.
    // opts.fadeSec fades the video in from black and, when opts.duration is the measured
    // length of the file, out to black at its end.
    //
    // With Quick Sync as the encoder the picture is made on the graphics chip too when the
    // file allows it (gpuFits). A try that gets nowhere is played again at once the software
    // way, so the chip refusing a file costs a second and never the video.
    playFile: async (settings, file, opts = {}) => {
      const fade = (from) => (opts.fadeSec > 0 ? { sec: opts.fadeSec, end: opts.duration > 0 ? opts.duration - from : null } : null);
      const once = async (gpu, at = opts.startSec || 0) => {
        if (!opts.pieces) {
          return { start: at, r: await play(feederArgs(settings, file, { ...opts, startSec: at, fade: fade(Math.floor(at)), gpu }), { ...opts, startSec: at, gpu }) };
        }
        let from;
        try {
          from = await streamFrom(file, opts.pieces, at);
        } catch (e) {
          return { start: at, r: { reason: 'failed', position: at, error: clean(`reading the file: ${e.message}`) }, unread: true };
        }
        return { start: from.time, r: await play(feederArgs(settings, 'pipe:0', { hasAudio: opts.hasAudio, overlay: opts.overlay, fade: fade(from.time), gpu }), { ...opts, startSec: from.time, input: from.stream, gpu }) };
      };
      const wanted = chipChain && settings.encoder === 'h264_qsv' && settings.gpuPicture !== false;
      if (!wanted) { gpuStrikes = 0; gpuSlow = false; }
      if (!wanted || gpuSlow || gpuStrikes >= GPU_STRIKES || !gpuFits(settings, await probe(file))) return (await once(false)).r;
      const first = await once(true);
      if (first.unread) return first.r;
      // Too slow to watch is not the file's fault and will not be different for the next one:
      // this video carries on the software way from where it was, and so does every one after.
      if (first.r.reason === 'slow') {
        gpuSlow = true;
        log('the graphics chip fell behind on this video; it carries on the software way, and so does every video after it until the service starts again');
        return (await once(false, Math.max(0, first.r.position - 2))).r;
      }
      const verdict = gpuVerdict({ reason: first.r.reason, played: first.r.position - first.start, left: opts.duration > 0 ? opts.duration - first.start : null });
      if (verdict === 'worked') gpuStrikes = 0;
      if (verdict !== 'again') return first.r;
      gpuStrikes += 1;
      log(`the graphics chip would not make this video's picture (${first.r.error || first.r.reason}); playing it the software way`);
      if (gpuStrikes >= GPU_STRIKES) log(`that is ${GPU_STRIKES} videos in a row: the picture is made the software way from here on, until the service starts again`);
      return (await once(false)).r;
    },
    playStandby: (settings, opts = {}) => play(standbyArgs(settings, opts), opts),
    stop: (reason) => { if (feeder) feeder.stop(reason); },
    // The stream as it is fed to the pusher (MPEG-TS). Returns the function that stops it.
    tap: (fn) => { taps.add(fn); return () => taps.delete(fn); },
    stats: () => ({ at: Date.now(), ...meter, gpuGaveUp: gpuSlow ? 'slow' : gpuStrikes >= GPU_STRIKES ? 'refused' : '' }),
    get pusher() { return pusher; },
    get playing() { return !!feeder; },
  };
}
