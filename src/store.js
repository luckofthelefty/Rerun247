// Everything that is kept: one JSON file in the data folder, written whole and swapped in
// by renaming, so a power cut leaves the earlier file and never half of a new one.
import { mkdirSync, readFileSync, writeFileSync, renameSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { DEFAULTS, cleanSettings, withEarlier } from './lib/settings.js';
import { emptyPlan } from './lib/planner.js';

export function createStore(dir) {
  mkdirSync(join(dir, 'cache'), { recursive: true });
  const file = join(dir, 'state.json');
  let data = { settings: { ...DEFAULTS }, sources: [], videos: {}, plan: emptyPlan(), history: [], resume: null, copies: [] };
  if (existsSync(file)) {
    const saved = JSON.parse(readFileSync(file, 'utf8')); // a file that cannot be read stops the start; it is never overwritten
    data = { ...data, ...saved, settings: cleanSettings(withEarlier(saved.settings), DEFAULTS), plan: { ...emptyPlan(), ...(saved.plan || {}) } };
  }
  if (process.env.STREAM_KEY) data.settings.streamKey = process.env.STREAM_KEY;
  if (process.env.TWITCH_CLIENT_ID && !data.settings.twitchClientId) data.settings.twitchClientId = process.env.TWITCH_CLIENT_ID;

  let timer = null;
  function saveNow() {
    clearTimeout(timer);
    timer = null;
    const tmp = `${file}.tmp`;
    writeFileSync(tmp, JSON.stringify(data));
    renameSync(tmp, file);
  }
  function save() {
    if (!timer) timer = setTimeout(saveNow, 800);
  }
  return { data, dir, cacheDir: join(dir, 'cache'), save, saveNow };
}
