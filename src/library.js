// The videos that can be played and where they come from, and the downloads kept on disk.
//
// A source is a YouTube channel or playlist, a folder of files on this machine, or the list
// of single videos added by address. A channel's playlists are sources too, added and kept
// in step by themselves (`from` names their channel); they are for scheduling and stay out
// of the rotation, which the channel already feeds. A video belongs to every source that lists it and is
// kept once. Only what is about to play is downloaded; a file that has played is deleted
// when the cache is over its size.
import { createHash, randomBytes } from 'node:crypto';
import { readdirSync, statSync, existsSync, unlinkSync } from 'node:fs';
import { join, extname, basename } from 'node:path';
import { videoId, channelBase, planPlaylists, undetailed, VIDEO_EXTS } from './lib/listing.js';
import { planCopies } from './lib/copies.js';
import { sourceOrder } from './lib/planner.js';
import { readFragmented } from './fragmented.js';
import { downloadPlan, STOP_WHY } from './lib/download-plan.js';

const HOUR = 3600000;
// Between two videos asked about in the background. YouTube turns away an address that asks
// fast, and the downloads go out from the same one.
const DETAIL_GAP_MS = Number(process.env.DETAIL_GAP_MS) || 12000;
const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));
const SINGLES = 'singles';
const newId = () => randomBytes(5).toString('hex');
const safeName = (id) => id.replace(/[^A-Za-z0-9_-]/g, '_');

export function createLibrary({ store, ytdlp, player, log }) {
  const { data } = store;
  const downloads = new Map(); // video id -> { percent, speed (bytes a second), eta (seconds) }
  let current = null;          // the download that is running: { id, stop } (stop: why it is being stopped)
  const paused = () => !!data.downloadsPaused;
  const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));
  function stopDownload(why) {
    if (!current || current.stop) return;
    current.stop = why;
    ytdlp.stopDownload();
  }
  let busy = false;

  const source = (id) => data.sources.find((s) => s.id === id);

  function upsert(found, sourceId, position) {
    const id = found.id;
    const v = data.videos[id] || (data.videos[id] = { id, sources: [], position: {}, enabled: true, plays: 0 });
    for (const k of ['key', 'url', 'title', 'duration', 'approxAt', 'liveAt', 'uploadDate', 'fileAt', 'wasLive', 'local', 'file']) {
      if (found[k] == null || found[k] === '') continue;
      // A list's rough "a month ago" does not replace the upload moment once it is known.
      if (k === 'approxAt' && v.detailed && v.approxAt) continue;
      // While a recording of its own length stands in, the length YouTube gives is kept aside.
      if (k === 'duration' && v.copy && v.copy.own) v.copy.was = found[k];
      else v[k] = found[k];
    }
    if (!v.sources.includes(sourceId)) v.sources.push(sourceId);
    v.position[sourceId] = position;
    return v;
  }

  // Videos a source no longer lists leave it; one left in no source is forgotten, with its file.
  function settle(sourceId, keep) {
    for (const v of Object.values(data.videos)) {
      if (!v.sources.includes(sourceId) || keep.has(v.id)) continue;
      v.sources = v.sources.filter((s) => s !== sourceId);
      delete v.position[sourceId];
      if (!v.sources.length) forget(v);
    }
  }

  function forget(v) {
    if (v.file && !v.local) { try { unlinkSync(v.file); } catch { /* already gone */ } }
    delete data.videos[v.id];
    data.plan.queue = data.plan.queue.filter((id) => id !== v.id);
    data.plan.schedule = data.plan.schedule.filter((e) => e.video !== v.id);
    if (data.plan.held && data.plan.held.videoId === v.id) data.plan.held = null;
  }

  function scanFolder(dir, out = [], depth = 0) {
    if (depth > 6 || out.length >= 20000) return out;
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) scanFolder(full, out, depth + 1);
      else if (VIDEO_EXTS.includes(extname(entry.name).toLowerCase())) out.push(full);
    }
    return out;
  }

  async function refresh(id) {
    const src = source(id);
    if (!src || src.type === SINGLES) return;
    src.refreshing = true;
    try {
      const keep = new Set();
      if (src.type === 'folder') {
        const files = scanFolder(src.path).sort();
        files.forEach((file, i) => {
          const vid = `file:${createHash('sha1').update(file).digest('hex').slice(0, 16)}`;
          const st = statSync(file);
          upsert({ id: vid, title: basename(file, extname(file)), file, local: true, fileAt: Math.floor(st.mtimeMs / 1000) }, id, i);
          keep.add(vid);
        });
        probeNew();
      } else {
        const listing = await ytdlp.list(src.url);
        if (!src.named && listing.title) src.name = listing.title;
        listing.videos.forEach((found, i) => {
          const vid = videoId('youtube', found.key);
          // A playlist lists a Short like any video. One of a channel's own playlists leaves
          // out what is 3 minutes or less and not among the channel's videos: its Shorts.
          const onChannel = src.from && data.videos[vid] && data.videos[vid].sources.includes(src.from);
          if (src.from && !onChannel && found.duration != null && found.duration <= 180) return;
          upsert({ ...found, id: vid }, id, i);
          keep.add(vid);
        });
      }
      settle(id, keep);
      src.count = keep.size;
      src.error = '';
      src.lastRefresh = Date.now();
      log(`${src.name}: ${keep.size} videos`);
    } catch (e) {
      src.error = String(e.message || e).slice(0, 300);
      log(`${src.name}: could not be read (${src.error})`);
    }
    src.refreshing = false;
    store.save();
    if (src.channel && !src.error) await syncPlaylists(src);
  }

  // Makes the channel's playlists sources of their own and reads the new ones.
  async function syncPlaylists(channel) {
    let listed;
    try {
      listed = await ytdlp.playlists(channel.url);
    } catch (e) {
      log(`${channel.name}: its playlists could not be read (${String(e.message || e).slice(0, 200)})`);
      return;
    }
    const plan = planPlaylists(channel, data.sources, listed);
    for (const id of plan.remove) removeSource(id, true);
    for (const p of plan.add) {
      data.sources.push({ id: newId(), type: 'youtube', name: String(p.name || 'Playlist').slice(0, 80), named: false, url: p.url, channel: false, rotation: false, from: channel.id, count: 0, error: '', lastRefresh: 0 });
    }
    // They stand right behind their channel, in the order the channel shows them.
    const place = new Map(plan.order.map((url, i) => [url, i]));
    const own = data.sources.filter((s) => s.from === channel.id).sort((a, b) => (place.get(a.url) ?? 1e9) - (place.get(b.url) ?? 1e9));
    const rest = data.sources.filter((s) => s.from !== channel.id);
    const at = rest.findIndex((s) => s.id === channel.id);
    data.sources = [...rest.slice(0, at + 1), ...own, ...rest.slice(at + 1)];
    if (plan.add.length || plan.remove.length) log(`${channel.name}: ${own.length} playlists${plan.add.length ? `, ${plan.add.length} new` : ''}`);
    store.save();
    for (const s of own) if (!s.lastRefresh && source(s.id)) await refresh(s.id);
  }

  // Files in a folder are measured a few at a time, in the background.
  let probing = false;
  // The list is looked at afresh after every file: a folder added while another is being
  // measured is measured too, where a list taken at the start left its videos at no length.
  async function probeNew() {
    if (probing) return;
    probing = true;
    try {
      const tried = new Set();
      for (;;) {
        const v = Object.values(data.videos).find((x) => x.local && x.duration == null && !tried.has(x.id) && existsSync(x.file));
        if (!v) break;
        tried.add(v.id);
        const p = await player.probe(v.file);
        v.duration = p.duration != null ? Math.round(p.duration) : 0;
        v.hasAudio = p.hasAudio;
        if (!p.hasVideo) v.enabled = false;
        store.save();
      }
    } finally {
      probing = false;
    }
  }

  // When each stream went live. A channel's list only says roughly how old a video is, and
  // the moment itself settles which of two streams of one day came first, so every video is
  // asked about once, one at a time with a pause between.
  let detailing = false;
  async function readDetails() {
    if (detailing) return;
    detailing = true;
    let done = 0;
    let failed = 0;
    try {
      for (const id of undetailed(data.videos)) {
        const v = data.videos[id];
        if (!v || v.detailed) continue;
        try {
          const info = await ytdlp.info(v.url);
          for (const k of ['liveAt', 'uploadDate', 'approxAt']) if (info[k]) v[k] = info[k];
          v.detailed = true;
          delete v.detailTries;
          done += 1;
          failed = 0;
        } catch (e) {
          v.detailTries = (v.detailTries || 0) + 1;
          failed += 1;
          if (failed >= 3) { log(`stream dates: stopped until the next look at the sources (${e.message})`); break; }
        }
        store.save();
        await sleep(DETAIL_GAP_MS);
      }
    } finally {
      detailing = false;
      if (done) log(`stream dates: read for ${done} ${done === 1 ? 'video' : 'videos'}, ${undetailed(data.videos).length} to go`);
    }
  }

  function addSource({ type, url, path, name, rotation }) {
    const src = { id: newId(), type: type === 'folder' ? 'folder' : 'youtube', name: String(name || '').trim().slice(0, 80), rotation: rotation !== false, count: 0, error: '', lastRefresh: 0 };
    if (src.type === 'folder') {
      if (!path || !existsSync(path) || !statSync(path).isDirectory()) throw new Error('That folder was not found on the machine this runs on.');
      src.path = path;
      src.name = src.name || basename(path);
    } else {
      if (!/^https?:\/\//i.test(url || '')) throw new Error('That is not a web address.');
      src.url = channelBase(url) || url.trim();
      src.channel = !!channelBase(url);
    }
    if (data.sources.some((s) => (s.url && s.url === src.url) || (s.path && s.path === src.path))) throw new Error('That is already a source.');
    // A playlist that was removed and is added again by hand belongs to its channel once more.
    for (const c of data.sources) {
      if (!(c.left || []).includes(src.url)) continue;
      c.left = c.left.filter((u) => u !== src.url);
      src.from = c.id;
    }
    src.named = !!src.name;
    src.name = src.name || 'New source';
    data.sources.push(src);
    store.save();
    refresh(src.id);
    return src;
  }

  // gone: its playlist is no longer on YouTube, so there is nothing to keep away.
  function removeSource(id, gone = false) {
    const src = source(id);
    if (!src) return;
    for (const s of data.sources.filter((x) => x.from === id)) removeSource(s.id, true);
    const channel = src.from && source(src.from);
    if (channel && !gone) channel.left = [...new Set([...(channel.left || []), src.url])];
    settle(id, new Set());
    data.sources = data.sources.filter((s) => s.id !== id);
    data.plan.schedule = data.plan.schedule.filter((e) => e.source !== id);
    store.save();
  }

  // One video by its address: a YouTube video outside the channel, a Twitch VOD, anything yt-dlp reads.
  async function addUrl(url) {
    if (!/^https?:\/\//i.test(url || '')) throw new Error('That is not a web address.');
    const info = await ytdlp.info(url.trim());
    if (!info.key) throw new Error('No video was found at that address.');
    if (!source(SINGLES)) data.sources.push({ id: SINGLES, type: SINGLES, name: 'Single videos', rotation: true, count: 0, error: '', lastRefresh: 0 });
    const id = videoId(info.extractor, info.key);
    const v = upsert({ ...info, id, url: info.url || url.trim() }, SINGLES, Date.now());
    v.detailed = true;
    source(SINGLES).count = Object.values(data.videos).filter((x) => x.sources.includes(SINGLES)).length;
    store.save();
    return v;
  }

  // Her own recording of the video, when there is one and its file is there.
  function copyOf(v) {
    return v && v.copy && existsSync(v.copy.file) ? v.copy : null;
  }

  function isReady(v) {
    return !!(v && (copyOf(v) || (v.file && existsSync(v.file))));
  }

  // What to play for a video: her own recording first, else the download.
  function playing(v) {
    const copy = copyOf(v);
    if (copy) return { file: copy.file, pieces: copy.pieces || null, hasAudio: true, own: true };
    return { file: v.file, pieces: null, hasAudio: v.hasAudio !== false, own: false };
  }

  // --- Folders of recordings that stand in for the download ---

  const copies = () => data.copies || (data.copies = []);

  // Looks through the folders and ties each file to its video. A file is measured once and
  // remembered by its size and date.
  let scanning = false;
  let scanAgain = false;
  async function scanCopies() {
    if (scanning) { scanAgain = true; return; }
    scanning = true;
    try {
      for (const folder of copies()) {
        const known = new Map((folder.files || []).map((f) => [f.file, f]));
        let found = [];
        try {
          found = scanFolder(folder.path, [], 4).sort();
          folder.error = '';
        } catch (e) {
          folder.error = 'This folder could not be read.';
          log(`recordings in ${folder.path}: ${String(e.message || e).slice(0, 200)}`);
        }
        const files = [];
        for (const file of found) {
          let st;
          try { st = statSync(file); } catch { continue; }
          const was = known.get(file);
          if (was && was.size === st.size && was.mtime === Math.floor(st.mtimeMs)) { files.push(was); continue; }
          const pieces = await readFragmented(file);
          files.push({
            file, name: basename(file), size: st.size, mtime: Math.floor(st.mtimeMs),
            duration: pieces && pieces.duration ? Math.round(pieces.duration) : null,
            pieces: pieces ? { headBytes: pieces.headBytes, clocks: pieces.clocks, size: pieces.size, start: pieces.start } : null,
          });
        }
        folder.files = files;
        folder.lastScan = Date.now();
      }
      // A file of a playlist's folder that is an ordinary video is measured with ffmpeg, once.
      for (const folder of copies()) {
        if (!folder.playlist) continue;
        for (const f of folder.files) {
          if (f.duration != null || f.pieces || (folder.skip || []).includes(f.name)) continue;
          const p = await player.probe(f.file);
          f.duration = p.duration != null ? Math.round(p.duration) : 0;
        }
      }
      tieCopies();
    } finally {
      scanning = false;
    }
    store.save();
    if (scanAgain) { scanAgain = false; await scanCopies(); }
  }

  // Sets each video's copy from what the folders hold now. Nothing here reads a disk.
  function tieCopies() {
    const plan = planCopies(copies(), data.videos, (id) => sourceOrder(id, data.videos, data.sources));
    for (const v of Object.values(data.videos)) {
      const link = plan.links[v.id];
      if (v.copy && v.copy.own && v.copy.was != null) v.duration = v.copy.was;
      if (link) {
        const own = link.duration > 0;
        v.copy = { file: link.file, folder: link.folder, pieces: link.pieces, covers: link.covers, own, was: own ? v.duration ?? null : null };
        if (own) v.duration = Math.round(link.duration);
      } else {
        delete v.copy;
      }
      if (plan.inside[v.id]) v.inside = plan.inside[v.id]; else delete v.inside;
    }
    for (const folder of copies()) {
      for (const f of folder.files || []) {
        const said = plan.files[f.file] || { videos: [], why: 'no video' };
        f.videos = said.videos;
        f.why = said.why;
      }
      folder.used = (folder.files || []).filter((f) => !f.why).length;
    }
    store.save();
  }

  function addCopies({ path, playlist }) {
    const dir = String(path || '').trim();
    if (!dir || !existsSync(dir) || !statSync(dir).isDirectory()) throw new Error('That folder was not found on the machine this runs on.');
    if (copies().some((c) => c.path === dir)) throw new Error('That folder is already in the list.');
    const folder = { id: newId(), path: dir, playlist: source(playlist) ? playlist : '', skip: [], files: [], used: 0, error: '', lastScan: 0 };
    copies().push(folder);
    store.save();
    scanCopies().catch((e) => log(`recordings: ${e.message}`));
    return folder;
  }

  function updateCopies({ id, playlist, name, skip }) {
    const folder = copies().find((c) => c.id === id);
    if (!folder) throw new Error('That folder is gone.');
    if (typeof playlist === 'string') folder.playlist = source(playlist) ? playlist : '';
    if (typeof name === 'string' && typeof skip === 'boolean') {
      folder.skip = (folder.skip || []).filter((n) => n !== name);
      if (skip) folder.skip.push(name);
    }
    store.save();
    scanCopies().catch((e) => log(`recordings: ${e.message}`));
    return folder;
  }

  function removeCopies(id) {
    data.copies = copies().filter((c) => c.id !== id);
    tieCopies();
  }

  async function fetch(v, height) {
    downloads.set(v.id, { percent: 0 });
    const mine = { id: v.id, stop: '' };
    current = mine;
    log(`downloading: ${v.title}`);
    try {
      let said = 0;
      const got = await ytdlp.download(v.url, store.cacheDir, safeName(v.id), height, (percent, rate = {}) => {
        downloads.set(v.id, { percent, speed: rate.speed || null, eta: rate.eta || null });
        const quarter = Math.floor(percent / 25) * 25;
        if (quarter > said && quarter < 100) { said = quarter; log(`downloading: ${v.title}, ${quarter}%`); }
      });
      if (got.info) {
        for (const k of ['title', 'duration', 'liveAt', 'uploadDate', 'approxAt']) if (got.info[k]) v[k] = got.info[k];
        v.detailed = true;
      }
      const p = await player.probe(got.file);
      if (!p.hasVideo) throw new Error('the download has no picture');
      v.hasAudio = p.hasAudio;
      if (p.duration) v.duration = Math.round(p.duration);
      v.file = got.file;
      v.fileSize = statSync(got.file).size;
      v.fetchedAt = Date.now();
      v.failCount = 0;
      v.failedUntil = 0;
      v.error = '';
      log(`ready: ${v.title} (${(v.fileSize / 1e9).toFixed(1)} GB)`);
    } catch (e) {
      // Stopped on purpose is not the video's fault: it is fetched again when it is needed.
      if (mine.stop) log(`download stopped: ${v.title} (${STOP_WHY[mine.stop] || mine.stop})`);
      else fail(v, String(e.message || e));
    }
    downloads.delete(v.id);
    if (current === mine) current = null;
    store.save();
  }

  // Downloads on hold: the one that is running is stopped and none is started until they
  // are let go again. Kept across a restart.
  function setPaused(on) {
    data.downloadsPaused = !!on;
    store.save();
    log(on ? 'downloads are paused' : 'downloads carry on');
    if (on) stopDownload('paused');
  }

  // Deletes every download and everything part-fetched, but for the videos named (what is
  // on air). Answers how much went.
  async function clearDownloads(keepIds = []) {
    const keep = new Set(keepIds);
    stopDownload('cleared');
    for (let i = 0; i < 50 && current; i += 1) await sleep(100); // until yt-dlp has let go of its files
    let files = 0;
    let bytes = 0;
    const kept = new Set();
    for (const v of Object.values(data.videos)) {
      if (v.local || !v.file) continue;
      if (keep.has(v.id)) { kept.add(basename(v.file)); continue; }
      try { unlinkSync(v.file); } catch { /* gone */ }
      files += 1;
      bytes += v.fileSize || 0;
      v.file = '';
      v.fileSize = 0;
    }
    for (const f of readdirSync(store.cacheDir)) {
      if (kept.has(f)) continue;
      try { unlinkSync(join(store.cacheDir, f)); } catch { /* in use */ }
    }
    store.save();
    log(`downloads deleted: ${files} ${files === 1 ? 'video' : 'videos'}, ${(bytes / 1e9).toFixed(1)} GB`);
    return { files, bytes };
  }

  // A video that cannot be had is left out for a while, longer each time, and tried again later.
  function fail(v, reason) {
    v.failCount = (v.failCount || 0) + 1;
    v.failedUntil = Date.now() + Math.min(24, 2 ** (v.failCount - 1)) * HOUR;
    v.error = reason.slice(0, 300);
    log(`could not use "${v.title}": ${v.error}`);
    store.save();
  }

  // A newer yt-dlp is in use: every video the old one could not fetch is tried again now,
  // not when its wait (up to a day) is over. Files that would not play are left waiting.
  function retryFailed() {
    const waiting = Object.values(data.videos).filter((v) => !v.local && !v.file && v.failedUntil > Date.now());
    for (const v of waiting) { v.failedUntil = 0; v.failCount = 0; v.error = ''; }
    if (waiting.length) { log(`yt-dlp is newer: ${waiting.length} video${waiting.length === 1 ? '' : 's'} it could not fetch will be tried again`); store.save(); }
    return waiting.length;
  }

  function cacheBytes() {
    return Object.values(data.videos).reduce((n, v) => n + (!v.local && v.file ? v.fileSize || 0 : 0), 0);
  }

  // Deletes downloads that are not about to play, the longest unplayed first, until the
  // cache fits. Anything in the cache folder that belongs to no video goes too.
  function prune(wanted, maxBytes) {
    const keep = new Set(wanted);
    const cached = Object.values(data.videos).filter((v) => !v.local && v.file);
    for (const v of cached) if (!existsSync(v.file)) { v.file = ''; v.fileSize = 0; }
    let total = cacheBytes();
    const spare = cached.filter((v) => v.file && !keep.has(v.id)).sort((a, b) => (a.lastPlayed || a.fetchedAt || 0) - (b.lastPlayed || b.fetchedAt || 0));
    for (const v of spare) {
      if (total <= maxBytes) break;
      try { unlinkSync(v.file); } catch { /* gone */ }
      total -= v.fileSize || 0;
      v.file = '';
      v.fileSize = 0;
    }
    // A part-finished download of a video that is still wanted stays, so it can be picked up again.
    const known = new Set(Object.values(data.videos).filter((v) => v.file && !v.local).map((v) => basename(v.file)));
    const starts = wanted.map((id) => `${safeName(id)}.`);
    for (const f of readdirSync(store.cacheDir)) {
      if (known.has(f) || starts.some((p) => f.startsWith(p))) continue;
      try { unlinkSync(join(store.cacheDir, f)); } catch { /* in use */ }
    }
    store.save();
  }

  // Called every few seconds with the videos that are coming, in order: the first one that
  // is not on disk is downloaded. One download at a time.
  async function work(wanted, settings) {
    const can = (id) => { const v = data.videos[id]; return !!v && !v.local && !v.inside && !isReady(v) && !(v.failedUntil > Date.now()); };
    // Looked at while a download runs too: it is stopped when another video is needed first.
    const plan = downloadPlan({ wanted, can, current: current ? current.id : '', paused: paused() });
    if (plan.stop) stopDownload(plan.stop);
    if (busy) return;
    busy = true;
    try {
      prune(wanted, settings.cacheMaxGB * 1e9);
      if (plan.start) await fetch(data.videos[plan.start], settings.height);
    } finally {
      busy = false;
    }
  }

  async function refreshAll(maxAgeMs = 0) {
    // By id and looked up again each time: reading a channel adds and removes its playlists.
    const done = new Set();
    for (;;) {
      const s = data.sources.find((x) => !done.has(x.id));
      if (!s) break;
      done.add(s.id);
      if (Date.now() - (s.lastRefresh || 0) >= maxAgeMs) await refresh(s.id);
    }
    // The lists may have changed which videos there are; the recordings are tied again.
    await scanCopies();
    readDetails().catch((e) => log(`stream dates: ${e.message}`));
  }

  for (const s of data.sources) s.refreshing = false;
  scanCopies().catch((e) => log(`recordings: ${e.message}`));

  return { addSource, removeSource, refresh, refreshAll, addUrl, isReady, playing, fail, retryFailed, work, downloads, cacheBytes, setPaused, clearDownloads, close: () => stopDownload('closing'), get paused() { return paused(); }, get downloading() { return current ? current.id : ''; }, addCopies, updateCopies, removeCopies, scanCopies, copies, playlists: (url) => ytdlp.playlists(url), source };
}
