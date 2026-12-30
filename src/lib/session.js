// Twitch ends a broadcast at 48 hours, so the stream is ended and started again before then,
// between two videos when that can be done. Pure.

const HOUR = 3600000;

// How long the broadcast has run. Twitch's own start time is the one that counts when it is
// known; our own start is the stand-in until then.
export function sessionAgeMs(nowMs, { pushStartedAt, twitchStartedAt } = {}) {
  const start = twitchStartedAt || pushStartedAt;
  return start ? Math.max(0, nowMs - start) : 0;
}

// Before a video starts: would it run past the limit? A stream that only just started is
// left alone, or a video longer than the limit would restart it for ever.
export function restartBefore({ ageMs, itemMs, limitMs }) {
  if (ageMs < HOUR) return false;
  return ageMs + (itemMs || 0) > limitMs;
}

// While a video plays: has the limit been passed anyway (a length that was not known, a
// long standby)? The video carries on from the same spot afterwards.
export function restartNow({ ageMs, limitMs }) {
  return ageMs > limitMs + 30 * 60000;
}

// A restart on purpose every so many hours, well inside Twitch's limit (everyMs; 0 is none).
// It is done between two videos when it can be:
//   between videos   once the broadcast is that old; or up to the wait earlier, when the
//                    video about to start would still be on past the age plus the wait and
//                    so would be interrupted
//   while one plays  it is let finish when it is over by the age plus the wait (itemMs is
//                    what is left of it); one that runs longer is interrupted at the age,
//                    and carries on from the same spot afterwards. A length that is not
//                    known is waited for until the age plus the wait.
// A stream that only just started is left alone.
export function plannedRestart({ ageMs, everyMs, waitMs = 0, itemMs = null, between = false }) {
  if (!(everyMs > 0) || ageMs < Math.min(HOUR, everyMs / 2)) return false;
  const latest = everyMs + Math.max(0, waitMs);
  const known = Number.isFinite(itemMs) && itemMs > 0;
  if (between) {
    if (ageMs >= everyMs) return true;
    return known && ageMs >= everyMs - Math.max(0, waitMs) && ageMs + itemMs > latest && itemMs <= latest;
  }
  if (ageMs < everyMs) return false;
  return known ? ageMs + itemMs > latest : ageMs >= latest;
}

// When the planned restart falls for a broadcast of this age: { from, by } as times from
// now in ms, or null with none planned.
export function plannedWindow({ ageMs, everyMs, waitMs = 0 }) {
  if (!(everyMs > 0)) return null;
  return { from: Math.max(0, everyMs - ageMs), by: Math.max(0, everyMs + Math.max(0, waitMs) - ageMs) };
}

export function limitMs(hours) {
  const h = Number(hours);
  return (Number.isFinite(h) ? Math.min(47.25, Math.max(1, h)) : 47) * HOUR;
}

// After a restart Twitch should report a new start time. The same one as before means the
// break was too short for Twitch to end the broadcast, so the next one is longer.
export function nextGapSec({ gapSec, before, after }) {
  if (before && after && before === after) return Math.min(600, Math.max(150, gapSec * 2));
  return gapSec;
}
