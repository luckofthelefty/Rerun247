// Watches the service and says when something is wrong: a message to the notification
// address in Settings (a Discord webhook) when a problem has lasted, a reminder while it
// goes on, and one when it is over. It also starts the broadcast over when Twitch has shown
// nothing for ten minutes, and keeps a note of when the service was last alive, so a start
// can say whether the stop before it was on purpose. The rules are in lib/alerts.js.
import { statfs } from 'node:fs/promises';
import { readFileSync, writeFileSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { problemsOf, stepAlerts, shouldRevive, startLine, hookBody } from './lib/alerts.js';

const MIN = 60000;
const HOUR = 3600000;

export function createAlerts({ store, engine, twitch, chat, publisher, machine = null, log, tickMs = 30000, send = null, clock = () => Date.now() }) {
  const { data } = store;
  const file = join(store.dir, 'alive.json');
  const startedAt = clock();
  const state = { error: '', sent: 0, lastSentAt: 0, problems: [], lastReviveAt: 0 };
  let mem = {};
  let queue = [];
  let busy = false;
  let wantedBefore = !!data.settings.streaming;
  let disk = { at: 0, freeGB: NaN };
  let aliveAt = 0;

  const hook = () => (data.settings.alerts ? data.settings.alertsUrl : '');

  // One message to the address. Throws with what went wrong.
  const post = send || (async (url, body) => {
    const res = await fetch(url, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(10000), headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    if (!res.ok) throw new Error(`the address answered ${res.status}`);
  });

  async function flush() {
    const url = hook();
    if (!url) { queue = []; state.error = ''; return; }
    if (busy) return;
    busy = true;
    try {
      while (queue.length) {
        const m = queue[0];
        await post(url, hookBody(url, m.kind, m.text, data.settings.alertsMention));
        queue.shift();
        state.sent += 1;
        state.lastSentAt = clock();
        if (state.error) log('alerts: sending works again');
        state.error = '';
      }
    } catch (e) {
      const said = String(e.message || e).slice(0, 200);
      if (said !== state.error) log(`alerts: could not send a message: ${said}`);
      state.error = said;
      queue = queue.slice(-20); // what could not be sent waits for the next look, the newest twenty at most
    } finally {
      busy = false;
    }
  }

  const say = (kind, text) => { queue.push({ kind, text }); log(`alert (${kind}): ${text}`); };

  function alive(clean) {
    try {
      writeFileSync(`${file}.tmp`, JSON.stringify({ startedAt, seenAt: clock(), clean }));
      renameSync(`${file}.tmp`, file);
    } catch (e) { log(`alerts: could not write ${file}: ${e.message}`); }
  }

  async function freeGB(now) {
    if (now - disk.at > 5 * MIN) {
      disk.at = now;
      try { const f = await statfs(store.cacheDir); disk.freeGB = (f.bavail * f.bsize) / 1e9; } catch { disk.freeGB = NaN; }
    }
    return disk.freeGB;
  }

  async function snapshot(now) {
    const s = data.settings;
    const st = engine.status;
    const h = engine.health();
    const t = twitch.status();
    const c = chat.status();
    const p = publisher.status();
    return {
      nowMs: now, wanted: !!s.streaming, state: st.state, note: st.note, gapSec: engine.gapSec(),
      toTwitch: h.toTwitch, pushAgeMs: h.pushAgeMs,
      twitchConnected: t.connected, twitchNeedsLogin: t.needsLogin,
      twitchSaysLive: st.twitch ? !!st.twitch.live : null, twitchAnswerAgeMs: st.twitchAt ? now - st.twitchAt : undefined,
      chatOn: !!(s.chat && s.chat.on), chatConnected: c.link === 'on', chatNote: c.note,
      publishOn: p.on, publishError: p.error, publishLastOk: p.lastOk, startedAt,
      diskFreeGB: await freeGB(now),
      cpuC: machine ? machine.current().cpuC : null,
      speed: machine ? machine.steadySpeed() : null,
    };
  }

  async function tick() {
    const now = clock();
    const s = data.settings;
    const snap = await snapshot(now);
    const problems = problemsOf(snap);
    const r = stepAlerts(mem, problems, now, { remindMs: s.alertsRemindHours * HOUR });
    mem = r.mem;
    for (const m of r.send) say(m.kind, m.text);
    state.problems = problems.map((p) => ({ id: p.id, title: p.title, text: p.text, since: mem[p.id].since, told: !!mem[p.id].toldAt }));

    // The main switch being turned is said once, whoever turned it.
    if (!!s.streaming !== wantedBefore) {
      wantedBefore = !!s.streaming;
      say('note', wantedBefore ? 'The stream was switched on.' : 'The stream was switched off, from the control page or by a command in chat.');
    }

    // The watchdog: sending for a good while and Twitch shows nothing, so start the broadcast over.
    if (s.streaming && snap.toTwitch && shouldRevive({ nowMs: now, notLiveSince: engine.status.notLiveSince || 0, pushAgeMs: snap.pushAgeMs, lastReviveAt: state.lastReviveAt })) {
      state.lastReviveAt = now;
      say('note', 'Twitch has not shown the channel live for ten minutes while the service was sending. The broadcast is being started over.');
      engine.revive();
    }

    if (now - aliveAt >= MIN) { aliveAt = now; alive(false); }
    await flush();
  }

  let timer = null;
  return {
    start() {
      let last = null;
      try { last = JSON.parse(readFileSync(file, 'utf8')); } catch { /* a first start */ }
      alive(false);
      aliveAt = clock();
      say('note', startLine(last, clock(), !!data.settings.streaming));
      timer = setInterval(() => tick().catch((e) => log(`alerts: ${e.message}`)), tickMs);
      setTimeout(() => flush().catch(() => {}), 5000);
    },
    // A stop on purpose: the next start says so.
    stop() { clearInterval(timer); alive(true); },
    tick,
    // A message sent now, to see that the address works. Answers { ok, error }.
    async test() {
      const url = hook();
      if (!url) return { ok: false, error: data.settings.alertsUrl ? 'Alerts are switched off.' : 'There is no address to send to yet.' };
      try {
        await post(url, hookBody(url, 'test', 'This is a test from the rerun service. Alerts will arrive like this.', data.settings.alertsMention));
        state.sent += 1;
        state.lastSentAt = clock();
        state.error = '';
        return { ok: true, error: '' };
      } catch (e) {
        state.error = String(e.message || e).slice(0, 200);
        return { ok: false, error: state.error };
      }
    },
    status: () => ({ on: !!hook(), error: state.error, sent: state.sent, lastSentAt: state.lastSentAt, waiting: queue.length, problems: state.problems, lastReviveAt: state.lastReviveAt }),
  };
}
