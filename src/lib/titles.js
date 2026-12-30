// The Twitch title for a rerun: the date the stream first happened and the title it had.
// Pure. Dates are kept as text, YYYY-MM-DD.

const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
const SHORT = MONTHS.map((m) => m.slice(0, 3));
const TITLE_MAX = 140; // Twitch's limit for a stream title

const pad = (n) => String(n).padStart(2, '0');

function ymd(y, m, d) {
  y = Number(y); m = Number(m); d = Number(d);
  if (y < 100) y += 2000;
  if (!(y >= 2005 && y <= 2100 && m >= 1 && m <= 12 && d >= 1 && d <= 31)) return '';
  const t = new Date(y, m - 1, d);
  if (t.getMonth() !== m - 1) return ''; // the 31st of a month that has 30 days
  return `${y}-${pad(m)}-${pad(d)}`;
}

function monthNumber(word) {
  const w = String(word).toLowerCase().replace('.', '');
  const i = w.length === 3 ? SHORT.indexOf(w) : MONTHS.indexOf(w);
  return i < 0 && w === 'sept' ? 9 : i + 1;
}

const MONTH_WORD = '(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\\.?';

// A date written somewhere in a title or a file name. Numbers with slashes are read month first.
export function dateFromText(text) {
  const s = String(text || '');
  let m = s.match(/(?<!\d)(20\d\d)[-._/](\d{1,2})[-._/](\d{1,2})(?!\d)/);
  if (m && ymd(m[1], m[2], m[3])) return { date: ymd(m[1], m[2], m[3]), match: m[0] };
  m = s.match(/(?<!\d)(20\d\d)(\d\d)(\d\d)(?!\d)/);
  if (m && ymd(m[1], m[2], m[3])) return { date: ymd(m[1], m[2], m[3]), match: m[0] };
  m = s.match(/(?<!\d)(\d{1,2})[-./](\d{1,2})[-./](20\d\d|\d\d)(?!\d)/);
  if (m && ymd(m[3], m[1], m[2])) return { date: ymd(m[3], m[1], m[2]), match: m[0] };
  m = s.match(new RegExp(`\\b${MONTH_WORD}\\s+(\\d{1,2})(?:st|nd|rd|th)?,?\\s+(20\\d\\d)\\b`, 'i'));
  if (m && ymd(m[3], monthNumber(m[1]), m[2])) return { date: ymd(m[3], monthNumber(m[1]), m[2]), match: m[0] };
  m = s.match(new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?\\s+${MONTH_WORD},?\\s+(20\\d\\d)\\b`, 'i'));
  if (m && ymd(m[3], monthNumber(m[2]), m[1])) return { date: ymd(m[3], monthNumber(m[2]), m[1]), match: m[0] };
  return null;
}

// A month and a day with no year ("July 5th", "Dec 23rd"), which is how a VOD's title often
// names its stream. The year is the latest one that puts the day on or before `before`
// (YYYY-MM-DD, the day the video was uploaded).
export function dayFromText(text, before) {
  const ref = String(before || '').match(/^(\d{4})-(\d\d)-(\d\d)$/);
  if (!ref) return null;
  const s = String(text || '');
  const m = s.match(new RegExp(`\\b${MONTH_WORD}\\s+(\\d{1,2})(?:st|nd|rd|th)?(?![\\d:])`, 'i'));
  if (!m) return null;
  const limit = new Date(Number(ref[1]), Number(ref[2]) - 1, Number(ref[3])).getTime();
  for (let y = Number(ref[1]); y >= Number(ref[1]) - 1; y -= 1) {
    const date = ymd(y, monthNumber(m[1]), m[2]);
    if (date && new Date(y, monthNumber(m[1]) - 1, Number(m[2])).getTime() <= limit) return { date, match: m[0] };
  }
  return null;
}

// Seconds since 1970 as a date on this machine's clock.
export function dateFromSeconds(sec) {
  const n = Number(sec);
  if (!Number.isFinite(n) || n <= 0) return '';
  const t = new Date(n * 1000);
  return `${t.getFullYear()}-${pad(t.getMonth() + 1)}-${pad(t.getDate())}`;
}

function dateFromCompact(text) {
  const m = String(text || '').match(/^(\d{4})(\d\d)(\d\d)$/);
  return m ? ymd(m[1], m[2], m[3]) : '';
}

// The day a video was streamed, best source first: what was typed in by hand, a date
// written in its title (with or without its year), the moment it went live, the day it was
// uploaded, the file's own date. The title comes before the live moment because the two
// often differ by a day: a stream that starts in the evening and runs past midnight is
// titled with the day it ended, and that is the day its viewers know it by.
export function videoDate(video) {
  const v = video || {};
  if (/^\d{4}-\d\d-\d\d$/.test(v.dateOverride || '')) return v.dateOverride;
  // The year of a day without one is the latest that is not after the upload. The live moment
  // stands in for a missing upload day with two days added, for a stream over New Year.
  const uploaded = dateFromCompact(v.uploadDate) || dateFromSeconds(v.approxAt) || dateFromSeconds(v.fileAt)
    || (v.liveAt ? dateFromSeconds(Number(v.liveAt) + 2 * 86400) : '');
  return (dateFromText(v.title) || {}).date
    || (dayFromText(v.title, uploaded) || {}).date
    || dateFromSeconds(v.liveAt)
    || dateFromCompact(v.uploadDate)
    || dateFromSeconds(v.approxAt)
    || dateFromSeconds(v.fileAt)
    || '';
}

export const DATE_STYLES = ['short', 'long', 'numeric', 'iso'];

export function formatDate(date, style = 'short') {
  const m = String(date || '').match(/^(\d{4})-(\d\d)-(\d\d)$/);
  if (!m) return '';
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const cap = (w) => w[0].toUpperCase() + w.slice(1);
  if (style === 'iso') return `${m[1]}-${m[2]}-${m[3]}`;
  if (style === 'numeric') return `${mo}/${d}/${y}`;
  if (style === 'long') return `${cap(MONTHS[mo - 1])} ${d}, ${y}`;
  return `${cap(SHORT[mo - 1])} ${d}, ${y}`;
}

// A title without the date written in it, since the date goes in front.
export function cleanTitle(title) {
  let s = String(title || '');
  const found = dateFromText(s) || dayFromText(s, '2099-12-31');
  if (found) {
    s = s.replace(found.match, ' ');
    s = s.replace(/[[(]\s*[\])]/g, ' ');
    s = s.replace(/\|\s*(?=\|)/g, ''); // "a | July 5th | b" leaves one bar, not two
  }
  // A last piece that only names the channel the VODs are kept on ("| Somebody VODs") says
  // nothing about the stream.
  s = s.replace(/\|[^|]{0,40}\bvods\s*$/i, ' ');
  s = s.replace(/\s+/g, ' ').trim();
  s = s.replace(/^[\s|:,\-_]+/, '').replace(/[\s|:,\-_]+$/, '');
  return s;
}

export function videoTitle(video) {
  const v = video || {};
  return (v.titleOverride || '').trim() || cleanTitle(v.title) || 'Rerun';
}

// The stream title from a template with {date} and {title}. Only the title part is cut to fit.
export function streamTitle(template, video, dateStyle = 'short') {
  const tpl = String(template || '').includes('{title}') ? String(template) : '[{date}] {title}';
  const date = formatDate(videoDate(video), dateStyle);
  let frame = tpl.replace(/\{date\}/g, date);
  if (!date) frame = frame.replace(/\[\s*\]|\(\s*\)/g, '').replace(/\s+/g, ' ').trim();
  const room = TITLE_MAX - (frame.length - '{title}'.length);
  let title = videoTitle(video);
  if (title.length > room) title = title.slice(0, Math.max(1, room - 3)).trimEnd() + '...';
  return frame.replace(/\{title\}/g, title).slice(0, TITLE_MAX);
}
