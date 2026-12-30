// What the chat bot says around a restart of the broadcast: a warning a few minutes before
// one that can be seen coming, a line as it goes down, and a line once it is back. Pure.
// Asked for by the owner on 2026-12-30: viewers saw the stream end with no word about it.

const MIN = 60000;
const HOUR = 3600000;

export const NOTE_DEFAULTS = {
  restartNotes: true,
  restartLeadMin: 5,
  restartSoonText: 'Heads up: the stream restarts in about {minutes}. It will be right back.',
  restartNowText: 'The stream is restarting now. It will be right back.',
  restartBackText: 'The stream is back. Now playing: {title} {vod}',
};

// How long until the broadcast is restarted on purpose, in ms, or null when none can be seen
// coming. It follows the rules of lib/session.js for a video that is playing now:
//   ageMs    how long the broadcast has been on
//   everyMs  the restart every so many hours (0 is none), waitMs how long a video is waited for
//   limitMs  the age Twitch's 48 hours are kept under
//   leftMs   what is left of the video that is on, or null when its length is not known
//   nextMs   the length of the video after it, or null when that is not known
// A showing that cuts in, a skip or a settings change move the restart and cannot be seen
// from here, so this is a forecast.
export function restartForecast({ ageMs, everyMs = 0, waitMs = 0, limitMs = Infinity, leftMs = null, nextMs = null }) {
  const known = Number.isFinite(leftMs) && leftMs >= 0;
  const next = Number.isFinite(nextMs) && nextMs > 0 ? nextMs : null;
  const endAge = known ? ageMs + leftMs : null;
  const found = [];
  if (everyMs > 0) {
    const latest = everyMs + Math.max(0, waitMs);
    if (!known) found.push(latest - ageMs);                    // waited for until the age plus the wait
    else if (endAge > latest) found.push(everyMs - ageMs);     // interrupted at the age
    else if (endAge >= everyMs) found.push(leftMs);            // let finish, restarted at its end
    else if (next && endAge >= everyMs - Math.max(0, waitMs) && endAge + next > latest && next <= latest) found.push(leftMs); // the next one would be interrupted, so before it
    else if (next && endAge + next > latest) found.push(everyMs - ageMs);   // during the next video
    else if (next && endAge + next >= everyMs) found.push(leftMs + next);   // at the end of the next video
  }
  if (Number.isFinite(limitMs)) {
    found.push(limitMs + 30 * MIN - ageMs);                    // past the limit whatever is on
    if (known && next && endAge >= HOUR && endAge + next > limitMs) found.push(leftMs); // the next video would run past it
  }
  if (!found.length) return null;
  return Math.max(0, Math.min(...found));
}

// One look at the broadcast. `mem` is what the looks before left (start with noteMemory()).
//   air  { state, up, upMs, push, forecastMs, down, title }
//          state       the engine's state
//          up          a video is going out
//          upMs        for how long this one has, since the broadcast or the video began
//          push        when this broadcast began (tells one broadcast from the next)
//          forecastMs  restartForecast for it, or null
//          down        while restarting: 'restart' (on purpose) or 'drop' (the connection went)
// Answers { mem, say } where say is null or { kind: 'soon', minutes } | { kind: 'now' } | { kind: 'back', title }.
export function noteMemory(streamingAtStart = false) {
  // A service that starts with the stream switched on is coming back from an update or a reboot.
  return { warnedPush: 0, downSaid: false, wasDown: !!streamingAtStart, backAt: 0 };
}
const SETTLE_MS = 20000;   // "back" is said once a video has been going out this long: a connection that drops at once says nothing
const BACK_GAP_MS = 3 * MIN; // and not twice within this, for a connection that comes and goes

export function restartNote(mem, air, { leadMs = 5 * MIN, nowMs = Date.now() } = {}) {
  const m = { ...mem };
  if (air.state === 'off' || air.state === 'needs-key') {
    // Switched off by hand: nothing to say now or when it is switched on again.
    m.wasDown = false;
    m.downSaid = false;
    return { mem: m, say: null };
  }
  if (air.state === 'restarting') {
    m.wasDown = true;
    if (air.down === 'restart' && !m.downSaid) { m.downSaid = true; return { mem: m, say: { kind: 'now' } }; }
    return { mem: m, say: null };
  }
  if (!air.up) return { mem: m, say: null };
  if (m.wasDown) {
    if (air.upMs < SETTLE_MS) return { mem: m, say: null };
    m.wasDown = false;
    m.downSaid = false;
    if (nowMs - m.backAt < BACK_GAP_MS) return { mem: m, say: null };
    m.backAt = nowMs;
    return { mem: m, say: { kind: 'back', title: air.title || '' } };
  }
  if (air.forecastMs != null && air.forecastMs <= leadMs && m.warnedPush !== air.push) {
    m.warnedPush = air.push;
    return { mem: m, say: { kind: 'soon', minutes: Math.max(1, Math.round(air.forecastMs / MIN)) } };
  }
  return { mem: m, say: null };
}

// The line for a note, from the streamer's own wording. {minutes} reads "5 minutes" or
// "1 minute"; a line that names {title} with no title known ends before it.
// What a line can name besides {minutes}: what the streamer's own commands take, less the
// two about who typed a command, since nobody typed anything.
export const NOTE_VALUES = ['title', 'date', 'next', 'nexttime', 'vod', 'link', 'main', 'channel'];
const NOTE_KEYS = { soon: 'restartSoonText', now: 'restartNowText', back: 'restartBackText' };

// The words of a line with its values filled in. One that is empty leaves nothing, and a
// name that is not a value stays as typed.
export function noteText(say, texts = NOTE_DEFAULTS, values = {}) {
  if (!say || !NOTE_KEYS[say.kind]) return '';
  const key = NOTE_KEYS[say.kind];
  let text = String(texts[key] || NOTE_DEFAULTS[key]);
  const v = { ...values };
  if (say.kind === 'soon') v.minutes = `${say.minutes} ${say.minutes === 1 ? 'minute' : 'minutes'}`;
  if (say.kind === 'back') {
    v.title = say.title || v.title || '';
    // With no title the sentence that names it is left off, and what came before it stays.
    if (!v.title) text = text.replace(/(?:^|(?<=[.!?])\s+)[^.!?]*\{title\}.*$/i, '').trim() || 'The stream is back.';
  }
  const known = (k) => (k === 'minutes' ? say.kind === 'soon' : NOTE_VALUES.includes(k));
  const out = text.replace(/\{([a-z]+)\}/gi, (all, k) => (known(k.toLowerCase()) ? String(v[k.toLowerCase()] ?? '') : all));
  return plain(out);
}

const plain = (text) => String(text || '').replace(/\s+/g, ' ').trim().replace(/^[\s/.!\\]+/, '');
// The settings as they may be saved. An emptied line goes back to its starting wording.
export function cleanNotes(r = {}) {
  const lead = Math.round(Number(r.restartLeadMin));
  const line = (key) => plain(r[key]).slice(0, 300) || NOTE_DEFAULTS[key];
  return {
    restartNotes: r.restartNotes !== false,
    restartLeadMin: Number.isFinite(lead) ? Math.min(30, Math.max(1, lead)) : NOTE_DEFAULTS.restartLeadMin,
    restartSoonText: line('restartSoonText'),
    restartNowText: line('restartNowText'),
    restartBackText: line('restartBackText'),
  };
}
