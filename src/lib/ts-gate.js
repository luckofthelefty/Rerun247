// The first moments of each video on its way to the pusher, put in an order the pusher joins
// cleanly.
//
// Every video starts its own run of times at zero, and the pusher (ffmpeg) moves each new run
// to carry on from the one before, at the first packet it meets whose time has gone back.
// That only comes out right when nothing of the old video is still on its way: ffmpeg hands
// on a video frame once it has seen the start of the next one, so the old video's last frame
// is still waiting when the new video begins. When sound from the new video got there first
// the move was made, the old frame was then moved too, a whole video too far, and the new
// video's own frames were moved a second time behind it: a hole in the stream as long as the
// video that had just ended. It happened whenever the encoder used no B-frames, since then
// the sound leads (measured with one track and with three, ffmpeg 6.1 and 9.1).
//
// So the start of a video is let through in this order: every video track's first two
// frames, which brings out what was waiting, and only then the sound and everything after.
// It is the same packets, a few of them a frame or two later in the file than they were.
// Anything unexpected opens the gate, and what went in comes out unchanged.
import { Transform } from 'node:stream';

const PACKET = 188;
const SYNC = 0x47;
export const FIRST_PID = 0x100; // where ffmpeg's MPEG-TS writer starts numbering the streams
const PMT_PIDS = 0x1000;        // from here up it is the tables, which are never held

// video: how many video tracks the feeder writes. They are its first streams, so their
// packet ids are FIRST_PID and up (the feeder maps the video before the sound).
// push(chunk) and end() return the pieces to pass on, in order.
export function createGate({ video = 1, max = 4 * 1024 * 1024 } = {}) {
  let rest = null;       // the start of a packet that has not all arrived yet
  let open = false;
  let held = [];
  let heldBytes = 0;
  const starts = new Array(Math.max(1, video)).fill(0); // frames begun on each video track
  const release = (out) => { open = true; for (const p of held) out.push(p); held = []; heldBytes = 0; };

  return {
    get open() { return open; },
    push(chunk) {
      if (open) return [chunk];
      const data = rest ? Buffer.concat([rest, chunk]) : chunk;
      rest = null;
      const out = [];
      let i = 0;
      while (!open && i + PACKET <= data.length) {
        const pkt = data.subarray(i, i + PACKET);
        if (pkt[0] !== SYNC) { release(out); break; } // not what was expected: hands off
        i += PACKET;
        const pid = ((pkt[1] & 0x1f) << 8) | pkt[2];
        if (pid < FIRST_PID || pid >= PMT_PIDS) { out.push(pkt); continue; }
        const track = pid - FIRST_PID;
        if (track >= starts.length) { held.push(pkt); heldBytes += PACKET; } else {
          if (pkt[1] & 0x40) starts[track] += 1;
          if (starts[track] >= 3) { held.push(pkt); heldBytes += PACKET; } else {
            out.push(pkt);
            if (starts.every((n) => n >= 2)) release(out);
          }
        }
        if (heldBytes > max) release(out);
      }
      if (open) { if (i < data.length) out.push(data.subarray(i)); } else if (i < data.length) rest = Buffer.from(data.subarray(i));
      return out;
    },
    end() {
      const out = [];
      release(out);
      if (rest) out.push(rest);
      rest = null;
      return out;
    },
  };
}

// The same as a stream to pipe a feeder through.
export function gateStream(opts) {
  const gate = createGate(opts);
  return new Transform({
    transform(chunk, _enc, done) {
      if (gate.open) return done(null, chunk);
      for (const piece of gate.push(chunk)) this.push(piece);
      return done();
    },
    flush(done) {
      for (const piece of gate.end()) this.push(piece);
      done();
    },
  });
}
