import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const SESSION_COOKIE_NAME = 'coturn_mgr_session';
const SESSION_TTL_MS = 1000 * 60 * 60 * 24; // 24 hours
const SCRYPT_KEYLEN = 64;

export function hashPassword(password) {
  if (typeof password !== 'string' || password.length < 8) {
    throw new Error('Password must be at least 8 characters long.');
  }
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, salt, SCRYPT_KEYLEN).toString('hex');
  return `${salt}:${hash}`;
}

export function verifyPassword(password, storedHash) {
  if (typeof password !== 'string' || typeof storedHash !== 'string') return false;
  const parts = storedHash.split(':');
  if (parts.length !== 2) return false;
  const [salt, originalHex] = parts;
  if (!salt || !originalHex) return false;
  try {
    const derived = crypto.scryptSync(password, salt, SCRYPT_KEYLEN);
    const original = Buffer.from(originalHex, 'hex');
    if (derived.length !== original.length) return false;
    return crypto.timingSafeEqual(derived, original);
  } catch {
    return false;
  }
}

export function signSessionToken(payload, secret) {
  const data = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = crypto.createHmac('sha256', secret).update(data).digest('base64url');
  return `${data}.${sig}`;
}

export function verifySessionToken(token, secret) {
  if (typeof token !== 'string' || !token.includes('.')) return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [data, sig] = parts;
  try {
    const expectedSig = crypto.createHmac('sha256', secret).update(data).digest('base64url');
    const a = Buffer.from(sig, 'utf8');
    const b = Buffer.from(expectedSig, 'utf8');
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
    const payload = JSON.parse(Buffer.from(data, 'base64url').toString('utf8'));
    if (!payload || typeof payload.exp !== 'number' || Date.now() > payload.exp) return null;
    return payload;
  } catch {
    return null;
  }
}

export function parseCookies(cookieHeader) {
  const result = {};
  if (!cookieHeader) return result;
  for (const pair of cookieHeader.split(';')) {
    const idx = pair.indexOf('=');
    if (idx <= 0) continue;
    const key = pair.slice(0, idx).trim();
    const val = pair.slice(idx + 1).trim();
    try {
      result[key] = decodeURIComponent(val);
    } catch {
      result[key] = val;
    }
  }
  return result;
}

export class AuthManager {
  constructor(authFilePath) {
    this.authFilePath = authFilePath;
    this.store = this.#load();
    this.#maybeSeedFromEnv();
  }

  #load() {
    if (fs.existsSync(this.authFilePath)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(this.authFilePath, 'utf8'));
        if (parsed && typeof parsed === 'object') {
          if (!parsed.sessionSecret) {
            parsed.sessionSecret = process.env.SESSION_SECRET || crypto.randomBytes(32).toString('hex');
            this.#save(parsed);
          }
          return parsed;
        }
      } catch {
        // Fall through to fresh store
      }
    }
    const fresh = {
      sessionSecret: process.env.SESSION_SECRET || crypto.randomBytes(32).toString('hex'),
      user: null,
      createdAt: new Date().toISOString(),
    };
    this.#save(fresh);
    return fresh;
  }

  #save(data = this.store) {
    fs.mkdirSync(path.dirname(this.authFilePath), { recursive: true });
    fs.writeFileSync(this.authFilePath, JSON.stringify(data, null, 2), { mode: 0o600 });
  }

  #maybeSeedFromEnv() {
    if (this.store.user) return;
    const envPassword = process.env.ADMIN_PASSWORD;
    if (envPassword && envPassword.length >= 8) {
      const username = (process.env.ADMIN_USERNAME || 'admin').trim() || 'admin';
      this.setupAdmin(username, envPassword);
    }
  }

  get cookieName() {
    return SESSION_COOKIE_NAME;
  }

  isConfigured() {
    return Boolean(this.store.user && this.store.user.username && this.store.user.passwordHash);
  }

  setupAdmin(username, password) {
    if (this.isConfigured()) {
      throw new Error('Admin account is already configured.');
    }
    const cleanUser = String(username || '').trim();
    if (!/^[a-zA-Z0-9._-]{3,32}$/.test(cleanUser)) {
      throw new Error('Username must be 3-32 characters (letters, numbers, ., _, -).');
    }
    const passwordHash = hashPassword(password);
    this.store.user = {
      username: cleanUser,
      passwordHash,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    this.#save();
    return this.createSessionCookie(cleanUser);
  }

  login(username, password) {
    if (!this.isConfigured()) {
      throw new Error('Admin account is not set up yet.');
    }
    const cleanUser = String(username || '').trim();
    if (cleanUser !== this.store.user.username || !verifyPassword(password, this.store.user.passwordHash)) {
      return null;
    }
    return this.createSessionCookie(cleanUser);
  }

  changePassword(currentPassword, newPassword) {
    if (!this.isConfigured()) {
      throw new Error('Admin account is not set up yet.');
    }
    if (!verifyPassword(currentPassword, this.store.user.passwordHash)) {
      throw new Error('Current password is incorrect.');
    }
    this.store.user.passwordHash = hashPassword(newPassword);
    this.store.user.updatedAt = new Date().toISOString();
    // Rotate secret to invalidate old sessions
    this.store.sessionSecret = crypto.randomBytes(32).toString('hex');
    this.#save();
    return this.createSessionCookie(this.store.user.username);
  }

  createSessionCookie(username) {
    const token = signSessionToken(
      { sub: username, iat: Date.now(), exp: Date.now() + SESSION_TTL_MS },
      this.store.sessionSecret
    );
    const maxAge = Math.floor(SESSION_TTL_MS / 1000);
    return {
      token,
      header: `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}`,
    };
  }

  clearSessionCookie() {
    return `${SESSION_COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`;
  }

  getSession(req) {
    const cookies = parseCookies(req.headers?.cookie || '');
    const token = cookies[SESSION_COOKIE_NAME];
    if (!token) return null;
    const payload = verifySessionToken(token, this.store.sessionSecret);
    if (!payload) return null;
    if (!this.store.user || payload.sub !== this.store.user.username) return null;
    return { username: payload.sub, exp: payload.exp };
  }
}
