// Looking through the folder of videos the compose file connects (/media in the container),
// so a folder is chosen on the page by pressing it and never by typing a path.
import { readdirSync, statSync } from 'node:fs';
import { extname, join, resolve, sep } from 'node:path';
import { insideRoot, parentInside, shownPath } from './lib/folders.js';
import { VIDEO_EXTS } from './lib/listing.js';

const LOOK_AT_MOST = 4000;   // files and folders read for one count; past that it says "or more"

export function createFolders({ root: given = process.env.MEDIA_ROOT || '/media' } = {}) {
  const root = resolve(given);
  // MEDIA_ROOT=off: no connected folder (the Windows app, where any folder can be chosen).
  const there = () => { if (given === 'off') return false; try { return statSync(root).isDirectory(); } catch { return false; } };
  const isVideo = (name) => VIDEO_EXTS.includes(extname(name).toLowerCase());
  const hidden = (name) => /^[.$]/.test(name) || name === 'System Volume Information';
  const read = (dir) => { try { return readdirSync(dir, { withFileTypes: true }); } catch { return []; } };

  // How many videos a folder holds, the folders inside it included.
  function count(dir, budget, depth = 0) {
    let n = 0;
    for (const e of read(dir)) {
      if (budget.left-- <= 0) { budget.more = true; break; }
      if (e.isDirectory()) { if (depth < 6 && !hidden(e.name)) n += count(join(dir, e.name), budget, depth + 1); } else if (isVideo(e.name)) n += 1;
    }
    return n;
  }
  const counted = (dir) => { const budget = { left: LOOK_AT_MOST, more: false }; const videos = count(dir, budget); return { videos, more: budget.more }; };

  function list(asked) {
    if (!there()) throw new Error('No folder of videos is connected to this install.');
    const path = insideRoot(root, asked, sep);
    const folders = read(path).filter((e) => e.isDirectory() && !hidden(e.name))
      .map((e) => ({ name: e.name, path: join(path, e.name), ...counted(join(path, e.name)) }))
      .sort((a, b) => a.name.localeCompare(b.name, 'en', { numeric: true, sensitivity: 'base' }));
    return { root, path, shown: shownPath(root, path, sep), up: parentInside(root, path, sep), ...counted(path), folders };
  }

  return { get root() { return there() ? root : ''; }, list };
}
