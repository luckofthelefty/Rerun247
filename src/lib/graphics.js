// The corner tag drawn over the stream: what it says and when, and how it is drawn. Pure.
//
// It sits in the top right corner. Nothing is ever put along the bottom of the picture: a
// stream's captions are there.

export const TAG = { width: 640, height: 92, right: 24, top: 20, pad: 24 };
// The tag's colors from the two that are chosen in Settings: the panel, and the accent of
// its rule and label. The title is white on a dark panel and near black on a light one, and
// the date or time beside the label is the title's color a little toward the panel's.
const rgb = (hex) => [1, 3, 5].map((i) => parseInt(String(hex).slice(i, i + 2), 16));
const ff = (parts) => `0x${parts.map((n) => Math.round(n).toString(16).padStart(2, '0')).join('')}`;
export function tagColors({ panel = '#16181d', accent = '#e9ecef' } = {}) {
  const ok = (v, fallback) => (/^#[0-9a-f]{6}$/i.test(String(v)) ? String(v).toLowerCase() : fallback);
  const p = rgb(ok(panel, '#16181d'));
  const a = rgb(ok(accent, '#e9ecef'));
  const light = (0.2126 * p[0] + 0.7152 * p[1] + 0.0722 * p[2]) / 255 > 0.6;
  const title = light ? [17, 17, 17] : [255, 255, 255];
  return { panel: ff(p), line: ff(a), label: ff(a), title: ff(title), aside: ff(title.map((n, i) => n * 0.85 + p[i] * 0.15)) };
}
export const FONTS = { label: 'Inter-Medium.ttf', title: 'Inter-SemiBold.ttf' };

// About how wide a text is, in ems of the title's typeface. Only to choose a size that fits.
const NARROW = 'ijl.,:;!|\'';
const SLIM = 'ftrI()[]-"';
const WIDE = 'mwMW@';
function ems(text) {
  let sum = 0;
  for (const c of String(text)) {
    if (c === ' ') sum += 0.27;
    else if (NARROW.includes(c)) sum += 0.27;
    else if (SLIM.includes(c)) sum += 0.38;
    else if (WIDE.includes(c)) sum += 0.86;
    else if (c >= 'A' && c <= 'Z') sum += 0.68;
    else if (c >= '0' && c <= '9') sum += 0.63;
    else sum += 0.57;
  }
  return sum * 1.04;
}

// The title at the largest size that fits the tag, cut short at the smallest if it still does not.
export function fitTitle(text, maxPx = TAG.width - TAG.pad * 2, sizes = [30, 26, 22]) {
  const t = String(text || '').replace(/\s+/g, ' ').trim();
  for (const size of sizes) if (ems(t) * size <= maxPx) return { text: t, size };
  const size = sizes[sizes.length - 1];
  let cut = t;
  while (cut.length > 1 && ems(`${cut}...`) * size > maxPx) cut = cut.slice(0, -1);
  return { text: `${cut.trimEnd()}...`, size };
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export function dayText(date) {
  const m = String(date || '').match(/^(\d{4})-(\d\d)-(\d\d)$/);
  return m ? `${MONTHS[Number(m[2]) - 1]} ${Number(m[3])}, ${m[1]}` : '';
}
export function clockText(ms) {
  const t = new Date(ms);
  const h = t.getHours();
  return `${h % 12 || 12}:${String(t.getMinutes()).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`;
}

// What the tag says at one moment, or null for nothing on screen.
//   now   { title, date, startedAt }  the video that is on and when this run of it began
//   next  { title, startsAt }         what follows it and when, if that is known
// "Up next" shows for the last stretch before the next video; "Now playing" as a video
// starts (or carries on after a showing) and again every so often.
// force ('now' or 'next') is a banner asked for in chat: it shows whatever the clock says.
// hidden takes the tag off altogether.
export function tagView({ now, next, nowMs, showSec = 20, everySec = 1800, leadSec = 300, force = '', hidden = false }) {
  if (hidden || !now || !now.title) return null;
  const upNext = () => ({ label: 'Up next', title: next.title, aside: clockText(next.startsAt) });
  const playing = () => ({ label: 'Now playing', title: now.title, aside: dayText(now.date) });
  if (force === 'next' && next && next.title) return upNext();
  if (force === 'now') return playing();
  if (next && next.title && leadSec > 0 && next.startsAt > nowMs && next.startsAt - nowMs <= leadSec * 1000) return upNext();
  const since = Math.max(0, nowMs - (now.startedAt || nowMs)) / 1000;
  const again = everySec > 0 && since >= everySec && since % everySec < showSec;
  if (showSec > 0 && (since < showSec || again)) return playing();
  return null;
}

// The ffmpeg filter that draws the tag on an empty picture of its size. The words come from
// files, named here, so nothing in a title can be read as part of the filter.
export function tagFilter(view) {
  const COLORS = view.colors || tagColors();
  const fit = fitTitle(view.title);
  const files = { 'label.txt': view.label, 'title.txt': fit.text };
  const text = (font, file, size, color, x, y) => `drawtext=fontfile=${font}:textfile=${file}:expansion=none:fontsize=${size}:fontcolor=${color}:x=${x}:y=${y}`;
  const parts = [
    `drawbox=x=0:y=0:w=${TAG.width}:h=${TAG.height}:color=${COLORS.panel}@0.94:t=fill:replace=1`,
    `drawbox=x=0:y=0:w=${TAG.width}:h=4:color=${COLORS.line}@1:t=fill:replace=1`,
    text(FONTS.label, 'label.txt', 20, COLORS.label, TAG.pad, 18),
    text(FONTS.title, 'title.txt', fit.size, COLORS.title, TAG.pad, 46 + Math.round((30 - fit.size) / 2)),
  ];
  if (view.aside) {
    files['aside.txt'] = view.aside;
    parts.push(text(FONTS.label, 'aside.txt', 20, COLORS.aside, `${TAG.width - TAG.pad}-text_w`, 18));
  }
  return { files, filter: parts.join(',') };
}

// Where the tag goes on a picture of this size, and how wide it is drawn there.
export function tagPlace(width, height) {
  const k = height / 1080;
  const w = Math.round((TAG.width * k) / 2) * 2;
  return { x: Math.round(width - TAG.right * k - w), y: Math.round(TAG.top * k), width: w };
}
