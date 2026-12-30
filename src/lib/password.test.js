import { test } from 'node:test';
import assert from 'node:assert/strict';
import { hashPassword, passwordMatches, passwordProblem, sameText } from './password.js';

test('a password is kept as a hash that only it matches', () => {
  const saved = hashPassword('correct horse');
  assert.ok(!JSON.stringify(saved).includes('correct'));
  assert.equal(passwordMatches('correct horse', saved), true);
  assert.equal(passwordMatches('correct horse ', saved), false);
  assert.equal(passwordMatches('', saved), false);
  assert.equal(passwordMatches('correct horse', null), false);
  assert.equal(passwordMatches('correct horse', { salt: saved.salt, hash: '' }), false);
});

test('the same password hashed twice is kept differently', () => {
  assert.notEqual(hashPassword('correct horse').hash, hashPassword('correct horse').hash);
});

test('a new password has to be long enough', () => {
  assert.match(passwordProblem('abc'), /at least 6/);
  assert.equal(passwordProblem('abcdef'), '');
  assert.match(passwordProblem('x'.repeat(201)), /too long/);
});

test('a password kept as text is compared whole', () => {
  assert.equal(sameText('abc', 'abc'), true);
  assert.equal(sameText('abc', 'abcd'), false);
  assert.equal(sameText(undefined, ''), true);
});
