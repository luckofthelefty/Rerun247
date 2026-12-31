import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compareVersions, readUpdate, staleCopy, whyNot, updateLine } from './ytdlp-update.js';
import { createYtdlpInstaller } from '../ytdlp-install.js';
import { createLibrary } from '../library.js';

// What yt-dlp printed on a PC whose copy came from pip (2026-12-30), and what a copy from
// its own releases printed the same day.
const PIP = [
  'Current version: stable@2026.08.19 from yt-dlp/yt-dlp',
  'Latest version: stable@2026.12.12 from yt-dlp/yt-dlp',
  'ERROR: You installed yt-dlp with pip or using the wheel from PyPi; Use that to update',
].join('\n');
const CURRENT = 'Latest version: stable@2026.12.12 from yt-dlp/yt-dlp\nyt-dlp is up to date (stable@2026.12.12 from yt-dlp/yt-dlp)';
const UPDATED = [
  'Current version: stable@2026.08.19 from yt-dlp/yt-dlp',
  'Latest version: stable@2026.12.12 from yt-dlp/yt-dlp',
  'Updating to stable@2026.12.12 from yt-dlp/yt-dlp ...',
  'Updated yt-dlp to stable@2026.12.12 from yt-dlp/yt-dlp',
].join('\r\n');

test('versions are compared as numbers', () => {
  assert.equal(compareVersions('2026.08.19', '2026.12.12'), -1);
  assert.equal(compareVersions('2026.12.12', '2026.12.12'), 0);
  assert.equal(compareVersions('2026.9.1', '2026.08.31'), 1);
  assert.equal(compareVersions('2026.12.12.232843', '2026.12.12'), 1);
  assert.equal(compareVersions('', '2026.12.12'), -1);
});

test('a copy from pip is read as one that cannot update itself', () => {
  const r = readUpdate(PIP);
  assert.equal(r.state, 'cannot');
  assert.equal(r.current, '2026.08.19');
  assert.equal(r.latest, '2026.12.12');
  assert.match(r.error, /pip/);
  assert.deepEqual(staleCopy(r, '2026.08.19'), { version: '2026.08.19', latest: '2026.12.12', why: 'it was installed with pip' });
});

test('a current copy and an updated one are not stale', () => {
  const now = readUpdate(CURRENT);
  assert.equal(now.state, 'current');
  assert.equal(now.latest, '2026.12.12');
  assert.equal(staleCopy(now, '2026.12.12'), null);
  const up = readUpdate(UPDATED);
  assert.equal(up.state, 'updated');
  assert.equal(up.latest, '2026.12.12');
  assert.equal(staleCopy(up, '2026.08.19'), null);
});

test('with no word of a newer version nothing is called old', () => {
  const offline = readUpdate('ERROR: Unable to obtain version info (<urlopen error [Errno 11001] getaddrinfo failed>); Please try again later');
  assert.equal(offline.state, 'cannot');
  assert.equal(staleCopy(offline, '2026.08.19'), null);
  assert.equal(staleCopy(readUpdate(''), '2026.08.19'), null);
  assert.equal(staleCopy(null, '2026.08.19'), null);
  // A copy that cannot update but is the newest is fine as it is.
  const same = readUpdate('Latest version: stable@2026.12.12 from yt-dlp/yt-dlp\nERROR: You installed yt-dlp with pip or using the wheel from PyPi; Use that to update');
  assert.equal(staleCopy(same, '2026.12.12'), null);
  // The version it had comes from what the program knew when the answer leaves it out.
  assert.equal(staleCopy(same, '2026.08.19').version, '2026.08.19');
});

test('why it cannot, in plain words', () => {
  assert.equal(whyNot('You installed yt-dlp with pip or using the wheel from PyPi; Use that to update'), 'it was installed with pip');
  assert.equal(whyNot('You installed yt-dlp from a manual build or with a package manager; Use that to update'), 'it was installed by a package manager');
  assert.equal(whyNot('Unable to write to /usr/local/bin/yt-dlp; try running as administrator'), 'its file cannot be written from here');
  assert.equal(whyNot('Something new; Use that to update'), 'Something new');
  assert.equal(whyNot(''), 'it did not say why');
});

test('the log line says what happened', () => {
  assert.equal(updateLine(readUpdate(CURRENT)), '2026.12.12 is the newest');
  assert.equal(updateLine(readUpdate(UPDATED)), 'updated to 2026.12.12');
  assert.match(updateLine(readUpdate(PIP)), /^2026\.08\.19 could not update itself to 2026\.12\.12: You installed yt-dlp with pip/);
  assert.equal(updateLine(readUpdate('gibberish'), 'gibberish'), 'gibberish');
});

// The daily look, with a stand-in yt-dlp and a stand-in download.
function standIn({ version = '2026.08.19', stale = { version: '2026.08.19', latest: '2026.12.12', why: 'it was installed with pip' }, after = version } = {}) {
  const y = {
    known: version,
    stale: null,
    updates: 0,
    used: '',
    async update() { y.updates += 1; y.stale = stale; y.known = after; return {}; },
    async use(path) { y.used = path; y.known = '2026.12.12'; y.stale = null; return y.known; },
  };
  return y;
}

function installerFor(ytdlp, { fetched = true, canInstall = true } = {}) {
  const said = [];
  const news = [];
  const installer = createYtdlpInstaller({
    dataDir: 'unused', ytdlp, log: (line) => said.push(line), onNew: (v) => news.push(v),
    fetchCopy: canInstall ? async () => { if (!fetched) throw new Error('GitHub answered 503 for yt-dlp.exe'); return 'unused/tools/yt-dlp'; } : null,
  });
  return { installer, said, news };
}

test('a copy that is behind and cannot update itself is replaced by one of its own', async () => {
  const y = standIn();
  const { installer, said, news } = installerFor(y);
  await installer.keepCurrent();
  assert.equal(y.updates, 1);
  assert.equal(y.used, 'unused/tools/yt-dlp');
  assert.equal(y.known, '2026.12.12');
  assert.deepEqual(news, ['2026.12.12']);
  assert.equal(installer.status().stale, null);
  assert.ok(said.some((line) => /2026\.08\.19 cannot update itself \(it was installed with pip\)/.test(line)));
});

test('when the copy cannot be fetched the page is told, and the old one stays in use', async () => {
  const y = standIn();
  const { installer, news } = installerFor(y, { fetched: false });
  await installer.keepCurrent();
  assert.equal(y.used, '');
  assert.equal(y.known, '2026.08.19');
  assert.deepEqual(news, []);
  const s = installer.status();
  assert.deepEqual(s.stale, { version: '2026.08.19', latest: '2026.12.12', why: 'it was installed with pip' });
  assert.match(s.error, /503/);
  assert.equal(s.canInstall, true);
});

test('a machine with no ready-made file is only told', async () => {
  const y = standIn();
  const { installer } = installerFor(y, { canInstall: false });
  await installer.keepCurrent();
  assert.equal(y.used, '');
  assert.equal(installer.status().canInstall, false);
  assert.equal(installer.status().stale.latest, '2026.12.12');
});

test('a copy that updated itself is news, and one that was current is not', async () => {
  const updated = standIn({ stale: null, after: '2026.12.12' });
  const a = installerFor(updated);
  await a.installer.keepCurrent();
  assert.equal(updated.used, '');
  assert.deepEqual(a.news, ['2026.12.12']);
  const same = standIn({ version: '2026.12.12', stale: null });
  const b = installerFor(same);
  await b.installer.keepCurrent();
  assert.deepEqual(b.news, []);
});

test('with no yt-dlp at all nothing is fetched', async () => {
  const none = standIn({ version: '', stale: null });
  const { installer, news } = installerFor(none);
  await installer.keepCurrent();
  assert.equal(none.updates, 0);
  assert.equal(none.used, '');
  assert.deepEqual(news, []);
});

test('a newer yt-dlp gives what the old one could not fetch another try at once', () => {
  const later = Date.now() + 3600000;
  const videos = {
    refused: { id: 'refused', title: 'Refused', failedUntil: later, failCount: 3, error: 'HTTP Error 403: Forbidden' },
    waitedOut: { id: 'waitedOut', title: 'Waited out', failedUntil: Date.now() - 1000, failCount: 1, error: 'old' },
    broken: { id: 'broken', title: 'Would not play', file: '/cache/broken.mp4', failedUntil: later, failCount: 1, error: 'would not play' },
    gone: { id: 'gone', title: 'A file that is gone', local: true, failedUntil: later, failCount: 1, error: 'the file is not there' },
    fine: { id: 'fine', title: 'Fine' },
  };
  let saves = 0;
  const said = [];
  const library = createLibrary({ store: { data: { sources: [], videos, copies: [], settings: {}, plan: {} }, save() { saves += 1; }, cacheDir: '' }, ytdlp: {}, player: {}, log: (line) => said.push(line) });
  saves = 0;
  assert.equal(library.retryFailed(), 1);
  assert.deepEqual([videos.refused.failedUntil, videos.refused.failCount, videos.refused.error], [0, 0, '']);
  assert.equal(videos.broken.failedUntil, later);
  assert.equal(videos.gone.failedUntil, later);
  assert.equal(videos.waitedOut.failCount, 1);
  assert.equal(saves, 1);
  assert.match(said[0], /1 video it could not fetch will be tried again/);
  assert.equal(library.retryFailed(), 0);
  assert.equal(saves, 1);
});
