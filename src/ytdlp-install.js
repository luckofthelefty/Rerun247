// Puts yt-dlp in the data folder when it is asked for on the Sources tab. It comes from
// yt-dlp's own releases on GitHub, and is kept only if it is the file the release's list
// of checksums describes.
import { createHash } from 'node:crypto';
import { createWriteStream, mkdirSync, chmodSync, renameSync, rmSync } from 'node:fs';
import { dirname } from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { assetFor, installedPath, sumFor } from './lib/ytdlp-asset.js';

const RELEASE = 'https://github.com/yt-dlp/yt-dlp/releases/latest/download';

export function createYtdlpInstaller({ dataDir, ytdlp, log, base = process.env.YTDLP_RELEASE_URL || RELEASE }) {
  const asset = assetFor();
  let busy = false;
  let error = '';

  async function get(url) {
    const res = await fetch(url, { redirect: 'follow', signal: AbortSignal.timeout(300000) });
    if (!res.ok) throw new Error(`GitHub answered ${res.status} for ${url.split('/').pop()}`);
    return res;
  }

  async function install() {
    if (process.env.YTDLP_PATH) throw new Error('This install is told where yt-dlp is with YTDLP_PATH, so it is not installed from here.');
    if (!asset) throw new Error('yt-dlp has no ready-made file for this kind of machine.');
    if (busy) throw new Error('It is already being installed.');
    busy = true;
    error = '';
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
      const version = await ytdlp.use(dest);
      if (!version) throw new Error('It was fetched, but it does not start on this machine.');
      log(`yt-dlp ${version} installed in the data folder`);
      return version;
    } catch (e) {
      rmSync(tmp, { force: true });
      error = String(e.message || e).slice(0, 300);
      log(`yt-dlp could not be installed: ${error}`);
      throw new Error(error);
    } finally {
      busy = false;
    }
  }

  return {
    install,
    status: () => ({ version: ytdlp.known, installing: busy, error, canInstall: !!asset && !process.env.YTDLP_PATH }),
  };
}
