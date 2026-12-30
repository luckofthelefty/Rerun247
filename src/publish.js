// Sends the week to the public schedule page, which lives on her website and not at home:
// a small copy (names, titles, times) is posted there whenever it changes. Nothing on the
// home network is opened to the outside for it.
import { weekShowings, publicSchedule, scheduleKey } from './lib/public-schedule.js';
import { showKind } from './lib/shows.js';

const MIN = 60000;

export function createPublisher({ store, engine, twitch, log }) {
  const { data } = store;
  const state = { lastOk: 0, error: '', sent: 0 };
  let lastKey = '';
  let lastTry = 0;
  let busy = false;

  function build(now = Date.now()) {
    const s = data.settings;
    // Only what is not a showing and not a random stream is left out: a video queued by hand.
    const showings = weekShowings({ videos: data.videos, sources: data.sources, rows: engine.week().filter((g) => g.entryId || g.random) }, now);
    // An episode that is on as a showing is named with its series.
    const cur = engine.nowInfo();
    const inShows = cur && cur.from === 'schedule' ? ((data.videos[cur.videoId] || {}).sources || []) : [];
    const show = data.sources.find((x) => inShows.includes(x.id) && !x.channel && showKind(x.name).kind === 'series' && data.plan.schedule.some((e) => e.source === x.id));
    const next = cur ? engine.nextInfo() : null;
    const doc = publicSchedule({ showings, current: cur && { ...cur, show: show ? show.name : '' }, next, channel: twitch.login, main: s.chat.mainChannel, whole: !!s.randomWhole, nowMs: now });
    doc.onAir = ['live', 'standby', 'restarting'].includes(engine.status.state);
    return doc;
  }

  // Sent when it says something new, and every ten minutes regardless: the page takes a copy
  // older than 25 minutes to mean the service has stopped, and says nothing is on.
  async function send(force = false) {
    const s = data.settings;
    if (!s.publishUrl || !s.publishKey || busy) return false;
    const now = Date.now();
    const doc = build(now);
    const hook = s.alerts && s.alertsUrl ? s.alertsUrl : 'off';
    const key = `${s.publishUrl}\n${hook}\n${s.alertsMention}\n${scheduleKey(doc)}`;
    if (!force) {
      if (state.error && now - lastTry < 5 * MIN) return false;
      if (key === lastKey && now - state.lastOk < 10 * MIN) return false;
    }
    busy = true;
    lastTry = now;
    try {
      const res = await fetch(s.publishUrl, {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(15000),
        // X-Alerts: where the check on the web server sends its own alert when it stops hearing from here.
        headers: { 'Content-Type': 'application/json', 'X-Key': s.publishKey, 'X-Alerts': hook, 'X-Alerts-Mention': s.alertsMention || '' },
        body: JSON.stringify(doc),
      });
      if (!res.ok) throw new Error(`the page's address answered ${res.status}`);
      lastKey = key;
      state.lastOk = Date.now();
      state.sent += 1;
      if (state.error) log('schedule page: sending works again');
      state.error = '';
      return true;
    } catch (e) {
      const said = String(e.message || e).slice(0, 200);
      if (said !== state.error) log(`schedule page: could not send the week: ${said}`);
      state.error = said;
      return false;
    } finally {
      busy = false;
    }
  }

  let timer = null;
  return {
    start() { timer = setInterval(() => send().catch(() => {}), MIN); setTimeout(() => send().catch(() => {}), 20000); },
    stop() { clearInterval(timer); },
    send,
    build,
    status: () => ({ on: !!(data.settings.publishUrl && data.settings.publishKey), lastOk: state.lastOk, error: state.error, sent: state.sent }),
  };
}
