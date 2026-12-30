// Who may use the control page. A password set on the page is kept hashed in the data
// folder, beside the settings and never in them, so it is not sent to the page. One given
// as ADMIN_PASSWORD (the compose file) comes first and cannot be changed from the page.
import { existsSync, readFileSync, writeFileSync, renameSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { createHash, createHmac, randomBytes } from 'node:crypto';
import { hashPassword, passwordMatches, passwordProblem, sameText } from './lib/password.js';

const YEAR = 365 * 86400000;

export function createAuth({ dir, envPassword = '' }) {
  const file = join(dir, 'admin.json');
  let saved = null;
  if (existsSync(file)) {
    try { saved = JSON.parse(readFileSync(file, 'utf8')); } catch { saved = null; }
    if (!saved || !saved.salt || !saved.hash || !saved.secret) throw new Error(`${file} cannot be read. Delete it to open the page without a password, then set a new one in Settings.`);
  }
  // A sign-in is a date it holds until and a mark only this install can make for that date.
  // The mark is made with a secret that changes with the password, so a new password signs
  // every browser out, and a restart of the service signs nobody out.
  const key = () => (envPassword ? createHash('sha256').update(`always-on sign-in:${envPassword}`).digest() : Buffer.from((saved && saved.secret) || '', 'hex'));
  const mark = (until) => createHmac('sha256', key()).update(String(until)).digest('hex');

  return {
    issue() { const until = (Date.now() + YEAR).toString(36); return `${until}.${mark(until)}`; },
    valid(token) {
      const [until, given] = String(token || '').split('.');
      if (!until || !given || !(parseInt(until, 36) > Date.now())) return false;
      return sameText(given, mark(until));
    },
    get fromEnv() { return !!envPassword; },
    get set() { return !!envPassword || !!saved; },
    check: (password) => (envPassword ? sameText(password, envPassword) : passwordMatches(password, saved)),
    // A new password, or '' to go back to none.
    change(next) {
      if (envPassword) throw new Error('The password is set as ADMIN_PASSWORD in the compose file. Change it there.');
      if (!next) {
        saved = null;
        try { unlinkSync(file); } catch { /* there was none */ }
        return;
      }
      const problem = passwordProblem(next);
      if (problem) throw new Error(problem);
      const made = { ...hashPassword(next), secret: randomBytes(32).toString('hex') };
      writeFileSync(`${file}.tmp`, JSON.stringify(made));
      renameSync(`${file}.tmp`, file);
      saved = made;
    },
  };
}
