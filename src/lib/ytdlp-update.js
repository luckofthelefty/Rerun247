// What yt-dlp answers when it is asked to update itself, and when the copy in use is one
// that has fallen behind and will stay behind. Pure.
//
// A yt-dlp that came from its own releases updates itself. One that was installed with pip
// or a package manager, or that sits where this program may not write, refuses, and goes on
// working until YouTube changes something: then every download is refused (HTTP 403) and
// nothing on the page said why.

const NUMBER = '(\\d{4}\\.\\d{1,2}\\.\\d{1,2}(?:\\.\\d+)?)';
const CURRENT = new RegExp(`^Current version:\\s*\\S*?${NUMBER}`, 'i');
const LATEST = new RegExp(`^Latest version:\\s*\\S*?${NUMBER}`, 'i');
const UP_TO_DATE = new RegExp(`is up to date\\s*\\(\\S*?${NUMBER}`, 'i');
const UPDATED = new RegExp(`^Updated yt-dlp to\\s*\\S*?${NUMBER}`, 'i');

// Versions are dates (2026.12.12, with a fourth number on a nightly build).
export function compareVersions(a, b) {
  const x = String(a || '').split('.').map(Number);
  const y = String(b || '').split('.').map(Number);
  for (let i = 0; i < Math.max(x.length, y.length); i += 1) {
    const d = (x[i] || 0) - (y[i] || 0);
    if (d) return d < 0 ? -1 : 1;
  }
  return 0;
}

// Everything `yt-dlp -U` printed, as: the version it had, the newest there is, and whether
// it is current, was updated, or could not be ('' when it said nothing that can be read).
export function readUpdate(text) {
  const lines = String(text || '').split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  const first = (re) => { for (const line of lines) { const m = re.exec(line); if (m) return m[1]; } return ''; };
  const current = first(CURRENT);
  const upToDate = first(UP_TO_DATE);
  const updated = first(UPDATED);
  const latest = first(LATEST) || updated || upToDate;
  const error = (lines.find((line) => /^ERROR:/i.test(line)) || '').replace(/^ERROR:\s*/i, '').slice(0, 200);
  const state = updated ? 'updated' : upToDate ? 'current' : error ? 'cannot' : '';
  return { current: current || upToDate, latest, state, error };
}

// Why a copy cannot update itself, in the page's words.
export function whyNot(error) {
  const e = String(error || '');
  if (/\bpip\b|PyPi/i.test(e)) return 'it was installed with pip';
  if (/package manager|manual build/i.test(e)) return 'it was installed by a package manager';
  if (/Unable to write|permission|administrator|read-only/i.test(e)) return 'its file cannot be written from here';
  return e ? e.replace(/[.;]\s*Use that to update.*$/i, '').slice(0, 120) : 'it did not say why';
}

// The copy in use is behind and will not catch up by itself: what it is, what is out, and
// why. Null in every other case, one where the newest version is not known included, so a
// PC with no network is never told its yt-dlp is old.
export function staleCopy(read, version) {
  if (!read || read.state !== 'cannot') return null;
  const have = read.current || version || '';
  if (!have || !read.latest || compareVersions(have, read.latest) >= 0) return null;
  return { version: have, latest: read.latest, why: whyNot(read.error) };
}

// One line for the log.
export function updateLine(read, fallback) {
  if (!read || !read.state) return String(fallback || 'no answer').slice(0, 200);
  if (read.state === 'updated') return `updated to ${read.latest}`;
  if (read.state === 'current') return `${read.latest} is the newest`;
  return `${read.current || 'this copy'} could not update itself${read.latest ? ` to ${read.latest}` : ''}: ${read.error}`;
}
