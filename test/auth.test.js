import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AuthManager, hashPassword, signSessionToken, verifyPassword, verifySessionToken } from '../src/auth.js';

test('hashPassword and verifyPassword work with scrypt', () => {
  const hash = hashPassword('CorrectHorseBatteryStaple');
  assert.equal(verifyPassword('CorrectHorseBatteryStaple', hash), true);
  assert.equal(verifyPassword('WrongPassword', hash), false);
  assert.throws(() => hashPassword('short'));
});

test('session token signing rejects tampered or expired tokens', () => {
  const secret = 'test-secret-value';
  const valid = signSessionToken({ sub: 'admin', exp: Date.now() + 60000 }, secret);
  assert.equal(verifySessionToken(valid, secret)?.sub, 'admin');
  assert.equal(verifySessionToken(`${valid}x`, secret), null);

  const expired = signSessionToken({ sub: 'admin', exp: Date.now() - 1000 }, secret);
  assert.equal(verifySessionToken(expired, secret), null);
});

test('AuthManager handles first-run setup, login, and password rotation', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'coturn-auth-'));
  try {
    const authFile = path.join(tmpDir, 'auth.json');
    const auth = new AuthManager(authFile);
    assert.equal(auth.isConfigured(), false);

    const setupCookie = auth.setupAdmin('admin', 'InitialPass123!');
    assert.equal(auth.isConfigured(), true);
    assert.match(setupCookie.header, /HttpOnly/);
    assert.throws(() => auth.setupAdmin('other', 'AnotherPass123!'));

    assert.equal(auth.login('admin', 'wrong'), null);
    assert.ok(auth.login('admin', 'InitialPass123!'));

    const rotated = auth.changePassword('InitialPass123!', 'RotatedPass456!');
    assert.ok(rotated.token);
    assert.equal(auth.login('admin', 'InitialPass123!'), null);
    assert.ok(auth.login('admin', 'RotatedPass456!'));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
