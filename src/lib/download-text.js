// How a download is going, in words: "40%, 12 MB/s, about 4 min left". Pure.

// Bytes a second as megabytes, or kilobytes when it is slower than one.
export function speedText(bytesPerSec) {
  const b = Number(bytesPerSec);
  if (!(b > 0)) return '';
  const mb = b / 1e6;
  if (mb >= 10) return `${Math.round(mb)} MB/s`;
  if (mb >= 1) return `${mb.toFixed(1)} MB/s`;
  return `${Math.max(1, Math.round(b / 1e3))} KB/s`;
}

export function leftText(seconds) {
  const s = Number(seconds);
  if (!(s > 0)) return '';
  if (s < 90) return 'about a minute left';
  const min = Math.round(s / 60);
  if (min < 90) return `about ${min} min left`;
  return `about ${Math.floor(min / 60)} h${min % 60 ? ` ${min % 60} min` : ''} left`;
}

// d: { percent, speed, eta } as the library keeps it for a download.
export function downloadText(d) {
  if (!d) return '';
  return [`${Math.round(d.percent || 0)}%`, speedText(d.speed), leftText(d.eta)].filter(Boolean).join(', ');
}

// A line of yt-dlp's progress, as the template in ytdlp.js writes it:
// "PCT  41.2% SPD 12345678.9 ETA 250". A value yt-dlp does not know is "NA" and comes out null.
export function readProgress(line) {
  const m = String(line || '').match(/PCT\s+([\d.]+)%(?:\s+SPD\s+(\S+)\s+ETA\s+(\S+))?/);
  if (!m) return null;
  const num = (text) => (Number.isFinite(Number(text)) && Number(text) > 0 ? Number(text) : null);
  return { percent: Number(m[1]), speed: num(m[2]), eta: num(m[3]) };
}
