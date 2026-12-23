import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  BackupStore,
  PRIVATE_DENIED_PEER_IPS,
  auditCoturnConfig,
  createDefaultSettings,
  parseCoturnConfig,
  serializeCoturnConfig,
  validateCoturnSettings,
} from '../src/coturn-config.js';

test('parse and serialize roundtrip preserves core Coturn directives', () => {
  const settings = createDefaultSettings({
    realm: 'turn.acme.io',
    serverName: 'turn.acme.io',
    externalIp: '203.0.113.10/10.0.0.5',
    authMode: 'secret',
    staticAuthSecret: 'a'.repeat(48),
    cert: '/etc/letsencrypt/live/turn.acme.io/fullchain.pem',
    pkey: '/etc/letsencrypt/live/turn.acme.io/privkey.pem',
    totalQuota: 200,
    deniedPeerIps: [...PRIVATE_DENIED_PEER_IPS],
  });

  const serialized = serializeCoturnConfig(settings);
  assert.match(serialized, /use-auth-secret/);
  assert.doesNotMatch(serialized, /^lt-cred-mech$/m);
  assert.match(serialized, /realm=turn\.acme\.io/);

  const reparsed = parseCoturnConfig(serialized);
  assert.equal(reparsed.realm, 'turn.acme.io');
  assert.equal(reparsed.externalIp, '203.0.113.10/10.0.0.5');
  assert.equal(reparsed.authMode, 'secret');
  assert.equal(reparsed.staticAuthSecret, 'a'.repeat(48));
  assert.equal(reparsed.listeningPort, 3478);
  assert.equal(reparsed.tlsListeningPort, 5349);
  assert.equal(reparsed.totalQuota, 200);
  assert.equal(reparsed.fingerprint, true);
  assert.equal(reparsed.deniedPeerIps.length, PRIVATE_DENIED_PEER_IPS.length);
});

test('static user mode serializes lt-cred-mech and users', () => {
  const settings = createDefaultSettings({
    realm: 'rtc.example.org',
    authMode: 'static',
    staticAuthSecret: '',
    users: [{ username: 'alice', password: 'StrongPassword123!' }],
  });
  const text = serializeCoturnConfig(settings);
  assert.match(text, /^lt-cred-mech$/m);
  assert.doesNotMatch(text, /^use-auth-secret$/m);
  assert.match(text, /^user=alice:StrongPassword123!$/m);
  const parsed = parseCoturnConfig(text);
  assert.equal(parsed.authMode, 'static');
  assert.deepEqual(parsed.users, [{ username: 'alice', password: 'StrongPassword123!' }]);
});

test('validation rejects invalid ports, injection newlines, and unpaired TLS cert', () => {
  const bad = createDefaultSettings({
    listeningPort: 3478,
    tlsListeningPort: 3478,
    minPort: 60000,
    maxPort: 50000,
    realm: 'bad realm\ninjected=1',
    staticAuthSecret: 'secret\nuser=evil:pass',
    cert: '/tmp/cert.pem',
    pkey: '',
  });
  const res = validateCoturnSettings(bad);
  assert.equal(res.valid, false);
  assert.ok(res.errors.length >= 4);
  assert.throws(() => serializeCoturnConfig(bad));
});

test('security audit scores hardened config as Grade A', () => {
  const hardened = createDefaultSettings({
    realm: 'turn.production.io',
    cert: '/etc/ssl/fullchain.pem',
    pkey: '/etc/ssl/privkey.pem',
    staticAuthSecret: 's'.repeat(40),
  });
  const audit = auditCoturnConfig(hardened);
  assert.equal(audit.score, 100);
  assert.equal(audit.grade, 'A');
});

test('BackupStore creates, lists, reads, removes and blocks path traversal', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'coturn-bk-'));
  try {
    const store = new BackupStore(tmpDir);
    const meta = store.create('realm=test.local\n', 'unit');
    assert.equal(store.list().length, 1);
    assert.equal(store.read(meta.filename), 'realm=test.local\n');
    assert.throws(() => store.read('../etc/passwd'));
    store.remove(meta.filename);
    assert.equal(store.list().length, 0);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
