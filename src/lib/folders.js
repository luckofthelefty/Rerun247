// Which folders the page may look through when a folder of videos is chosen: the one the
// compose file mounts for it, and whatever is inside. Pure.
import { posix, win32 } from 'node:path';

// The path asked for, if it is the root or inside it; otherwise the root.
export function insideRoot(root, asked, sep = '/') {
  const p = sep === '\\' ? win32 : posix;
  const base = p.resolve(root);
  const want = p.resolve(base, String(asked || '.'));
  const rel = p.relative(base, want);
  return rel === '' || (!rel.startsWith('..') && !p.isAbsolute(rel)) ? want : base;
}

// The folder above, for the "up" row; null at the root.
export function parentInside(root, path, sep = '/') {
  const p = sep === '\\' ? win32 : posix;
  const base = p.resolve(root);
  const here = insideRoot(root, path, sep);
  return here === base ? null : p.dirname(here);
}

// A path as it is shown to someone who only knows the folder they chose on their own PC:
// "Your videos" for the root, with what is under it after that.
export function shownPath(root, path, sep = '/') {
  const p = sep === '\\' ? win32 : posix;
  const rel = p.relative(p.resolve(root), insideRoot(root, path, sep));
  return rel ? rel.split(sep).join(' / ') : '';
}
