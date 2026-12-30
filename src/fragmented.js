// A recording stored in pieces, on disk: what it is, how long, and a stream of it from any
// moment on. The rules are lib/fragments.js; this file only does the reading.
import { open } from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import { PassThrough } from 'node:stream';
import { readHead, piecesIn, nextLook, narrowed, pieceFor, lengthFrom } from './lib/fragments.js';

const HEAD_BYTES = 4 * 1024 * 1024;   // a head is a few KB; this is room to spare
const WINDOW = 8 * 1024 * 1024;       // about eight seconds of an 8 Mbps recording

async function readAt(handle, from, to) {
  const buf = Buffer.alloc(Math.max(0, to - from));
  let got = 0;
  while (got < buf.length) {
    const { bytesRead } = await handle.read(buf, got, buf.length - got, from + got);
    if (!bytesRead) break;
    got += bytesRead;
  }
  return got === buf.length ? buf : buf.subarray(0, got);
}

// { headBytes, clocks, size, start, duration } for a recording stored in pieces, null for any
// other file (which ffmpeg then opens the ordinary way).
export async function readFragmented(file) {
  let handle;
  try {
    handle = await open(file, 'r');
    const { size } = await handle.stat();
    const top = await readAt(handle, 0, Math.min(size, HEAD_BYTES));
    const head = readHead(top);
    if (!head) return null;
    // The stamps need not begin at zero; every moment asked for is counted from the first.
    const first = piecesIn(top, head.clocks)[0];
    const start = first ? first.time : 0;
    const tail = Math.max(head.headBytes, size - WINDOW);
    const end = lengthFrom(piecesIn(await readAt(handle, tail, size), head.clocks, tail));
    return { ...head, size, start, duration: end == null ? null : Math.max(0, end - start) };
  } catch {
    return null;
  } finally {
    if (handle) await handle.close().catch(() => {});
  }
}

// The piece to start from for the moment `sec`: { at, time }. A dozen short reads.
export async function locate(file, info, sec) {
  if (!(sec > 0)) return { at: info.headBytes, time: 0 };
  const want = sec + (info.start || 0);
  const from = (p) => ({ at: p.at, time: Math.max(0, p.time - (info.start || 0)) });
  const handle = await open(file, 'r');
  try {
    let low = info.headBytes;
    let high = info.size;
    for (let i = 0; i < 60; i += 1) {
      const look = nextLook(low, high, WINDOW);
      if (look.scan) {
        const found = piecesIn(await readAt(handle, look.scan[0], Math.min(info.size, look.scan[1] + WINDOW)), info.clocks, look.scan[0]);
        const pick = pieceFor(found, want);
        return pick ? from(pick) : { at: info.headBytes, time: 0 };
      }
      const found = piecesIn(await readAt(handle, look.read[0], look.read[1]), info.clocks, look.read[0]);
      [low, high] = narrowed(low, high, look.read[0], found, want);
    }
    return { at: low, time: sec };
  } finally {
    await handle.close().catch(() => {});
  }
}

// The file as ffmpeg should be handed it to play from `sec` on: its head, then everything
// from the piece that holds that moment. Resolves with { stream, time } where time is the
// moment the stream really starts at (the start of that piece, a second or two before sec).
export async function streamFrom(file, info, sec) {
  const spot = await locate(file, info, sec);
  const out = new PassThrough({ highWaterMark: 1024 * 1024 });
  const head = createReadStream(file, { start: 0, end: info.headBytes - 1 });
  const body = createReadStream(file, { start: spot.at, highWaterMark: 1024 * 1024 });
  const fail = (err) => out.destroy(err);
  head.on('error', fail);
  body.on('error', fail);
  head.pipe(out, { end: false });
  head.on('end', () => body.pipe(out));
  out.on('close', () => { head.destroy(); body.destroy(); });
  return { stream: out, time: spot.time };
}
