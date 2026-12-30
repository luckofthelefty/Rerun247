// Where ffmpeg and yt-dlp are. In the container both are on the PATH; on a dev PC ffmpeg
// can come from the ffmpeg-static package.
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { installedPath } from './lib/ytdlp-asset.js';

function works(cmd, args) {
  try {
    return spawnSync(cmd, args, { stdio: 'ignore', windowsHide: true }).status === 0;
  } catch {
    return false;
  }
}

export async function findFfmpeg() {
  if (process.env.FFMPEG_PATH) return process.env.FFMPEG_PATH;
  if (works('ffmpeg', ['-version'])) return 'ffmpeg';
  try {
    const mod = await import('ffmpeg-static');
    if (mod.default) return mod.default;
  } catch { /* not installed */ }
  throw new Error('ffmpeg was not found. Put it on the PATH or set FFMPEG_PATH.');
}

// yt-dlp is optional. One that was installed from the Sources tab is in the data folder,
// so it outlives an update of the container; otherwise the one on the PATH, if any.
export function findYtdlp(dataDir) {
  if (process.env.YTDLP_PATH) return process.env.YTDLP_PATH;
  const own = dataDir && installedPath(dataDir);
  if (own && existsSync(own)) return own;
  return 'yt-dlp';
}
