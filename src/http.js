// The control page and the calls it makes. One user, on the home network; a password can be
// set on the page (Settings) or with ADMIN_PASSWORD.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import { join, extname, normalize } from 'node:path';
import { cleanSettings, publicSettings, QUALITY_PRESETS } from './lib/settings.js';
import { cleanEntry, nextOccurrence, playable, nextEpisodes, guide, sourceOrder } from './lib/planner.js';
import { videoDate, videoTitle, streamTitle } from './lib/titles.js';
import { limitMs, plannedWindow } from './lib/session.js';
import { rankOf } from './lib/chat-commands.js';
import { showsFor } from './lib/shows.js';
import { speedText, leftText } from './lib/download-text.js';

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.woff': 'font/woff' };

export function createHttp({ store, engine, library, twitch, player, chat, publisher, alerts = { status: () => ({ on: false, problems: [] }), test: async () => ({ ok: false, error: 'Alerts are not running.' }) }, machine = null, auth = { set: false, fromEnv: false, check: () => true, valid: () => true, issue: () => '', change() {} }, folders = { root: '', list() { throw new Error('No folder of videos is connected to this install.'); } }, installer = null, onSettings = () => {}, logs, log, publicDir }) {
  const { data } = store;
  const wait = (ms) => new Promise((r) => { setTimeout(r, ms); });
  // Wrong passwords are answered slowly, and after many in a row not at all for a while.
  let wrong = [];
  const tooMany = () => { wrong = wrong.filter((t) => Date.now() - t < 600000); return wrong.length >= 20; };
  const cookie = (res) => res.setHeader('Set-Cookie', `ao=${auth.issue()}; HttpOnly; SameSite=Strict; Path=/; Max-Age=31536000`);

  const send = (res, code, body) => {
    res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(body));
  };
  const fail = (res, code, message) => send(res, code, { error: message });

  function readBody(req) {
    return new Promise((resolve, reject) => {
      let raw = '';
      req.on('data', (d) => { raw += d; if (raw.length > 1e6) reject(new Error('too large')); });
      req.on('end', () => { try { resolve(raw ? JSON.parse(raw) : {}); } catch { reject(new Error('That was not JSON.')); } });
      req.on('error', reject);
    });
  }

  function signedIn(req) {
    if (!auth.set) return true;
    const m = /(?:^|;\s*)ao=([a-z0-9.]+)/.exec(req.headers.cookie || '');
    return !!m && auth.valid(m[1]);
  }

  const planCtx = () => ({ videos: data.videos, sources: data.sources, nowMs: Date.now(), minSec: data.settings.minMinutes * 60, graceMs: data.settings.scheduleGraceMin * 60000 });
  const brief = (v) => v && ({ id: v.id, title: videoTitle(v), date: videoDate(v), duration: v.duration ?? null, own: !!(v.copy && library.isReady(v)) });

  // A video's picture, straight from YouTube. Files on this machine have none.
  const thumb = (v) => (v && v.key && String(v.id).startsWith('yt:') ? `https://i.ytimg.com/vi/${v.key}/mqdefault.jpg` : '');

  function state() {
    const s = data.settings;
    const st = engine.status;
    const dl = (id) => {
      const v = data.videos[id];
      const d = library.downloads.get(id);
      return { ready: library.isReady(v), percent: d ? d.percent : null, rate: d ? [speedText(d.speed), leftText(d.eta)].filter(Boolean).join(', ') : '', error: v && v.failedUntil > Date.now() ? v.error : '' };
    };
    const ageMs = engine.age();
    return {
      now: Date.now(),
      status: {
        state: st.state, note: st.note, current: st.current, streamTitle: st.streamTitle,
        paused: st.paused, tagHidden: engine.tagHidden,
        liveSince: st.twitchStartedAt || st.pushStartedAt || 0,
        ageMs,
        restartBy: st.pushStartedAt ? Date.now() + limitMs(s.sessionHours) - ageMs : 0,
        // The restart on purpose every few hours, when there is one: the stretch of time it falls in.
        restartPlan: st.pushStartedAt ? ((w) => w && { from: Date.now() + w.from, by: Date.now() + w.by })(plannedWindow({ ageMs, everyMs: s.restartEveryHours * 3600000, waitMs: s.restartWaitHours * 3600000 })) : null,
        lastRestartAt: st.lastRestartAt,
        twitch: st.twitch,
        enhanced: st.enhanced,
        encoder: st.encoder || null,
      },
      upcoming: engine.upcoming(6).map((p) => ({ ...brief(data.videos[p.videoId]), from: p.from, startsAt: p.startsAt, ...dl(p.videoId) })),
      queue: data.plan.queue.map((id) => brief(data.videos[id])).filter(Boolean),
      schedule: data.plan.schedule.map((e) => ({
        id: e.id, at: e.at, repeat: e.repeat, mode: e.mode,
        source: e.source || '', episodes: e.episodes || 0, again: e.again || [], againMaxMin: e.againMaxMin || 0, fill: !!e.fill,
        what: e.source ? ((library.source(e.source) || {}).name || 'A removed playlist') : videoTitle(data.videos[e.video]),
        next: nextOccurrence(e, Date.now()) || null,
      })).sort((a, b) => (a.next || 9e15) - (b.next || 9e15)),
      // The week ahead as a programme guide, and where each playlist stands.
      guide: engine.week().map((g) => ({
        entryId: g.entryId, at: g.at, startsAt: g.startsAt, skipped: g.skipped, noRoom: !!g.noRoom, mode: g.mode, whole: g.whole, source: g.source || '', again: g.again || 0,
        ...(g.entryId ? {} : { other: g.random ? 'random' : g.from || 'queue' }),
        name: g.source ? (library.source(g.source) || {}).name || '' : '',
        videos: g.videoIds.slice(0, 3).map((id) => brief(data.videos[id])).filter(Boolean),
        count: g.videoIds.length,
        seconds: g.seconds,
      })),
      marks: Object.fromEntries(data.sources.filter((x) => x.type !== 'singles').map((x) => {
        const id = nextEpisodes(data.plan.marks, x.id, 1, planCtx()).ids[0];
        return [x.id, id ? brief(data.videos[id]) : null];
      })),
      held: data.plan.held && data.videos[data.plan.held.videoId] ? { ...brief(data.videos[data.plan.held.videoId]), position: data.plan.held.position } : null,
      sources: data.sources,
      // Folders of recordings that play in place of the download, with what each file stands for.
      copies: library.copies().map((c) => ({
        id: c.id, path: c.path, playlist: c.playlist || '', error: c.error || '', used: c.used || 0, lastScan: c.lastScan || 0,
        files: (c.files || []).map((f) => ({
          name: f.name, size: f.size, duration: f.duration ?? null, why: f.why || '',
          videos: (f.videos || []).filter((id) => data.videos[id]).map((id) => videoTitle(data.videos[id])),
        })),
      })),
      settings: publicSettings(s),
      presets: QUALITY_PRESETS,
      twitch: twitch.status(),
      chat: chat.status(),
      publish: publisher.status(),
      alerts: alerts.status(),
      machine: machine ? machine.current() : null,
      // Whether the page has a password, the folder of videos that can be looked through,
      // yt-dlp (optional), and the clock the schedule goes by.
      auth: { set: auth.set, fromEnv: auth.fromEnv },
      media: { root: folders.root },
      ytdlp: installer ? installer.status() : { version: '', installing: false, error: '', canInstall: false },
      zone: new Intl.DateTimeFormat().resolvedOptions().timeZone,
      platform: process.platform,
      canEnhance: !!engine.canEnhance,
      // How the broadcast stands for the chat bot's lines around a restart, the forecast included.
      air: engine.air(),
      history: data.history.slice(0, 25),
      cache: { bytes: library.cacheBytes(), maxBytes: s.cacheMaxGB * 1e9 },
      downloads: { paused: !!library.paused, current: library.downloading && data.videos[library.downloading] ? { ...brief(data.videos[library.downloading]), ...dl(library.downloading) } : null },
      counts: { videos: Object.keys(data.videos).length, playable: Object.values(data.videos).filter((v) => playable(v, Date.now(), s.minMinutes * 60)).length },
      logs: logs.slice(-80),
    };
  }

  const routes = {
    'GET /api/state': () => state(),
    // The last hour of the stream and the machine, a sample every 15 seconds.
    'GET /api/machine/history': () => (machine ? machine.history() : []),
    // The playlists as shows, for the Schedule page: how many episodes, and which is next.
    'GET /api/shows': () => showsFor({ sources: data.sources, videos: data.videos, marks: data.plan.marks, nowMs: Date.now(), minSec: data.settings.minMinutes * 60 }).map((x) => ({
      ...x,
      next: x.next ? { ...brief(data.videos[x.next]), thumb: thumb(data.videos[x.next]) } : null,
    })),
    'GET /api/videos': () => Object.values(data.videos).map((v) => ({
      id: v.id, title: v.title, titleOverride: v.titleOverride || '', date: videoDate(v), dateOverride: v.dateOverride || '',
      duration: v.duration ?? null, sources: v.sources, enabled: v.enabled !== false, plays: v.plays || 0,
      lastPlayed: v.lastPlayed || 0, ready: library.isReady(v), local: !!v.local, own: !!v.copy, inside: v.inside ? (data.videos[v.inside] ? videoTitle(data.videos[v.inside]) : 'another video') : '', sort: v.liveAt || v.approxAt || v.fileAt || 0,
      error: v.failedUntil > Date.now() ? v.error : '',
    })),
    'POST /api/settings': (b) => {
      const was = data.settings;
      data.settings = cleanSettings(b, data.settings);
      store.save();
      onSettings();
      engine.nudge();
      if (['titleTemplate', 'dateStyle', 'category'].some((k) => was[k] !== data.settings[k])) engine.retitle();
      return { settings: publicSettings(data.settings) };
    },
    'POST /api/preview-title': (b) => {
      const v = data.videos[b.videoId] || Object.values(data.videos)[0] || { title: 'Phasmophobia with friends', liveAt: Date.now() / 1000 };
      return { title: streamTitle(b.titleTemplate || data.settings.titleTemplate, v, b.dateStyle || data.settings.dateStyle) };
    },
    'POST /api/sources': (b) => ({ source: library.addSource(b) }),
    // The folders inside the connected folder of videos, for choosing one.
    'POST /api/folders': (b) => folders.list(b.path),
    'POST /api/ytdlp/install': async () => { if (!installer) throw new Error('yt-dlp cannot be installed here.'); return { version: await installer.install() }; },
    'POST /api/sources/update': (b) => {
      const src = library.source(b.id);
      if (!src) throw new Error('That source is gone.');
      if (typeof b.rotation === 'boolean') src.rotation = b.rotation;
      if (typeof b.name === 'string' && b.name.trim()) { src.name = b.name.trim().slice(0, 80); src.named = true; }
      store.save();
      return { source: src };
    },
    'POST /api/sources/remove': (b) => { library.removeSource(b.id); return {}; },
    'POST /api/sources/refresh': (b) => { if (b.id) library.refresh(b.id); else library.refreshAll(); return {}; },
    'POST /api/copies': (b) => ({ folder: library.addCopies(b).id }),
    'POST /api/copies/update': (b) => ({ folder: library.updateCopies(b).id }),
    'POST /api/copies/remove': (b) => { library.removeCopies(b.id); return {}; },
    'POST /api/copies/scan': () => { library.scanCopies(); return {}; },
    'POST /api/playlists': async (b) => ({ playlists: await library.playlists(b.url) }),
    'POST /api/videos/add': async (b) => ({ video: brief(await library.addUrl(b.url)) }),
    'POST /api/videos/update': (b) => {
      const v = data.videos[b.id];
      if (!v) throw new Error('That video is gone.');
      if (typeof b.enabled === 'boolean') v.enabled = b.enabled;
      if (typeof b.titleOverride === 'string') v.titleOverride = b.titleOverride.trim().slice(0, 140);
      if (typeof b.dateOverride === 'string') v.dateOverride = /^\d{4}-\d\d-\d\d$/.test(b.dateOverride) ? b.dateOverride : '';
      if (b.retry) { v.failedUntil = 0; v.failCount = 0; v.error = ''; }
      store.save();
      // A new title or date for the video that is on goes to Twitch now.
      if ((typeof b.titleOverride === 'string' || typeof b.dateOverride === 'string') && engine.status.current && engine.status.current.videoId === v.id) engine.retitle();
      return {};
    },
    'POST /api/queue': (b) => {
      if (!data.videos[b.videoId]) throw new Error('That video is gone.');
      if (b.now) engine.playNow(b.videoId);
      else if (b.front) data.plan.queue = [b.videoId, ...data.plan.queue.filter((id) => id !== b.videoId)];
      else if (!data.plan.queue.includes(b.videoId)) data.plan.queue.push(b.videoId);
      store.save();
      return {};
    },
    // A row of the Up next list dragged to another place. ids is the list the page showed.
    'POST /api/upnext/move': (b) => {
      const done = engine.moveNext(Array.isArray(b.ids) ? b.ids.map(String).slice(0, 50) : [], Number(b.from), Number(b.to));
      if (done.error) throw new Error(done.error);
      return {};
    },
    // Downloads on hold or let go, and every download deleted but what is on air.
    'POST /api/downloads': (b) => { library.setPaused(b.paused === true); engine.nudge(); return { paused: !!library.paused }; },
    'POST /api/downloads/clear': async () => {
      const on = [engine.status.current && engine.status.current.videoId, data.resume && data.resume.videoId].filter(Boolean);
      return library.clearDownloads(on);
    },
    'POST /api/queue/remove': (b) => { data.plan.queue = data.plan.queue.filter((id) => id !== b.videoId); store.save(); return {}; },
    'POST /api/schedule': (b) => {
      const entry = cleanEntry(b, () => randomBytes(5).toString('hex'));
      if (!entry) throw new Error('Pick a video or playlist and a time.');
      if (entry.video && !data.videos[entry.video]) throw new Error('That video is gone.');
      if (entry.source && !library.source(entry.source)) throw new Error('That playlist is gone.');
      data.plan.schedule.push(entry);
      store.save();
      return { entry };
    },
    // Where a playlist stands: the episode its next showing starts with.
    'POST /api/marks': (b) => {
      if (!library.source(b.source)) throw new Error('That playlist is gone.');
      const v = data.videos[b.videoId];
      if (!v || !(v.sources || []).includes(b.source)) throw new Error('That video is not in the playlist.');
      data.plan.marks = { ...(data.plan.marks || {}), [b.source]: v.id };
      store.save();
      return {};
    },
    'POST /api/episodes': (b) => {
      if (!library.source(b.source)) throw new Error('That playlist is gone.');
      return {
        byHand: !!(library.source(b.source).order || []).length,
        episodes: sourceOrder(b.source, data.videos, data.sources).map((id) => data.videos[id])
          .map((v) => ({ ...brief(v), playable: playable(v, Date.now(), data.settings.minMinutes * 60) })),
      };
    },
    // The episodes of a playlist in an order set by hand; an empty list goes back to the order read from the titles.
    'POST /api/sources/order': (b) => {
      const src = library.source(b.id);
      if (!src) throw new Error('That playlist is gone.');
      const order = Array.isArray(b.order) ? [...new Set(b.order.map(String))].filter((id) => data.videos[id] && data.videos[id].sources.includes(src.id)).slice(0, 5000) : [];
      if (order.length) src.order = order; else delete src.order;
      store.save();
      return {};
    },
    'POST /api/held/clear': () => { data.plan.held = null; store.save(); return {}; },
    'POST /api/schedule/remove': (b) => { data.plan.schedule = data.plan.schedule.filter((e) => e.id !== b.id); store.save(); return {}; },
    'POST /api/skip': () => { engine.skip(); return {}; },
    // The same controls the chat bot's moderator commands use.
    'POST /api/pause': () => ({ done: engine.pauseAir('the control page') }),
    'POST /api/play': () => ({ done: engine.resumeAir() }),
    'POST /api/start-over': () => ({ done: engine.seekTo(0) !== null }),
    'POST /api/previous': () => ({ title: engine.previous() }),
    // A command as if it had been typed in chat, for trying the bot without Twitch. What a
    // moderator command does, it really does.
    'POST /api/chat/try': async (b) => chat.handle(String(b.text || '').slice(0, 500), { name: 'the control page', rank: rankOf(b.as || (b.mod === true ? 'mod' : 'everyone')) }),
    'POST /api/publish': async () => ({ sent: await publisher.send(true), ...publisher.status() }),
    // Exactly what the public page is sent.
    'GET /api/publish/preview': () => publisher.build(),
    'POST /api/restart': () => { engine.restart(); return {}; },
    'POST /api/alerts/test': async () => alerts.test(),
    // who: 'bot' for the chat bot's account; anything else is the rerun channel's own.
    'POST /api/twitch/connect': async (b) => twitch.connect(b.who === 'bot' ? 'bot' : 'channel'),
    'POST /api/twitch/disconnect': (b) => { twitch.disconnect(b.who === 'bot' ? 'bot' : 'channel'); return {}; },
    // The channel sign-in was made with the bot's account: it becomes the bot's.
    'POST /api/twitch/to-bot': () => { twitch.ownerToBot(); return {}; },
  };

  async function serveFile(res, urlPath) {
    const rel = normalize(urlPath === '/' ? '/index.html' : urlPath).replace(/^([/\\]|\.\.)+/, '');
    try {
      const body = await readFile(join(publicDir, rel));
      // The vendored files never change under the same name; the page's own files are always checked.
      const cache = /^vendor[/\\]/.test(rel) ? 'public, max-age=604800' : 'no-cache';
      res.writeHead(200, { 'Content-Type': TYPES[extname(rel)] || 'application/octet-stream', 'Cache-Control': cache });
      res.end(body);
    } catch {
      res.writeHead(404, { 'Content-Type': 'text/plain' });
      res.end('Not found');
    }
  }

  const server = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x');
    try {
      if (req.method === 'POST' && url.pathname === '/api/login') {
        const b = await readBody(req);
        if (!auth.set) return send(res, 200, {});
        if (tooMany()) return fail(res, 429, 'Too many wrong passwords. Wait ten minutes and try again.');
        if (auth.check(String(b.password || ''))) {
          cookie(res);
          return send(res, 200, {});
        }
        wrong.push(Date.now());
        await wait(700);
        return fail(res, 401, 'That is not the password.');
      }
      // A new password for the page, or none again. The one in use has to be given.
      if (req.method === 'POST' && url.pathname === '/api/password') {
        if (!signedIn(req)) return fail(res, 401, 'password');
        if (!/^application\/json/.test(req.headers['content-type'] || '')) return fail(res, 415, 'JSON only');
        const b = await readBody(req);
        if (auth.set && !auth.fromEnv) {
          if (tooMany()) return fail(res, 429, 'Too many wrong passwords. Wait ten minutes and try again.');
          if (!auth.check(String(b.current || ''))) { wrong.push(Date.now()); await wait(700); return fail(res, 400, 'That is not the password in use now.'); }
        }
        auth.change(String(b.next || ''));
        if (auth.set) cookie(res);
        log(auth.set ? 'the page has a new password' : 'the page has no password any more');
        return send(res, 200, { set: auth.set });
      }
      if (url.pathname.startsWith('/api/')) {
        if (!signedIn(req)) return fail(res, 401, 'password');
        // A page on another site must not be able to press the buttons.
        if (req.method === 'POST' && !/^application\/json/.test(req.headers['content-type'] || '')) return fail(res, 415, 'JSON only');
        const handler = routes[`${req.method} ${url.pathname}`];
        if (!handler) return fail(res, 404, 'No such call.');
        const body = req.method === 'POST' ? await readBody(req) : {};
        return send(res, 200, (await handler(body)) || {});
      }
      if (req.method !== 'GET') return fail(res, 405, 'GET only');
      // The stream as it plays, for a player such as VLC on the home network: the same
      // MPEG-TS the broadcast is made from. A viewer that falls behind loses pieces, so one
      // slow player never holds the broadcast up. With a password set, add ?pw=<password>.
      if (url.pathname === '/preview.ts') {
        if (!signedIn(req) && !auth.check(url.searchParams.get('pw') || '')) return fail(res, 401, 'password');
        if (!player.pusher) {
          res.writeHead(503, { 'Content-Type': 'text/plain; charset=utf-8' });
          return res.end('The stream is off. Start it on the control page first.');
        }
        res.writeHead(200, { 'Content-Type': 'video/mp2t', 'Cache-Control': 'no-store' });
        const untap = player.tap((chunk) => { if (res.writableLength < 8e6) res.write(chunk); });
        res.on('close', untap);
        res.on('error', untap);
        return undefined;
      }
      return serveFile(res, url.pathname);
    } catch (e) {
      if (!/gone|Pick|not a|already|not found|No video|Client ID|was not|password|connected|installed/i.test(e.message)) log(`page: ${e.message}`);
      return fail(res, 400, String(e.message || e).slice(0, 300));
    }
  });
  return server;
}
