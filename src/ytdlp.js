// Everything asked of yt-dlp: what a channel or playlist holds, one video's details, and
// the download itself.
import { spawn } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { dirname, isAbsolute, join } from 'node:path';
import { readListing, readPlaylists, readInfo, channelBase } from './lib/listing.js';
import { readUpdate, staleCopy, updateLine } from './lib/ytdlp-update.js';
import { readProgress } from './lib/download-text.js';

const words = (text) => String(text || '').split(/\s+/).filter(Boolean);

export function createYtdlp({ bin: firstBin, ffmpeg, getSettings, log }) {
  let bin = firstBin;
  let known = '';   // its version when it last answered; empty while it is not installed
  let stale = null; // { version, latest, why } while this copy is behind and cannot update itself
  function common() {
    const s = getSettings();
    return [
      '--no-warnings', '--no-update',
      ...(isAbsolute(ffmpeg) ? ['--ffmpeg-location', dirname(ffmpeg)] : []),
      ...(s.cookiesFile ? ['--cookies', s.cookiesFile] : []),
      ...(process.env.YTDLP_JS_RUNTIME ? ['--js-runtimes', `node:${process.env.YTDLP_JS_RUNTIME}`] : []),
      ...words(process.env.YTDLP_ARGS), ...words(s.ytdlpArgs),
    ];
  }

  // Ends a yt-dlp that was started here, with whatever it started itself. The Windows
  // yt-dlp.exe unpacks itself and runs as a second process, which outlives the first when
  // only that one is ended.
  function endTree(child) {
    if (!child || child.exitCode != null) return;
    try {
      if (process.platform === 'win32' && child.pid) spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true }).on('error', () => child.kill());
      else child.kill();
    } catch { /* gone */ }
  }

  function run(args, { onLine, timeoutMs = 180000, onStart } = {}) {
    return new Promise((resolve) => {
      const child = spawn(bin, args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
      if (onStart) onStart(child);
      let out = '';
      let err = '';
      let rest = '';
      const timer = timeoutMs ? setTimeout(() => { err += '\ntimed out'; child.kill(); }, timeoutMs) : null;
      // A download prints its progress on stdout beside the video's details; the progress
      // lines go to onLine and are not kept.
      let outRest = '';
      child.stdout.on('data', (d) => {
        if (!onLine) { out += d; return; }
        const parts = (outRest + d).split(/\r?\n/);
        outRest = parts.pop();
        for (const line of parts) { if (/^PCT\b/.test(line)) onLine(line); else out += `${line}\n`; }
      });
      child.stderr.on('data', (d) => {
        const parts = (rest + d).split(/\r?\n/);
        rest = parts.pop();
        for (const line of parts) { if (onLine) onLine(line); else err += `${line}\n`; }
      });
      child.on('error', (e) => { clearTimeout(timer); resolve({ code: -1, out, err: e.code === 'ENOENT' ? 'yt-dlp is not installed. It can be added on the Sources tab.' : e.message }); });
      child.on('close', (code) => { clearTimeout(timer); resolve({ code, out: out + outRest, err: err + rest }); });
    });
  }

  const lastLine = (text) => String(text || '').trim().split('\n').filter(Boolean).pop() || 'yt-dlp gave no reason';

  async function json(args, opts) {
    const r = await run([...common(), ...args], opts);
    if (r.code !== 0) throw new Error(lastLine(r.err));
    return JSON.parse(r.out);
  }

  const flat = (url) => json(['--flat-playlist', '-J', '--extractor-args', 'youtubetab:approximate_date', url], { timeoutMs: 600000 });

  // A channel is read tab by tab (Videos, Live) so its Shorts are never fetched.
  async function list(url) {
    const base = channelBase(url);
    if (!base) return readListing(await flat(url));
    const got = { title: '', channel: '', videos: [] };
    let failure = null;
    for (const tab of ['videos', 'streams']) {
      try {
        const part = readListing(await flat(`${base}/${tab}`));
        got.title = got.title || part.channel || part.title.replace(/ - (Videos|Live)$/, '');
        const have = new Set(got.videos.map((v) => v.key));
        got.videos.push(...part.videos.filter((v) => !have.has(v.key)));
      } catch (e) {
        failure = e; // a channel without one of the tabs is normal
      }
    }
    if (!got.videos.length && failure) throw failure;
    return got;
  }

  async function playlists(url) {
    const base = channelBase(url);
    if (!base) throw new Error('That is not a channel address.');
    return readPlaylists(await flat(`${base}/playlists`));
  }

  const info = async (url) => readInfo(await json(['-J', '--no-playlist', url]));

  // The download that is running, so that it and no other yt-dlp can be stopped.
  let fetching = null;
  function stopDownload() {
    if (!fetching) return false;
    fetching.stopped = true;
    endTree(fetching.child);
    return true;
  }

  // Downloads one video, no taller than the stream, as H.264 when the site has it so it is
  // cheap to play. Answers with the file and the video's full details.
  // YouTube has nothing sharper to ask for (looked into 2026-12-29, when the picture was found
  // soft): a 1080p VOD is about 3 Mbit/s there in H.264 and 1.4 to 1.9 in VP9, which looks the
  // same and on older videos stops at 360p; the larger rates its m3u8 formats list are labels
  // on those same files. The stream's own encode keeps 99.3% of what the file has (SSIM).
  async function download(url, dir, name, height, onPercent) {
    const h = Math.max(360, Number(height) || 1080);
    const format = `bv*[vcodec^=avc1][height<=${h}]+ba[acodec^=mp4a]/bv*[height<=${h}]+ba/b[height<=${h}]/b`;
    let lastError = '';
    // The picture and the sound come as two files, each counted from 0 to 100. The picture
    // is nearly all of it, so the two are shown as one number.
    let part = 0;
    let last = 0;
    fetching = { child: null, stopped: false };
    const mine = fetching;
    const r = await run([
      ...common(), '-f', format, '--merge-output-format', 'mp4', '--no-playlist', '--no-mtime',
      '-N', '4', '--retries', '5', '--fragment-retries', '10',
      '--no-simulate', '--dump-json', '--progress', '--newline',
      '--progress-template', 'download:PCT %(progress._percent_str)s SPD %(progress.speed)s ETA %(progress.eta)s',
      '-o', join(dir, `${name}.%(ext)s`), url,
    ], {
      timeoutMs: 0,
      onStart: (child) => { mine.child = child; if (mine.stopped) endTree(child); },
      onLine: (line) => {
        const m = readProgress(line);
        if (m) {
          const pct = m.percent;
          if (pct < last - 50) part += 1;
          last = pct;
          // The time left is the picture's own; the sound after it takes moments.
          onPercent(part === 0 ? pct * 0.97 : Math.min(100, 97 + pct * 0.03), { speed: m.speed, eta: part === 0 ? m.eta : null });
        }
        else if (/ERROR/.test(line)) { lastError = line.replace(/^ERROR:\s*/, '').slice(0, 300); log(`yt-dlp: ${lastError}`); }
      },
    });
    if (fetching === mine) fetching = null;
    // Stopped on purpose (stopDownload): not the video's fault, and what came down is kept.
    if (mine.stopped) throw Object.assign(new Error('the download was stopped'), { stopped: true });
    if (r.code !== 0) throw new Error(lastError || `yt-dlp stopped with code ${r.code}`);
    const files = readdirSync(dir).filter((f) => f.startsWith(`${name}.`) && !/\.(part|ytdl|tmp)$/.test(f) && !/\.f\d+\./.test(f));
    const file = files.find((f) => f.endsWith('.mp4')) || files[0];
    if (!file) throw new Error('yt-dlp finished but left no file');
    let details = null;
    try { details = readInfo(JSON.parse(r.out.split('\n').find((line) => line.startsWith('{')))); } catch { /* the file is what matters */ }
    return { file: join(dir, file), info: details };
  }

  // YouTube changes often and an old yt-dlp stops working, so it is kept current. A copy
  // that will not update itself and is behind is remembered as stale: the installer then
  // fetches one that does (ytdlp-install.js keepCurrent).
  async function update() {
    if (!known) return null;
    const r = await run(['-U'], { timeoutMs: 120000 });
    const read = readUpdate(`${r.out}\n${r.err}`);
    log(`yt-dlp update: ${updateLine(read, lastLine(r.out || r.err))}`);
    await version();
    stale = staleCopy(read, known);
    return read;
  }

  async function version() {
    const r = await run(['--version'], { timeoutMs: 20000 });
    known = r.code === 0 ? r.out.trim() : '';
    return known;
  }

  return {
    list, playlists, info, download, update, version,
    get known() { return known; },
    get stale() { return stale; },
    // Another yt-dlp from now on: the one just installed.
    use(path) { bin = path; stale = null; return version(); },
    stopDownload,
  };
}
