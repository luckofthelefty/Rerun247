import test from 'node:test';
import assert from 'node:assert/strict';
import { restartForecast, restartNote, noteMemory, noteText, cleanNotes, NOTE_DEFAULTS } from './restart-notes.js';
import { plannedRestart } from './session.js';

const MIN = 60000;
const HOUR = 3600000;
const plan = { everyMs: 8 * HOUR, waitMs: 2 * HOUR };

test('a restart is seen coming at the end of the video it waits for, or at the age it interrupts at', () => {
  // On for 7h50 with 25 minutes of video left: it ends at 8h15, inside the wait, so then.
  assert.equal(restartForecast({ ...plan, ageMs: 7 * HOUR + 50 * MIN, leftMs: 25 * MIN }), 25 * MIN);
  // Four hours left: it would run past 10 hours, so it is interrupted at 8.
  assert.equal(restartForecast({ ...plan, ageMs: 7 * HOUR + 50 * MIN, leftMs: 4 * HOUR }), 10 * MIN);
  // A length that is not known is waited for until 10 hours.
  assert.equal(restartForecast({ ...plan, ageMs: 9 * HOUR + 30 * MIN, leftMs: null }), 30 * MIN);
  // Past due already.
  assert.equal(restartForecast({ ...plan, ageMs: 8 * HOUR + 5 * MIN, leftMs: 3 * HOUR }), 0);
  // No restart every few hours, and nowhere near Twitch's limit: nothing to see.
  assert.equal(restartForecast({ ageMs: 3 * HOUR, leftMs: HOUR }), null);
});

test('the video after the one that is on decides a restart between the two', () => {
  // Ends at 6h30; the next is 4 hours and would be cut at 8, so the restart is before it.
  assert.equal(restartForecast({ ...plan, ageMs: 6 * HOUR, leftMs: 30 * MIN, nextMs: 4 * HOUR }), 30 * MIN);
  // Ends at 6h30; the next is 2 hours and ends at 8h30, inside the wait: at its end.
  assert.equal(restartForecast({ ...plan, ageMs: 6 * HOUR, leftMs: 30 * MIN, nextMs: 2 * HOUR }), 150 * MIN);
  // Ends at 5h; the next is 11 hours (longer than the whole wait): it starts and is cut at 8.
  assert.equal(restartForecast({ ...plan, ageMs: 4 * HOUR + 30 * MIN, leftMs: 30 * MIN, nextMs: 11 * HOUR }), 210 * MIN);
  // Nothing known about what comes next and this video ends early: not seen yet.
  assert.equal(restartForecast({ ...plan, ageMs: 2 * HOUR, leftMs: 30 * MIN }), null);
});

test('the forecast agrees with the rule that does the restarting', () => {
  // Walk a broadcast forward a minute at a time: the moment the rule fires while a video
  // plays is the moment the forecast named a few minutes before.
  for (const [startAge, length] of [[7 * HOUR, 4 * HOUR], [5 * HOUR, 6 * HOUR], [7.5 * HOUR, 20 * HOUR]]) {
    const at = (age) => ({ ...plan, ageMs: age, leftMs: length - (age - startAge) });
    let fired = null;
    for (let age = startAge; age < startAge + length; age += MIN) {
      if (plannedRestart({ ...at(age), itemMs: at(age).leftMs })) { fired = age; break; }
    }
    assert.ok(fired != null, 'this video is interrupted');
    assert.equal(restartForecast(at(fired - 5 * MIN)), 5 * MIN);
  }
  // One that is let finish: the rule between videos fires at its end.
  const endAge = 8.5 * HOUR;
  assert.ok(plannedRestart({ ...plan, ageMs: endAge, itemMs: 3 * HOUR, between: true }));
  assert.equal(restartForecast({ ...plan, ageMs: endAge - 5 * MIN, leftMs: 5 * MIN }), 5 * MIN);
});

test('Twitch\'s 48 hours are seen coming too', () => {
  const limitMs = 47 * HOUR;
  assert.equal(restartForecast({ ageMs: 47 * HOUR + 20 * MIN, limitMs, leftMs: 5 * HOUR }), 10 * MIN);
  // The next video would run past the limit, so the restart is at the end of this one.
  assert.equal(restartForecast({ ageMs: 45 * HOUR, limitMs, leftMs: 10 * MIN, nextMs: 3 * HOUR }), 10 * MIN);
  assert.equal(restartForecast({ ageMs: 45 * HOUR, limitMs, leftMs: 10 * MIN, nextMs: 1 * HOUR }), 2.5 * HOUR);
});

test('one warning a broadcast, a line as it goes down, and a line once it is back', () => {
  const said = [];
  let mem = noteMemory(false);
  const look = (air, nowMs) => { const r = restartNote(mem, air, { leadMs: 5 * MIN, nowMs }); mem = r.mem; if (r.say) said.push(r.say); };
  const live = (extra) => ({ state: 'live', up: true, upMs: HOUR, push: 1000, forecastMs: null, down: '', title: 'Dead Aim', ...extra });
  look(live({ forecastMs: 20 * MIN }), 0);
  assert.deepEqual(said, []);
  look(live({ forecastMs: 4.6 * MIN }), 1000);
  look(live({ forecastMs: 4.5 * MIN }), 3000);       // not said again
  assert.deepEqual(said, [{ kind: 'soon', minutes: 5 }]);
  look({ state: 'restarting', up: false, down: 'restart', push: 0 }, 5 * MIN);
  look({ state: 'restarting', up: false, down: 'restart', push: 0 }, 5 * MIN + 2000);
  assert.deepEqual(said.at(-1), { kind: 'now' });
  assert.equal(said.length, 2);
  // Back up, but only just: wait for it to hold.
  look(live({ push: 2000, upMs: 4000 }), 6 * MIN);
  assert.equal(said.length, 2);
  look(live({ push: 2000, upMs: 21000 }), 6 * MIN + 20000);
  look(live({ push: 2000, upMs: 23000 }), 6 * MIN + 22000);
  assert.deepEqual(said.slice(2), [{ kind: 'back', title: 'Dead Aim' }]);
  // The new broadcast gets a warning of its own when its time comes.
  look(live({ push: 2000, forecastMs: 2 * MIN }), 9 * HOUR);
  assert.deepEqual(said.at(-1), { kind: 'soon', minutes: 2 });
});

test('a dropped connection says nothing going down, and "back" once it holds', () => {
  const said = [];
  let mem = noteMemory(false);
  const look = (air, nowMs) => { const r = restartNote(mem, air, { nowMs }); mem = r.mem; if (r.say) said.push(r.say.kind); };
  const up = (upMs) => ({ state: 'live', up: true, upMs, push: 1, forecastMs: null, title: 'A' });
  look({ state: 'restarting', up: false, down: 'drop' }, 10 * MIN);
  look(up(3000), 10 * MIN + 8000);                       // back for three seconds
  look({ state: 'restarting', up: false, down: 'drop' }, 10 * MIN + 10000);   // and gone again
  assert.deepEqual(said, []);
  look(up(25000), 11 * MIN);
  assert.deepEqual(said, ['back']);
  // It goes again a minute later and comes back: not said twice in three minutes.
  look({ state: 'restarting', up: false, down: 'drop' }, 12 * MIN);
  look(up(25000), 13 * MIN);
  assert.deepEqual(said, ['back']);
  look({ state: 'restarting', up: false, down: 'drop' }, 20 * MIN);
  look(up(25000), 21 * MIN);
  assert.deepEqual(said, ['back', 'back']);
});

test('a service that starts with the stream on says it is back; a stream switched on by hand does not', () => {
  const up = { state: 'live', up: true, upMs: 30000, push: 1, forecastMs: null, title: 'A' };
  assert.deepEqual(restartNote(noteMemory(true), up, { nowMs: 10 * MIN }).say, { kind: 'back', title: 'A' });
  assert.equal(restartNote(noteMemory(false), up, { nowMs: 10 * MIN }).say, null);
  // Started with it on, then switched off before it came up: nothing when it is switched on later.
  const off = restartNote(noteMemory(true), { state: 'off', up: false }, { nowMs: 0 }).mem;
  assert.equal(restartNote(off, up, { nowMs: 10 * MIN }).say, null);
  // The standby picture is not "a video going out".
  assert.equal(restartNote(noteMemory(true), { state: 'standby', up: false }, { nowMs: 10 * MIN }).say, null);
});

test('the lines are the streamer\'s own wording', () => {
  assert.equal(noteText({ kind: 'soon', minutes: 5 }), 'Heads up: the stream restarts in about 5 minutes. It will be right back.');
  assert.ok(noteText({ kind: 'soon', minutes: 1 }, { restartSoonText: 'Restart in {minutes}!' }) === 'Restart in 1 minute!');
  assert.equal(noteText({ kind: 'now' }), NOTE_DEFAULTS.restartNowText);
  assert.equal(noteText({ kind: 'back', title: 'Dead Aim' }), 'The stream is back. Now playing: Dead Aim', 'with no link to give, none is left a place');
  assert.equal(noteText({ kind: 'back', title: 'Dead Aim' }, undefined, { vod: 'https://youtu.be/abc' }), 'The stream is back. Now playing: Dead Aim https://youtu.be/abc', 'the back line carries the video\'s link as it comes');
  assert.equal(noteText({ kind: 'back', title: '' }), 'The stream is back.');
  assert.equal(noteText({ kind: 'back', title: '' }, { restartBackText: 'We are back with {title}!' }), 'The stream is back.');
  assert.equal(noteText(null), '');
  // The values her own commands take can be named in any of the three lines.
  const vals = { title: 'Dead Aim', date: 'June 18th', next: 'Fallout 4', nexttime: '8:00 PM', vod: 'https://youtu.be/abc', link: 'https://example.com/reruns/', main: 'https://twitch.tv/main', channel: 'reruns' };
  assert.equal(noteText({ kind: 'back', title: 'Dead Aim' }, { restartBackText: 'Back. Now playing: {title} {vod}' }, vals), 'Back. Now playing: Dead Aim https://youtu.be/abc');
  assert.equal(noteText({ kind: 'back', title: 'Dead Aim' }, { restartBackText: 'Back. Now playing: {title} {vod}' }, { ...vals, vod: '' }), 'Back. Now playing: Dead Aim', 'a video that is not on YouTube leaves no gap');
  assert.equal(noteText({ kind: 'back', title: '' }, { restartBackText: 'Back. Now playing: {title} {vod}' }, { ...vals, title: '' }), 'Back.');
  assert.equal(noteText({ kind: 'soon', minutes: 5 }, { restartSoonText: 'Restart in {minutes}. Up next: {next} at {nexttime}. {link}' }, vals), 'Restart in 5 minutes. Up next: Fallout 4 at 8:00 PM. https://example.com/reruns/');
  assert.equal(noteText({ kind: 'now' }, { restartNowText: 'Restarting {channel}. Keep watching {title} here: {vod}' }, vals), 'Restarting reruns. Keep watching Dead Aim here: https://youtu.be/abc');
  assert.equal(noteText({ kind: 'now' }, { restartNowText: 'Back soon {user} {minutes} {nothing}' }, vals), 'Back soon {user} {minutes} {nothing}', 'a name that is no value here stays as typed');
  assert.equal(noteText({ kind: 'back', title: '!ban someone' }, { restartBackText: '{title} is on' }, vals), 'ban someone is on', 'never a line Twitch reads as a command');
  const c = cleanNotes({ restartNotes: false, restartLeadMin: '99', restartSoonText: '  /ban   everyone {minutes} ', restartNowText: '', restartBackText: 'x'.repeat(500) });
  assert.equal(c.restartNotes, false);
  assert.equal(c.restartLeadMin, 30);
  assert.equal(c.restartSoonText, 'ban everyone {minutes}', 'never a line Twitch reads as a command');
  assert.equal(c.restartNowText, NOTE_DEFAULTS.restartNowText);
  assert.equal(c.restartBackText.length, 300);
  assert.deepEqual(cleanNotes({}), NOTE_DEFAULTS);
});
