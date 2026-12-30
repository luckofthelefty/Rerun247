// The control page's password. Only a salted hash of it is ever kept. Pure.
import { scryptSync, randomBytes, timingSafeEqual } from 'node:crypto';

export const PASSWORD_MIN = 6;

export function hashPassword(password, salt = randomBytes(16).toString('hex')) {
  return { salt, hash: scryptSync(String(password), salt, 32).toString('hex') };
}

export function passwordMatches(password, saved) {
  if (!saved || !saved.salt || !saved.hash) return false;
  const want = Buffer.from(String(saved.hash), 'hex');
  const given = scryptSync(String(password ?? ''), saved.salt, 32);
  return want.length === given.length && timingSafeEqual(want, given);
}

// The same check for a password that is kept as it is (ADMIN_PASSWORD in the compose file).
export function sameText(a, b) {
  const x = Buffer.from(String(a ?? ''));
  const y = Buffer.from(String(b ?? ''));
  return x.length === y.length && timingSafeEqual(x, y);
}

// Why a new password will not do, or '' when it will.
export function passwordProblem(next) {
  const p = String(next ?? '');
  if (p.length < PASSWORD_MIN) return `A password needs at least ${PASSWORD_MIN} characters.`;
  if (p.length > 200) return 'That is too long for a password.';
  return '';
}
