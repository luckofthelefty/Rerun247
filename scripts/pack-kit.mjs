// Packs the kit for a Windows PC with Docker Desktop: dist/rerun247.zip, to hand to
// someone as it is. It holds the program, the Dockerfile and what is in kit/, and nothing
// that belongs to one install (no data, no sign-ins, no schedule page).
//   node scripts/pack-kit.mjs
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const dist = join(root, 'dist');
const out = join(dist, 'rerun247');
const zip = join(dist, 'rerun247.zip');

rmSync(out, { recursive: true, force: true });
rmSync(zip, { force: true });
mkdirSync(out, { recursive: true });

cpSync(join(root, 'src'), join(out, 'src'), { recursive: true, filter: (from) => !/\.test\.js$/.test(from) });
for (const dir of ['public', 'assets']) cpSync(join(root, dir), join(out, dir), { recursive: true });
cpSync(join(root, 'Dockerfile'), join(out, 'Dockerfile'));
// The license and the notices travel with it. As text files they open with a double-click.
cpSync(join(root, 'LICENSE'), join(out, 'LICENSE.txt'));
cpSync(join(root, 'THIRD_PARTY_NOTICES.md'), join(out, 'THIRD_PARTY_NOTICES.txt'));

// Only what the program needs to start: no dev tools, and a name that is nobody's.
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
writeFileSync(join(out, 'package.json'), `${JSON.stringify({ name: 'rerun247', version: pkg.version, private: true, type: 'module', description: pkg.description, scripts: { start: pkg.scripts.start }, engines: pkg.engines }, null, 2)}\n`);

// The kit's own files. What is opened on Windows gets Windows line ends.
for (const name of readdirSync(join(root, 'kit'))) {
  const text = readFileSync(join(root, 'kit', name), 'utf8').replace(/\r\n/g, '\n');
  writeFileSync(join(out, name), /\.(bat|txt)$/.test(name) ? text.replace(/\n/g, '\r\n') : text);
}
mkdirSync(join(out, 'videos'));
writeFileSync(join(out, 'videos', 'Put videos here, or name another folder when start.bat asks.txt'), '');

// Nothing of one install may ride along.
const all = [];
(function walk(dir) { for (const e of readdirSync(dir, { withFileTypes: true })) { const p = join(dir, e.name); if (e.isDirectory()) walk(p); else all.push(p); } }(out));
const mine = all.filter((f) => /(^|[\\/])(data|site|node_modules)[\\/]|state\.json$|twitch.*\.json$|admin\.json$|\.env$/i.test(f.slice(out.length)));
if (mine.length) throw new Error(`These must not be in the kit:\n${mine.join('\n')}`);
const named = all.filter((f) => /\.(js|html|css|bat|txt|yml|json)$/.test(f) && /192\.168\.|\/home\/|\/volume\d/i.test(readFileSync(f, 'utf8')));
if (named.length) throw new Error(`These still name the first install:\n${named.join('\n')}`);

// tar on Windows 10 and later writes zip files; elsewhere zip does.
const win = process.platform === 'win32';
const tool = win ? join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe') : 'zip';
const made = win ? spawnSync(tool, ['-a', '-c', '-f', zip, '-C', dist, 'rerun247'], { stdio: 'inherit' }) : spawnSync(tool, ['-r', '-q', zip, 'rerun247'], { cwd: dist, stdio: 'inherit' });
if (made.status !== 0 || !existsSync(zip)) throw new Error('The zip could not be written.');
const size = all.reduce((n, f) => n + statSync(f).size, 0);
console.log(`${all.length} files, ${(size / 1e6).toFixed(1)} MB unpacked`);
console.log(`${zip}  ${(statSync(zip).size / 1e6).toFixed(1)} MB`);
