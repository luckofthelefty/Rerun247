// Installing yt-dlp after setup: which of its release files suits this machine, where it
// is kept, and reading the list of checksums published beside it. Pure.
import { join } from 'node:path';

// The file of a yt-dlp release that runs by itself here (no Python needed), or '' when
// there is none for this kind of machine.
export function assetFor(platform = process.platform, arch = process.arch) {
  if (platform === 'linux') return arch === 'x64' ? 'yt-dlp_linux' : arch === 'arm64' ? 'yt-dlp_linux_aarch64' : '';
  if (platform === 'win32') return arch === 'x64' ? 'yt-dlp.exe' : '';
  if (platform === 'darwin') return 'yt-dlp_macos';
  return '';
}

export function installedPath(dataDir, platform = process.platform) {
  return join(dataDir, 'tools', platform === 'win32' ? 'yt-dlp.exe' : 'yt-dlp');
}

// The SHA-256 the release gives for one of its files, from its SHA2-256SUMS list.
export function sumFor(listText, asset) {
  for (const line of String(listText || '').split(/\r?\n/)) {
    const m = /^([0-9a-f]{64})\s+\*?(\S+)$/i.exec(line.trim());
    if (m && m[2] === asset) return m[1].toLowerCase();
  }
  return '';
}
