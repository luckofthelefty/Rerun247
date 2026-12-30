// Recordings already on this machine that stand in for the download from YouTube. Pure.
//
// A folder of them is looked through, and each file is tied to the video it is a copy of:
//   1. by the YouTube id at the end of its name, which is how yt-dlp names a download
//      ("Minecraft_Monday_April_20th_glsyQYVNr1s.mp4", "..._-tCfAVRlix4_fixed.mp4");
//   2. for a folder given as the recordings of one playlist, by order and length: the files
//      in name order against the playlist's episodes in theirs. A stream kept whole can cover
//      several videos, because YouTube cuts a stream off at 12 hours and the rest was put up
//      as a second part. The file then plays once for all of them: it is tied to the first,
//      and the others are marked as being inside it.
// A file that fits nothing is left alone, and so is one the list of names to leave out holds.

// The YouTube id a file's name ends in, or ''.
export function idInName(name) {
  const stem = String(name || '').replace(/\.[A-Za-z0-9]{2,5}$/, '').replace(/[ _-]fixed$/i, '').replace(/\]$/, '');
  if (stem.length < 12) return '';
  const id = stem.slice(-11);
  return /^[A-Za-z0-9_-]{11}$/.test(id) && /[_ .[-]/.test(stem[stem.length - 12]) ? id : '';
}

// May a file of this length be the whole stream these videos (their lengths added up) were
// made from. The videos cannot run longer than the stream, give or take ten minutes, and a
// stream is not taken to be more than twice what was put up of it.
function fits(fileSec, videosSec) {
  return videosSec <= fileSec + 600 && fileSec <= videosSec * 2 + 3600;
}

// Lines files up with videos, both in order: for each file the videos it covers, [] for a
// file that goes with none. files: [{ duration }], videos: [{ id, duration }], lengths in
// seconds. Among all the ways to do it in order, the one that leaves the least time
// unaccounted for: a file or a video left over counts in full, a pairing by how far apart
// the two lengths are.
export function matchByLength(files, videos, maxGroup = 6) {
  const n = files.length;
  const m = videos.length;
  if (!n || !m || n * m > 400000) return files.map(() => []);
  const cost = Array.from({ length: n + 1 }, () => new Float64Array(m + 1));
  const how = Array.from({ length: n + 1 }, () => new Int32Array(m + 1)); // -1 skip file, -2 skip video, k group of k
  for (let j = 1; j <= m; j += 1) { cost[0][j] = cost[0][j - 1] + videos[j - 1].duration; how[0][j] = -2; }
  for (let i = 1; i <= n; i += 1) {
    const len = files[i - 1].duration;
    cost[i][0] = cost[i - 1][0] + len;
    how[i][0] = -1;
    for (let j = 1; j <= m; j += 1) {
      let best = cost[i - 1][j] + len;
      let pick = -1;
      const skipVideo = cost[i][j - 1] + videos[j - 1].duration;
      if (skipVideo < best) { best = skipVideo; pick = -2; }
      let sum = 0;
      for (let k = 1; k <= maxGroup && k <= j; k += 1) {
        sum += videos[j - k].duration;
        if (!fits(len, sum)) continue;
        const paired = cost[i - 1][j - k] + Math.abs(len - sum);
        if (paired < best) { best = paired; pick = k; }
      }
      cost[i][j] = best;
      how[i][j] = pick;
    }
  }
  const out = files.map(() => []);
  let i = n;
  let j = m;
  while (i > 0 || j > 0) {
    const pick = how[i][j];
    if (pick === -1) i -= 1;
    else if (pick === -2) j -= 1;
    else {
      out[i - 1] = videos.slice(j - pick, j).map((v) => v.id);
      i -= 1;
      j -= pick;
    }
  }
  return out;
}

// What every file of the folders is a copy of.
//   folders: [{ id, playlist, skip: [names], files: [{ file, name, duration, pieces }] }]
//   videos:  the library's videos by id
//   order:   (sourceId) => that playlist's video ids as episodes
// Answers { links, inside, files }:
//   links[videoId]  = { file, folder, pieces, duration, covers: [ids] }
//   inside[videoId] = the id of the video whose file holds it
//   files[file]     = { videos: [ids], why } with why '' when in use, else 'left out',
//                     'no video', 'not measured' or 'taken' (another file already stands for it)
export function planCopies(folders, videos, order = () => []) {
  const links = {};
  const inside = {};
  const files = {};
  const used = (id) => !!links[id] || !!inside[id];
  for (const folder of folders || []) {
    const skip = new Set(folder.skip || []);
    // A repaired file ("_fixed") is taken before the one it was made from.
    const list = [...(folder.files || [])].sort((a, b) => Number(/fixed\.[^.]+$/i.test(b.name)) - Number(/fixed\.[^.]+$/i.test(a.name)) || (a.name < b.name ? -1 : 1));
    const loose = [];
    for (const f of list) {
      if (skip.has(f.name)) { files[f.file] = { videos: [], why: 'left out' }; continue; }
      const id = idInName(f.name);
      const vid = id && videos[`yt:${id}`] ? `yt:${id}` : '';
      if (!vid) { loose.push(f); continue; }
      if (used(vid)) { files[f.file] = { videos: [vid], why: 'taken' }; continue; }
      links[vid] = { file: f.file, folder: folder.id, pieces: f.pieces || null, duration: null, covers: [] };
      files[f.file] = { videos: [vid], why: '' };
    }
    const episodes = folder.playlist ? order(folder.playlist).map((id) => videos[id]).filter((v) => v && !used(v.id) && v.duration > 0) : [];
    const measured = loose.filter((f) => f.duration > 0).sort((a, b) => (a.name < b.name ? -1 : 1));
    for (const f of loose) files[f.file] = { videos: [], why: !folder.playlist || f.duration > 0 ? 'no video' : 'not measured' };
    if (!episodes.length || !measured.length) continue;
    // A copy's own length replaces the video's while it is tied, so the length YouTube gave is asked for.
    const groups = matchByLength(measured, episodes.map((v) => ({ id: v.id, duration: (v.copy && v.copy.was) || v.duration })));
    measured.forEach((f, i) => {
      const [lead, ...rest] = groups[i];
      if (!lead) return;
      links[lead] = { file: f.file, folder: folder.id, pieces: f.pieces || null, duration: f.duration, covers: rest };
      for (const id of rest) inside[id] = lead;
      files[f.file] = { videos: groups[i], why: '' };
    });
  }
  return { links, inside, files };
}
