// Puts yt-dlp in the data folder: when it is asked for on the Sources tab, and by itself
// when the copy in use has fallen behind and cannot update itself (keepCurrent). It comes
// from yt-dlp's own releases on GitHub, and is kept only if it is the file the release's
// list of checksums describes.
import { createHash } from 'node:crypto';
import { createWriteStream, mkdirSync, chmodSync, renameSync, rmSync } from 'node:fs';
import { dirname } from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { assetFor, installedPath, sumFor } from './lib/ytdlp-asset.js';

const RELEASE = 'https://github.com/yt-dlp/yt-dlp/releases/latest/download';

export function createYtdlpInstaller({ dataDir, ytdlp, log, onNew = () => {}, base = process.env.YTDLP_RELEASE_URL || RELEASE, fetchCopy }) {
  const asset = assetFor();
  // fetchCopy is the download itself, which a test replaces; null where there is none to be had.
  const fetchIt = fetchCopy !== undefined ? fetchCopy : (asset && !process.env.YTDLP_PATH ? fetchRelease : null);
  let busy = false;
  let error = '';

  async function get(url) {
    let res;
    try {
      res = await fetch(url, { redirect: 'follow', signal: AbortSignal.timeout(300000) });
    } catch {
      throw new Error("yt-dlp's releases on GitHub could not be reached.");
    }
    if (!res.ok) throw new Error(`GitHub answered ${res.status} for ${url.split('/').pop()}`);
    return res;
  }

  // The release's file for this machine, written to the data folder. Answers with its path.
  async function fetchRelease() {
    const dest = installedPath(dataDir);
    const tmp = `${dest}.new`;
    try {
      mkdirSync(dirname(dest), { recursive: true });
      const want = sumFor(await (await get(`${base}/SHA2-256SUMS`)).text(), asset);
      if (!want) throw new Error('The release does not list a checksum for this file, so it was not installed.');
      const hash = createHash('sha256');
      const res = await get(`${base}/${asset}`);
      await pipeline(Readable.fromWeb(res.body), new Transform({ transform(chunk, enc, done) { hash.update(chunk); done(null, chunk); } }), createWriteStream(tmp));
      if (hash.digest('hex') !== want) throw new Error('The file that arrived is not the one the release describes, so it was not installed.');
      chmodSync(tmp, 0o755);
      renameSync(tmp, dest);
      return dest;
    } catch (e) {
      rmSync(tmp, { force: true });
      throw e;
    }
  }

  async function install() {
    if (process.env.YTDLP_PATH) throw new Error('This install is told where yt-dlp is with YTDLP_PATH, so it is not installed from here.');
    if (!fetchIt) throw new Error('yt-dlp has no ready-made file for this kind of machine.');
    if (busy) throw new Error('It is already being installed.');
    busy = true;
    error = '';
    const before = ytdlp.known;
    try {
      const dest = await fetchIt();
      const version = await ytdlp.use(dest);
      if (!version) throw new Error('It was fetched, but it does not start on this machine.');
      log(`yt-dlp ${version} installed in the data folder`);
      if (version !== before) onNew(version);
      return version;
    } catch (e) {
      error = String(e.message || e).slice(0, 300);
      log(`yt-dlp could not be installed: ${error}`);
      throw new Error(error);
    } finally {
      busy = false;
    }
  }

  // The daily look. yt-dlp updates itself; a copy that cannot (it came from pip or a package
  // manager, or sits where this program may not write) and is behind gives way to one in
  // the data folder, which is the one used from then on. Where that cannot be had either,
  // the Sources tab says the copy is old. A new version is news: what the old one could not
  // fetch is tried again (onNew).
  async function keepCurrent() {
    const before = ytdlp.known;
    if (!before) return;
    await ytdlp.update();
    if (ytdlp.known && ytdlp.known !== before) onNew(ytdlp.known);
    const stale = ytdlp.stale;
    if (!stale || !fetchIt || busy) return;
    log(`yt-dlp ${stale.version} cannot update itself (${stale.why}) and ${stale.latest} is out: fetching a copy for the data folder`);
    try { await install(); } catch { /* in the log, and on the Sources tab with the button to try again */ }
  }

  return {
    install,
    keepCurrent,
    status: () => ({ version: ytdlp.known, installing: busy, error, canInstall: !!fetchIt, stale: ytdlp.stale || null }),
  };
}
