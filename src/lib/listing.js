// Reading what yt-dlp lists for a channel or playlist. Pure.

const isShort = (e) => /\/shorts\//.test(e.url || '');

// A channel comes back as one list per tab (Videos, Live, Shorts) and a playlist as a flat
// list. Shorts are left out, and so is anything that is live now or has not happened yet.
export function readListing(json) {
  const out = [];
  const seen = new Set();
  const walk = (node, tab) => {
    for (const e of node.entries || []) {
      if (!e) continue;
      if (e.entries) { walk(e, e.title || ''); continue; }
      if (!e.id || seen.has(e.id)) continue;
      if (/ - Shorts$/.test(tab) || isShort(e)) continue;
      if (e.live_status === 'is_upcoming' || e.live_status === 'is_live') continue;
      if (!e.title || /^\[(private|deleted) video\]$/i.test(e.title)) continue; // a playlist still lists what is gone
      seen.add(e.id);
      out.push({
        key: e.id,
        url: e.url || e.webpage_url || '',
        title: e.title || '',
        duration: Number.isFinite(e.duration) ? Math.round(e.duration) : null,
        approxAt: e.release_timestamp || e.timestamp || null,
        wasLive: e.live_status === 'was_live',
      });
    }
  };
  walk(json || {}, '');
  return { title: (json && json.title) || '', channel: (json && json.channel) || '', videos: out };
}

// A channel's playlists page: each entry is a playlist to add as a source.
export function readPlaylists(json) {
  return ((json && json.entries) || [])
    .filter((e) => e && e.url && /[?&]list=/.test(e.url))
    .map((e) => ({ title: e.title || 'Playlist', url: e.url }));
}

// A channel brings its playlists along as sources of their own, so each can be scheduled
// like a show. What has to change so the sources match the channel's playlists page:
//   add     playlists that are not a source yet ({ url, name }); one the streamer removed
//           (channel.left) is not brought back
//   remove  ids of sources that came from this channel and whose playlist is gone. Nothing
//           is removed on an empty answer, which is more likely a failed read.
//   order   the playlists' addresses in the channel's own order
export function planPlaylists(channel, sources, listed) {
  const have = new Set((sources || []).map((s) => s.url).filter(Boolean));
  const left = new Set(channel.left || []);
  const urls = new Set((listed || []).map((p) => p.url));
  return {
    add: (listed || []).filter((p) => !have.has(p.url) && !left.has(p.url)).map((p) => ({ url: p.url, name: p.title })),
    remove: urls.size ? (sources || []).filter((s) => s.from === channel.id && !urls.has(s.url)).map((s) => s.id) : [],
    order: (listed || []).map((p) => p.url),
  };
}

// The parts of one video's full details that are kept.
export function readInfo(info) {
  const i = info || {};
  return {
    title: i.title || '',
    duration: Number.isFinite(i.duration) ? Math.round(i.duration) : null,
    liveAt: i.release_timestamp || null,
    uploadDate: i.upload_date || '',
    approxAt: i.timestamp || null,
    extractor: (i.extractor_key || i.extractor || '').toLowerCase(),
    key: i.id || '',
    url: i.webpage_url || i.original_url || '',
  };
}

// A list only says roughly how old a video is ("a month ago"). The videos whose full details
// still have to be asked for one by one, which is where the moment a stream went live is:
// the ones in a playlist first, since those are the ones played in an order.
export function undetailed(videos, maxTries = 3) {
  return Object.values(videos || {})
    .filter((v) => v && !v.local && !v.detailed && /^https?:\/\//.test(v.url || '') && (v.detailTries || 0) < maxTries)
    .sort((a, b) => (b.sources || []).length - (a.sources || []).length || (a.id < b.id ? -1 : 1))
    .map((v) => v.id);
}

export function videoId(extractor, key) {
  const ex = String(extractor || '').toLowerCase();
  return ex.startsWith('youtube') ? `yt:${key}` : `${ex || 'url'}:${key}`;
}

// The same channel address whichever way it was pasted, without a tab on the end.
export function channelBase(url) {
  const m = String(url || '').match(/^(https?:\/\/(?:www\.)?youtube\.com\/(?:@[^/?#]+|channel\/[^/?#]+|c\/[^/?#]+|user\/[^/?#]+))/i);
  return m ? m[1] : '';
}

export const VIDEO_EXTS = ['.mp4', '.mkv', '.mov', '.webm', '.flv', '.ts', '.m4v', '.avi'];
