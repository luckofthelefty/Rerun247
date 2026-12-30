// Reading an MP4 that is stored in pieces (a Twitch recording as yt-dlp saves it). Pure:
// everything here works on bytes already read.
//
// Such a file is a short head (what the video is) followed by thousands of pieces, each
// stamped with the time it starts at, and it has no table saying where each piece is. ffmpeg
// can play one from its start at once, but to start in the middle it reads every piece
// before that spot (81 seconds to get 10 minutes into a 50 GB file on a small machine). The stamps
// make it cheap to do by hand: look at a few places in the file, read the stamp of the piece
// found there, and close in on the one wanted.

const CONTAINERS = new Set(['moov', 'trak', 'mdia', 'moof', 'traf', 'mvex']);

// The boxes that lie side by side in buf between from and to: { type, at, size, body }.
// A box that runs past the end of buf is given with what is there of it and `cut: true`.
export function boxes(buf, from = 0, to = buf.length) {
  const out = [];
  let at = from;
  while (at + 8 <= to) {
    let size = buf.readUInt32BE(at);
    const type = buf.toString('latin1', at + 4, at + 8);
    let head = 8;
    if (size === 1) {
      if (at + 16 > to) break;
      size = Number(buf.readBigUInt64BE(at + 8));
      head = 16;
    } else if (size === 0) {
      size = to - at;
    }
    if (size < head) break;
    out.push({ type, at, size, body: at + head, cut: at + size > to });
    at += size;
  }
  return out;
}

function inside(buf, box, type) {
  if (!box || !CONTAINERS.has(box.type)) return [];
  return boxes(buf, box.body, Math.min(box.at + box.size, buf.length)).filter((b) => b.type === type);
}

// What the start of the file says: where its head ends (the first piece begins there) and
// the clock each track counts in. null when buf does not hold a whole head followed by a
// piece, which is also the answer for an ordinary MP4.
export function readHead(buf) {
  const top = boxes(buf);
  const moov = top.find((b) => b.type === 'moov');
  const first = top.find((b) => b.type === 'moof' || b.type === 'styp' || b.type === 'sidx');
  if (!moov || moov.cut || !first || first.at < moov.at) return null;
  const clocks = {};
  for (const trak of inside(buf, moov, 'trak')) {
    const tkhd = inside(buf, trak, 'tkhd')[0];
    const mdhd = inside(buf, inside(buf, trak, 'mdia')[0], 'mdhd')[0];
    if (!tkhd || !mdhd) continue;
    const id = buf.readUInt32BE(tkhd.body + (buf[tkhd.body] === 1 ? 20 : 12));
    const clock = buf.readUInt32BE(mdhd.body + (buf[mdhd.body] === 1 ? 20 : 12));
    if (clock > 0) clocks[id] = clock;
  }
  if (!Object.keys(clocks).length) return null;
  return { headBytes: first.at, clocks };
}

// The piece that starts at `at`, if a whole stamped one does: { at, size, time } with the
// time in seconds, the earliest of its tracks. null for anything else, so bytes that merely
// spell "moof" inside the picture data are not taken for one.
export function pieceAt(buf, at, clocks) {
  if (at < 0 || at + 16 > buf.length) return null;
  if (buf.toString('latin1', at + 4, at + 8) !== 'moof') return null;
  const size = buf.readUInt32BE(at);
  if (size < 24 || size > 4 * 1024 * 1024 || at + size > buf.length) return null;
  if (buf.toString('latin1', at + 12, at + 16) !== 'mfhd') return null;
  const moof = { type: 'moof', at, size, body: at + 8 };
  let time = null;
  for (const traf of inside(buf, moof, 'traf')) {
    const tfhd = inside(buf, traf, 'tfhd')[0];
    const tfdt = inside(buf, traf, 'tfdt')[0];
    if (!tfhd || !tfdt) continue;
    const clock = clocks[buf.readUInt32BE(tfhd.body + 4)];
    if (!clock) continue;
    const ticks = buf[tfdt.body] === 1 ? Number(buf.readBigUInt64BE(tfdt.body + 4)) : buf.readUInt32BE(tfdt.body + 4);
    const sec = ticks / clock;
    if (time == null || sec < time) time = sec;
  }
  return time == null ? null : { at, size, time };
}

// Every stamped piece that starts inside buf, in order. `base` is where buf sits in the
// file, added to each `at`.
export function piecesIn(buf, clocks, base = 0) {
  const out = [];
  let from = 0;
  for (;;) {
    const hit = buf.indexOf('moof', from, 'latin1');
    if (hit < 0) break;
    const piece = hit >= 4 ? pieceAt(buf, hit - 4, clocks) : null;
    if (piece) {
      out.push({ ...piece, at: base + piece.at });
      from = hit - 4 + piece.size;
    } else {
      from = hit + 4;
    }
  }
  return out;
}

// Where to look next when closing in on the piece that holds `sec`. `low` and `high` are
// byte positions known to be at or before it and after it. Answers { read: [from, to] } for
// the next stretch of the file to read, or { scan: [from, to] } once the two are close
// enough to read in one go.
export function nextLook(low, high, window) {
  if (high - low <= window) return { scan: [low, high] };
  const mid = low + Math.floor((high - low) / 2);
  return { read: [mid, Math.min(high, mid + window)] };
}

// After a look: the narrowed [low, high]. `found` is what piecesIn gave for the stretch
// read at `from`; a stretch with no piece in it tells nothing about time, so the search
// treats it as lying after the spot (the piece wanted is then found from the low side).
export function narrowed(low, high, from, found, sec) {
  if (!found.length) return [low, from];
  const before = found.filter((p) => p.time <= sec);
  if (!before.length) return [low, found[0].at];
  const last = before[before.length - 1];
  if (before.length < found.length) return [last.at, last.at]; // the piece wanted is in hand
  return [last.at, high];
}

// The last piece that starts at or before `sec`, from a list in order.
export function pieceFor(found, sec) {
  let pick = null;
  for (const p of found) {
    if (p.time <= sec) pick = p; else break;
  }
  return pick || found[0] || null;
}

// The file's length in seconds from the pieces at its end: the last stamp plus how long a
// piece runs (the step between the last two, else two seconds, which is what Twitch cuts).
export function lengthFrom(found) {
  if (!found.length) return null;
  const last = found[found.length - 1];
  const prev = found.length > 1 ? found[found.length - 2] : null;
  const step = prev && last.time > prev.time ? last.time - prev.time : 2;
  return last.time + Math.min(step, 30);
}
