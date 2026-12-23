import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createAppServer } from '../src/server.js';

test('end-to-end API lifecycle in simulation mode (auth, install, config, users, ephemeral, remove)', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'coturn-e2e-'));
  const { server } = createAppServer({ dataDir: tmpDir, mode: 'simulate', port: 0, host: '127.0.0.1' });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  let cookie = '';

  const reqJson = async (method, urlPath, body) => {
    const res = await fetch(`${baseUrl}${urlPath}`, {
      method,
      headers: {
        'Content-Type': 'application/json',
        ...(cookie ? { Cookie: cookie } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    const setCookie = res.headers.get('set-cookie');
    if (setCookie) cookie = setCookie.split(';')[0];
    return { status: res.status, data: await res.json() };
  };

  try {
    // 1. Unauthenticated protected route rejected
    const unauth = await reqJson('GET', '/api/status');
    assert.equal(unauth.status, 401);

    // 2. Setup admin account
    const setup = await reqJson('POST', '/api/auth/setup', { username: 'admin', password: 'TestPassword123!' });
    assert.equal(setup.status, 201);
    assert.ok(cookie.startsWith('coturn_mgr_session='));

    // 3. Initial status is not installed
    const st0 = await reqJson('GET', '/api/status');
    assert.equal(st0.status, 200);
    assert.equal(st0.data.mode, 'simulate');
    assert.equal(st0.data.coturn.installed, false);

    // 4. Install Coturn (streaming SSE)
    const instRes = await fetch(`${baseUrl}/api/install`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({
        configOverrides: { realm: 'turn.test.local', authMode: 'secret' },
      }),
    });
    assert.equal(instRes.status, 200);
    const instBody = await instRes.text();
    assert.match(instBody, /"ok":true/);

    // 5. Status now installed & running
    const st1 = await reqJson('GET', '/api/status');
    assert.equal(st1.data.coturn.installed, true);
    assert.equal(st1.data.coturn.running, true);

    // 6. Generate ephemeral TURN REST credentials
    const eph = await reqJson('POST', '/api/credentials/ephemeral', {
      host: 'turn.test.local',
      label: 'call-42',
      ttlSeconds: 600,
    });
    assert.equal(eph.status, 200);
    assert.match(eph.data.username, /:call-42$/);
    assert.ok(eph.data.credential.length > 10);

    // 6b. Adding static user in secret mode without switchToStaticMode is rejected (no silent data loss)
    const badUser = await reqJson('POST', '/api/users', { username: 'charlie', password: 'CharliePassword123!' });
    assert.equal(badUser.status, 400);

    // 6c. Non-object JSON body rejected cleanly
    const badBody = await fetch(`${baseUrl}/api/diagnostics/probe`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify(['not', 'an', 'object']),
    });
    assert.equal(badBody.status, 400);

    // 6d. Out-of-range diagnostic port rejected cleanly
    const badPort = await reqJson('POST', '/api/diagnostics/probe', { host: '127.0.0.1', port: 99999, checkTls: false });
    assert.equal(badPort.status, 400);

    // 7. Add & delete static user (creates automatic backups)
    const addU = await reqJson('POST', '/api/users', { username: 'bob', password: 'BobPassword123!', switchToStaticMode: true });
    assert.equal(addU.status, 201);
    const delU = await reqJson('DELETE', '/api/users/bob');
    assert.equal(delU.status, 200);

    const bks = await reqJson('GET', '/api/backups');
    assert.ok(bks.data.backups.length >= 2);

    // 8. Stop and restart service
    const stopRes = await reqJson('POST', '/api/service/stop');
    assert.equal(stopRes.data.status.coturn.running, false);
    const startRes = await reqJson('POST', '/api/service/start');
    assert.equal(startRes.data.status.coturn.running, true);

    // 9. Remove rejects missing confirmation
    const badRm = await reqJson('POST', '/api/remove', { confirm: 'NOPE' });
    assert.equal(badRm.status, 400);

    // 10. Remove with purge succeeds
    const rmRes = await fetch(`${baseUrl}/api/remove`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ confirm: 'REMOVE', purgeConfig: true, purgeLogs: true }),
    });
    assert.equal(rmRes.status, 200);
    assert.match(await rmRes.text(), /"ok":true/);

    const stFinal = await reqJson('GET', '/api/status');
    assert.equal(stFinal.data.coturn.installed, false);
    assert.equal(stFinal.data.coturn.running, false);
  } finally {
    server.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
