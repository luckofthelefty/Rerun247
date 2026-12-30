// The app's own ffmpeg. It is not inside the installer: ffmpeg with the x264 encoder is
// under the GPL, so it is fetched once on the first start from the people who build it,
// and kept only if it is exactly the file expected. One version is named here, the one
// the app was tried with; a newer app names a newer one and fetches it then.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');
const { Readable, Transform } = require('node:stream');
const { pipeline } = require('node:stream/promises');

const FFMPEG = {
  version: '9.1-essentials (gyan.dev)',
  url: 'https://github.com/GyanD/codexffmpeg/releases/download/9.1/ffmpeg-9.1-essentials_build.zip',
  sha256: 'b9bbbb3acece000cbeec994f856649354e52c773807841e78908374b24d658fd',
  bytes: 119467219,
  exe: 'ffmpeg-9.1-essentials_build/bin/ffmpeg.exe',
  license: 'ffmpeg-9.1-essentials_build/LICENSE',
};

const exePath = (toolsDir) => path.join(toolsDir, 'ffmpeg.exe');
const notePath = (toolsDir) => path.join(toolsDir, 'ffmpeg.json');

// The ffmpeg already here, if it is the version this app names.
function haveFfmpeg(toolsDir, want = FFMPEG) {
  try {
    const note = JSON.parse(fs.readFileSync(notePath(toolsDir), 'utf8'));
    return note.sha256 === want.sha256 && fs.existsSync(exePath(toolsDir)) ? exePath(toolsDir) : '';
  } catch { return ''; }
}

function run(cmd, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true });
    let err = '';
    child.stderr.on('data', (d) => { err += d; });
    child.on('error', reject);
    child.on('close', (code) => (code === 0 ? resolve() : reject(new Error(err.trim().split('\n').pop() || `${path.basename(cmd)} ended with ${code}`))));
  });
}

// Fetches, checks and unpacks it. onProgress is told how far the download is, 0 to 1.
async function fetchFfmpeg(toolsDir, onProgress = () => {}, want = FFMPEG) {
  fs.mkdirSync(toolsDir, { recursive: true });
  const zip = path.join(toolsDir, 'ffmpeg.zip.part');
  const out = path.join(toolsDir, 'ffmpeg-unpack');
  try {
    const res = await fetch(want.url, { redirect: 'follow' });
    if (!res.ok) throw new Error(`The download answered ${res.status}.`);
    const total = Number(res.headers.get('content-length')) || want.bytes;
    const hash = crypto.createHash('sha256');
    let got = 0;
    let told = 0;
    await pipeline(Readable.fromWeb(res.body), new Transform({
      transform(chunk, enc, done) {
        hash.update(chunk);
        got += chunk.length;
        if (Date.now() - told > 200) { told = Date.now(); onProgress(Math.min(1, got / total)); }
        done(null, chunk);
      },
    }), fs.createWriteStream(zip));
    if (hash.digest('hex') !== want.sha256) throw new Error('The file that arrived is not the one expected, so it was not used.');
    onProgress(1);
    // Windows 10 and later carry a tar that reads zip files.
    fs.rmSync(out, { recursive: true, force: true });
    fs.mkdirSync(out, { recursive: true });
    const tar = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe');
    await run(tar, ['-x', '-f', zip, '-C', out, want.exe, want.license]);
    fs.copyFileSync(path.join(out, want.exe), exePath(toolsDir));
    fs.copyFileSync(path.join(out, want.license), path.join(toolsDir, 'ffmpeg-LICENSE.txt'));
    fs.writeFileSync(notePath(toolsDir), JSON.stringify({ version: want.version, sha256: want.sha256, from: want.url }, null, 2));
    return exePath(toolsDir);
  } finally {
    fs.rmSync(zip, { force: true });
    fs.rmSync(out, { recursive: true, force: true });
  }
}

module.exports = { FFMPEG, haveFfmpeg, fetchFfmpeg };
