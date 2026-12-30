// What to make of a video whose picture was tried on the graphics chip. Pure.
//
// The chip can refuse a file (a form it does not decode, a driver that will not start), and a
// chain that is wrong for the machine can also end at once with no error and no picture. Both
// look the same from here: the try got nowhere. Such a video is played again the software
// way; one that got going is left to the usual rules, whatever ended it.
export const GPU_STRIKES = 3;   // this many in a row and the chip is left alone
const NOWHERE_SEC = 5;          // a try that wrote less than this got nowhere
const WORKED_SEC = 30;          // one that wrote this much shows the chip works

// Whether a video on the chip is being made too slowly to be watched. `marks` are moments
// of the run, oldest first, each { at (ms), sec (seconds of video written by then) }. It is
// behind when, over the last `windowMs`, less than 93 seconds of video were written for every
// 100 that passed. Never said before a whole window has gone by. Two minutes at 93 is eight
// seconds short: a disk that takes five seconds to wake does not trip it, a chip that makes
// nine frames of every ten does.
export const SLOW_WINDOW_MS = 120000;
export function fellBehind(marks, windowMs = SLOW_WINDOW_MS) {
  if (!marks || marks.length < 2) return false;
  const last = marks[marks.length - 1];
  const first = marks.find((m) => last.at - m.at <= windowMs) || last;
  const before = marks[marks.indexOf(first) - 1];
  // The mark just outside the window is the one to measure from, so the stretch is a full window.
  if (!before) return false;
  return (last.sec - before.sec) / ((last.at - before.at) / 1000) < 0.93;
}

//   reason  why the try stopped (ended, failed, or what stopped it from outside)
//   played  seconds it wrote
//   left    seconds the file had left when it started, or null when that is not known
// Answers 'worked', 'again' (play it the software way now) or 'leave' (no verdict).
export function gpuVerdict({ reason, played, left = null }) {
  const sec = Number(played) || 0;
  if (sec >= WORKED_SEC) return 'worked';
  if (reason === 'failed') return sec < NOWHERE_SEC ? 'again' : 'leave';
  // "Ended" with nothing written, on a file that had more than that to give.
  if (reason === 'ended' && sec < NOWHERE_SEC && !(left != null && left < NOWHERE_SEC * 2)) return 'again';
  return 'leave';
}
