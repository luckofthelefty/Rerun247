// The Encoder setting's "Automatic": tries this machine's graphics encoders with ffmpeg and
// remembers which one works. The rules are in lib/encoder-pick.js.
import { spawn } from 'node:child_process';
import { trialArgs } from './lib/ffargs.js';
import { SOFTWARE, candidates, trialKey, chosen, toTry, whyNot, pickedLine, encoderName } from './lib/encoder-pick.js';

const TRIAL_MS = 15000;

// Runs one trial. Resolves { ok, error, missing }; missing means ffmpeg itself did not start.
function realRun(ffmpeg, args) {
  return new Promise((resolve) => {
    let text = '';
    let done = false;
    const end = (r) => { if (!done) { done = true; clearTimeout(timer); resolve(r); } };
    let child;
    try {
      child = spawn(ffmpeg, args, { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true });
    } catch (e) {
      return void resolve({ ok: false, error: e.message, missing: true });
    }
    const timer = setTimeout(() => { try { child.kill(); } catch { /* gone already */ } end({ ok: false, error: 'it did not answer in time' }); }, TRIAL_MS);
    child.stderr.on('data', (d) => { if (text.length < 8000) text += d; });
    child.on('error', (e) => end({ ok: false, error: e.message, missing: true }));
    child.on('close', (code) => end({ ok: code === 0, error: code === 0 ? '' : text }));
  });
}

export function createEncoderPick({ ffmpeg, log = () => {}, platform = process.platform, run = realRun }) {
  const order = candidates(platform);
  let key = '';
  let tried = [];          // [{ encoder, ok, why }] for the picture in `key`
  const aside = new Set(); // passed its trial and then would not start for a real video

  // The encoder for these settings. Trials already made for the same picture are not made
  // again unless `fresh`, which also takes back everything set aside.
  async function pick(settings, { fresh = false } = {}) {
    const k = trialKey(settings);
    if (fresh || k !== key) { tried = []; aside.clear(); }
    key = k;
    const left = toTry(order, tried, aside);
    if (!left.length) return chosen(tried, aside);
    let missing = false;
    for (const encoder of left) {
      const r = await run(ffmpeg, trialArgs({ ...settings, encoder }));
      if (r.missing) { missing = true; break; }
      tried.push({ encoder, ok: !!r.ok, why: r.ok ? '' : whyNot(r.error) });
      if (r.ok) break;
    }
    // Without ffmpeg nothing was learned: it is asked again next time.
    if (missing) { key = ''; return SOFTWARE; }
    const encoder = chosen(tried, aside);
    log(pickedLine(tried, encoder));
    return encoder;
  }

  return {
    pick,
    // A real video would not start with it: the next one in line is used from here on.
    setAside(encoder) {
      if (encoder && encoder !== SOFTWARE) { aside.add(encoder); log(`encoder: ${encoderName(encoder)} would not start for a video, so Automatic leaves it alone`); }
    },
    get tried() { return tried.map((t) => ({ ...t, aside: aside.has(t.encoder) })); },
  };
}
