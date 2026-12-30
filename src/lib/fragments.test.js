import { test } from 'node:test';
import assert from 'node:assert/strict';
import { boxes, readHead, pieceAt, piecesIn, nextLook, narrowed, pieceFor, lengthFrom } from './fragments.js';

function box(type, ...parts) {
  const body = Buffer.concat(parts);
  const head = Buffer.alloc(8);
  head.writeUInt32BE(body.length + 8, 0);
  head.write(type, 4, 'latin1');
  return Buffer.concat([head, body]);
}
const u32 = (...n) => { const b = Buffer.alloc(4 * n.length); n.forEach((x, i) => b.writeUInt32BE(x, i * 4)); return b; };
const u64 = (n) => { const b = Buffer.alloc(8); b.writeBigUInt64BE(BigInt(n)); return b; };

const trak = (id, clock) => box('trak', box('tkhd', u32(0, 0, 0, id, 0)), box('mdia', box('mdhd', u32(0, 0, 0, clock, 0))));
const HEAD = Buffer.concat([box('ftyp', Buffer.from('mp42')), box('moov', box('mvhd', u32(0, 0)), trak(1, 48000), trak(2, 1000000))]);
// One piece: both tracks stamped, then picture data that happens to spell "moof".
function piece(sec, bytes = 400) {
  const traf = (id, clock) => box('traf', box('tfhd', u32(0x20000, id)), box('tfdt', u32(0x01000000), u64(Math.round(sec * clock))));
  const data = Buffer.alloc(bytes, 7);
  data.write('xxxxmoofmfhd', 40, 'latin1');
  return Buffer.concat([box('moof', box('mfhd', u32(0, 1)), traf(1, 48000), traf(2, 1000000)), box('mdat', data)]);
}
const TIMES = Array.from({ length: 200 }, (_, i) => 62 + i * 0.5);
const FILE = Buffer.concat([HEAD, ...TIMES.map((t) => piece(t))]);

test('the head: where it ends and each track\'s clock', () => {
  assert.deepEqual(readHead(FILE), { headBytes: HEAD.length, clocks: { 1: 48000, 2: 1000000 } });
  assert.deepEqual(boxes(FILE).slice(0, 4).map((b) => b.type), ['ftyp', 'moov', 'moof', 'mdat']);
});

test('an ordinary MP4 is not taken for one stored in pieces', () => {
  assert.equal(readHead(Buffer.concat([HEAD, box('mdat', Buffer.alloc(100))])), null);
  assert.equal(readHead(Buffer.concat([box('ftyp', Buffer.from('isom')), box('mdat', Buffer.alloc(100))])), null);
  assert.equal(readHead(FILE.subarray(0, HEAD.length - 20)), null); // the head is cut short
  assert.equal(readHead(Buffer.alloc(0)), null);
});

test('pieces are found by their stamps, and stray bytes are not', () => {
  const { clocks } = readHead(FILE);
  const found = piecesIn(FILE, clocks);
  assert.equal(found.length, TIMES.length);
  assert.equal(found[0].at, HEAD.length);
  assert.deepEqual(found.map((p) => p.time), TIMES);
  assert.equal(pieceAt(FILE, HEAD.length + 1, clocks), null);
  // A stretch from the middle of the file: positions are given for the whole file.
  const from = found[50].at + 13;
  const part = piecesIn(FILE.subarray(from, found[60].at + 5), clocks, from);
  assert.equal(part[0].at, found[51].at);
  assert.equal(part[part.length - 1].at, found[59].at); // the piece cut off at the end is not counted
});

test('closing in on a moment reads a few stretches, not the whole file', () => {
  const { clocks, headBytes } = readHead(FILE);
  const all = piecesIn(FILE, clocks);
  const window = 2000; // about four pieces
  for (const sec of [62, 62.2, 80.3, 111, 161.4, 500]) {
    let low = headBytes;
    let high = FILE.length;
    let reads = 0;
    let pick = null;
    while (reads < 40) {
      const look = nextLook(low, high, window);
      reads += 1;
      if (look.scan) {
        pick = pieceFor(piecesIn(FILE.subarray(look.scan[0], Math.min(FILE.length, look.scan[1] + window)), clocks, look.scan[0]), sec);
        break;
      }
      [low, high] = narrowed(low, high, look.read[0], piecesIn(FILE.subarray(look.read[0], look.read[1]), clocks, look.read[0]), sec);
    }
    const want = pieceFor(all, sec);
    assert.equal(pick.at, want.at, `the piece for ${sec}`);
    assert.ok(reads <= 12, `${reads} reads for ${sec}`);
  }
});

test('the length comes from the last stamps', () => {
  const { clocks } = readHead(FILE);
  const tail = piecesIn(FILE.subarray(FILE.length - 3000), clocks, FILE.length - 3000);
  assert.equal(lengthFrom(tail), TIMES[TIMES.length - 1] + 0.5);
  assert.equal(lengthFrom([]), null);
  assert.equal(lengthFrom([{ at: 0, time: 10 }]), 12);
});
