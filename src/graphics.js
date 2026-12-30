// Keeps the corner tag's picture on disk. The video pipeline reads that file again many
// times a second, so writing a new picture changes what is on screen while a video plays,
// and an empty one takes the tag off.
import { spawn } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { TAG, FONTS, tagFilter } from './lib/graphics.js';

export function createGraphics({ ffmpeg, dir, fontsDir, log }) {
  const file = join(dir, 'tag.png');
  const blank = join(dir, 'blank.png');
  let ready = false;
  let shown = null;   // what the file holds, as text
  let wanted = '';
  let busy = false;
  let failed = false;

  // ffmpeg runs inside the folder and is given bare file names: a full path on Windows has
  // a colon in it, which a filter reads as the end of a value.
  function draw(filter, out) {
    return new Promise((resolve, reject) => {
      const canvas = `color=c=black@0.0:s=${TAG.width}x${TAG.height}:r=1,format=rgba`;
      const args = ['-hide_banner', '-nostdin', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', canvas, ...(filter ? ['-vf', filter] : []), '-frames:v', '1', out];
      const child = spawn(ffmpeg, args, { cwd: dir, stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true });
      let err = '';
      child.stderr.on('data', (d) => { err += d; });
      child.on('error', reject);
      child.on('close', (code) => (code === 0 ? resolve() : reject(new Error(err.trim().split('\n').pop() || `ffmpeg ended with ${code}`))));
    });
  }

  async function start() {
    try {
      mkdirSync(dir, { recursive: true });
      for (const name of new Set(Object.values(FONTS))) copyFileSync(join(fontsDir, name), join(dir, name));
      await draw('', 'blank.png');
      copyFileSync(blank, file);
      shown = '';
      ready = true;
      pump();
    } catch (e) {
      log(`graphics: off, the tag cannot be drawn here (${e.message})`);
    }
  }

  async function pump() {
    if (busy || !ready) return;
    busy = true;
    while (wanted !== shown) {
      const want = wanted;
      try {
        if (want) {
          const { files, filter } = tagFilter(JSON.parse(want));
          for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text);
          await draw(filter, 'next.png');
        } else {
          copyFileSync(blank, join(dir, 'next.png'));
        }
        // Put in place in one step, so the pipeline never reads half a picture.
        renameSync(join(dir, 'next.png'), file);
        failed = false;
      } catch (e) {
        if (!failed) log(`graphics: ${e.message}`);
        failed = true;
      }
      shown = want;
    }
    busy = false;
  }

  return {
    start,
    file,
    get ready() { return ready && existsSync(file); },
    // view: { label, title, aside } or null for nothing on screen
    show(view) { wanted = view ? JSON.stringify(view) : ''; return pump(); },
  };
}
