import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { createAppConfig } from './config.js';
import { AuthManager } from './auth.js';
import { Simulator } from './simulator.js';
import { SystemManager } from './system.js';
import {
  BackupStore,
  PRIVATE_DENIED_PEER_IPS,
  auditCoturnConfig,
  createDefaultSettings,
  parseCoturnConfig,
  serializeCoturnConfig,
  validateCoturnSettings,
} from './coturn-config.js';
import {
  buildIceServersSnippet,
  generateFirewallRules,
  generateTurnRestCredentials,
  testStunServer,
  testTcpPort,
} from './webrtc.js';
import { LogManager } from './logs.js';

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

const MAX_BODY_BYTES = 1024 * 1024; // 1 MiB

function sendJson(res, statusCode, payload, extraHeaders = {}) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    ...extraHeaders,
  });
  res.end(body);
}

function sendError(res, statusCode, message) {
  sendJson(res, statusCode, { error: message });
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        req.destroy();
        reject(new Error('Request body too large.'));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (chunks.length === 0) return resolve({});
      try {
        const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          return reject(new Error('JSON request body must be an object.'));
        }
        resolve(parsed);
      } catch {
        reject(new Error('Invalid JSON payload.'));
      }
    });
    req.on('error', reject);
  });
}

function isSameOrigin(req) {
  const origin = req.headers.origin;
  if (!origin) return true; // Non-browser CLI/curl requests
  const host = req.headers.host;
  if (!host) return false;
  try {
    const parsed = new URL(origin);
    return parsed.host === host;
  } catch {
    return false;
  }
}

export function createAppServer(overrides = {}) {
  const appConfig = createAppConfig(overrides);
  const auth = new AuthManager(appConfig.authFilePath);
  const simulator = new Simulator(appConfig);
  const system = new SystemManager(appConfig, simulator);
  const backups = new BackupStore(appConfig.backupsDir);
  const logs = new LogManager(appConfig, simulator);

  let activeOperation = null; // Prevent concurrent install/remove

  function getCurrentSettings() {
    const file = system.readConfigFile();
    if (!file.exists) {
      return {
        exists: false,
        path: file.path,
        raw: '',
        settings: createDefaultSettings({ staticAuthSecret: '' }),
      };
    }
    return {
      exists: true,
      path: file.path,
      raw: file.content,
      settings: parseCoturnConfig(file.content),
    };
  }

  function startSse(res) {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    res.write(': connected\n\n');
    return (event) => {
      if (!res.writableEnded && !res.destroyed) {
        res.write(`data: ${JSON.stringify(event)}\n\n`);
      }
    };
  }

  function serveStatic(reqPath, res) {
    const cleanPath = reqPath === '/' ? '/index.html' : reqPath;
    const resolved = path.resolve(appConfig.publicDir, `.${cleanPath}`);
    if (!resolved.startsWith(appConfig.publicDir + path.sep) && resolved !== path.join(appConfig.publicDir, 'index.html')) {
      sendError(res, 403, 'Forbidden');
      return;
    }
    if (!fs.existsSync(resolved) || fs.statSync(resolved).isDirectory()) {
      const indexFile = path.join(appConfig.publicDir, 'index.html');
      if (fs.existsSync(indexFile)) {
        res.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'X-Content-Type-Options': 'nosniff',
        });
        fs.createReadStream(indexFile).pipe(res);
        return;
      }
      sendError(res, 404, 'Not found');
      return;
    }
    const ext = path.extname(resolved).toLowerCase();
    res.writeHead(200, {
      'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY',
    });
    fs.createReadStream(resolved).pipe(res);
  }

  async function handleApi(req, res, url) {
    const method = req.method || 'GET';
    const pathname = url.pathname;

    if (['POST', 'PUT', 'DELETE', 'PATCH'].includes(method) && !isSameOrigin(req)) {
      return sendError(res, 403, 'Cross-origin state-changing request rejected.');
    }

    // --- Public auth endpoints ---
    if (pathname === '/api/auth/status' && method === 'GET') {
      const session = auth.getSession(req);
      return sendJson(res, 200, {
        configured: auth.isConfigured(),
        authenticated: Boolean(session),
        user: session ? { username: session.username } : null,
        mode: appConfig.effectiveMode,
      });
    }

    if (pathname === '/api/auth/setup' && method === 'POST') {
      const body = await readJsonBody(req);
      const cookie = auth.setupAdmin(body.username, body.password);
      return sendJson(res, 201, { ok: true, user: { username: String(body.username).trim() } }, {
        'Set-Cookie': cookie.header,
      });
    }

    if (pathname === '/api/auth/login' && method === 'POST') {
      const body = await readJsonBody(req);
      const cookie = auth.login(body.username, body.password);
      if (!cookie) {
        return sendError(res, 401, 'Invalid username or password.');
      }
      return sendJson(res, 200, { ok: true, user: { username: String(body.username).trim() } }, {
        'Set-Cookie': cookie.header,
      });
    }

    if (pathname === '/api/auth/logout' && method === 'POST') {
      return sendJson(res, 200, { ok: true }, { 'Set-Cookie': auth.clearSessionCookie() });
    }

    // --- Auth guard for all remaining /api/* endpoints ---
    const session = auth.getSession(req);
    if (!session) {
      return sendError(res, 401, 'Authentication required.');
    }

    if (pathname === '/api/auth/password' && method === 'POST') {
      const body = await readJsonBody(req);
      const cookie = auth.changePassword(body.currentPassword, body.newPassword);
      return sendJson(res, 200, { ok: true }, { 'Set-Cookie': cookie.header });
    }

    // --- System status & mode ---
    if (pathname === '/api/status' && method === 'GET') {
      const status = await system.getStatus();
      const cfg = getCurrentSettings();
      const audit = cfg.exists ? auditCoturnConfig(cfg.settings) : null;
      return sendJson(res, 200, {
        ...status,
        configSummary: cfg.exists ? {
          realm: cfg.settings.realm,
          listeningPort: cfg.settings.listeningPort,
          tlsListeningPort: cfg.settings.tlsListeningPort,
          minPort: cfg.settings.minPort,
          maxPort: cfg.settings.maxPort,
          authMode: cfg.settings.authMode,
          staticUsersCount: cfg.settings.users.length,
          hasSecret: Boolean(cfg.settings.staticAuthSecret),
          tlsConfigured: !cfg.settings.noTls && Boolean(cfg.settings.cert && cfg.settings.pkey),
          securityScore: audit?.score ?? null,
          securityGrade: audit?.grade ?? null,
        } : null,
      });
    }

    if (pathname === '/api/mode' && method === 'POST') {
      const body = await readJsonBody(req);
      const result = appConfig.setMode(body.mode);
      return sendJson(res, 200, result);
    }

    if (pathname === '/api/preflight' && method === 'GET') {
      return sendJson(res, 200, await system.runPreflightChecks());
    }

    // --- Service lifecycle actions ---
    const serviceMatch = pathname.match(/^\/api\/service\/(start|stop|restart|reload|enable|disable)$/);
    if (serviceMatch && method === 'POST') {
      const action = serviceMatch[1];
      const status = await system.serviceAction(action);
      return sendJson(res, 200, { ok: true, action, status });
    }

    // --- Streaming Install ---
    if (pathname === '/api/install' && method === 'POST') {
      if (activeOperation) {
        return sendError(res, 409, `Another operation ("${activeOperation}") is already running.`);
      }
      const body = await readJsonBody(req);
      if (activeOperation) {
        return sendError(res, 409, `Another operation ("${activeOperation}") is already running.`);
      }
      activeOperation = 'install';
      const emit = startSse(res);
      try {
        const result = await system.install({
          enableOnBoot: body.enableOnBoot !== false,
          writeDefaultConfig: body.writeDefaultConfig !== false,
          startAfterInstall: body.startAfterInstall !== false,
          configOverrides: body.configOverrides && typeof body.configOverrides === 'object' ? body.configOverrides : {},
        }, emit);
        emit({ type: 'done', ok: true, status: result });
      } catch (err) {
        emit({ type: 'done', ok: false, error: err.message });
      } finally {
        activeOperation = null;
        if (!res.writableEnded && !res.destroyed) res.end();
      }
      return;
    }

    // --- Streaming Remove ---
    if (pathname === '/api/remove' && method === 'POST') {
      if (activeOperation) {
        return sendError(res, 409, `Another operation ("${activeOperation}") is already running.`);
      }
      const body = await readJsonBody(req);
      if (activeOperation) {
        return sendError(res, 409, `Another operation ("${activeOperation}") is already running.`);
      }
      if (body.confirm !== 'REMOVE') {
        return sendError(res, 400, 'Please type REMOVE to confirm uninstallation.');
      }
      activeOperation = 'remove';
      const emit = startSse(res);
      try {
        const result = await system.remove({
          purgeConfig: Boolean(body.purgeConfig),
          purgeLogs: Boolean(body.purgeLogs),
        }, emit);
        emit({ type: 'done', ok: true, status: result });
      } catch (err) {
        emit({ type: 'done', ok: false, error: err.message });
      } finally {
        activeOperation = null;
        if (!res.writableEnded && !res.destroyed) res.end();
      }
      return;
    }

    // --- Configuration read/write/validate/audit ---
    if (pathname === '/api/config' && method === 'GET') {
      const cfg = getCurrentSettings();
      const validation = validateCoturnSettings(cfg.settings);
      const audit = auditCoturnConfig(cfg.settings);
      return sendJson(res, 200, {
        ...cfg,
        validation,
        audit,
        privateDeniedPresets: PRIVATE_DENIED_PEER_IPS,
      });
    }

    if (pathname === '/api/config/generate-secret' && method === 'POST') {
      return sendJson(res, 200, { secret: crypto.randomBytes(24).toString('hex') });
    }

    if (pathname === '/api/config/preview' && method === 'POST') {
      const body = await readJsonBody(req);
      const validation = validateCoturnSettings(body.settings || {});
      if (!validation.valid) {
        return sendJson(res, 400, { validation, error: validation.errors.join(' ') });
      }
      const raw = serializeCoturnConfig(body.settings);
      const audit = auditCoturnConfig(body.settings);
      return sendJson(res, 200, { raw, validation, audit });
    }

    if (pathname === '/api/config' && method === 'PUT') {
      const body = await readJsonBody(req);
      const current = getCurrentSettings();
      let nextRaw;
      let parsed;

      if (typeof body.raw === 'string') {
        nextRaw = body.raw.endsWith('\n') ? body.raw : `${body.raw}\n`;
        parsed = parseCoturnConfig(nextRaw);
        const validation = validateCoturnSettings(parsed);
        if (!validation.valid && !body.force) {
          return sendJson(res, 400, { error: validation.errors.join(' '), validation });
        }
      } else if (body.settings && typeof body.settings === 'object') {
        const validation = validateCoturnSettings(body.settings);
        if (!validation.valid) {
          return sendJson(res, 400, { error: validation.errors.join(' '), validation });
        }
        nextRaw = serializeCoturnConfig(body.settings);
        parsed = parseCoturnConfig(nextRaw);
      } else {
        return sendError(res, 400, 'Provide either "settings" or "raw" configuration.');
      }

      let backup = null;
      if (current.exists && current.raw) {
        backup = backups.create(current.raw, body.backupLabel || 'auto');
      }

      await system.writeConfigFile(nextRaw);

      if (body.restartAfterSave) {
        const status = await system.getStatus();
        if (status.coturn.installed && status.coturn.running) {
          await system.serviceAction('restart');
        }
      }

      return sendJson(res, 200, {
        ok: true,
        path: appConfig.configPath,
        backup,
        raw: nextRaw,
        settings: parsed,
        validation: validateCoturnSettings(parsed),
        audit: auditCoturnConfig(parsed),
      });
    }

    // --- Backups ---
    if (pathname === '/api/backups' && method === 'GET') {
      return sendJson(res, 200, { backups: backups.list() });
    }

    if (pathname === '/api/backups' && method === 'POST') {
      const body = await readJsonBody(req);
      const current = getCurrentSettings();
      if (!current.exists) {
        return sendError(res, 404, 'No configuration file exists yet to back up.');
      }
      const backup = backups.create(current.raw, body.label || 'manual');
      return sendJson(res, 201, { backup });
    }

    const backupMatch = pathname.match(/^\/api\/backups\/([a-zA-Z0-9._-]+)$/);
    if (backupMatch && method === 'GET') {
      const content = backups.read(backupMatch[1]);
      return sendJson(res, 200, { filename: backupMatch[1], content });
    }

    if (backupMatch && method === 'DELETE') {
      backups.remove(backupMatch[1]);
      return sendJson(res, 200, { ok: true });
    }

    const restoreMatch = pathname.match(/^\/api\/backups\/([a-zA-Z0-9._-]+)\/restore$/);
    if (restoreMatch && method === 'POST') {
      const content = backups.read(restoreMatch[1]);
      const current = getCurrentSettings();
      if (current.exists) backups.create(current.raw, 'pre-restore');
      await system.writeConfigFile(content);
      return sendJson(res, 200, { ok: true, restored: restoreMatch[1] });
    }

    // --- Static TURN users ---
    if (pathname === '/api/users' && method === 'GET') {
      const cfg = getCurrentSettings();
      return sendJson(res, 200, {
        authMode: cfg.settings.authMode,
        hasSecret: Boolean(cfg.settings.staticAuthSecret),
        users: cfg.settings.users.map((u) => ({ username: u.username, password: u.password })),
      });
    }

    if (pathname === '/api/users' && method === 'POST') {
      const body = await readJsonBody(req);
      const username = String(body.username || '').trim();
      const password = String(body.password || '').trim() || crypto.randomBytes(12).toString('base64url');
      if (!username || /[:\r\n\0\s]/.test(username)) {
        return sendError(res, 400, 'Username cannot be empty or contain spaces, colons, or newlines.');
      }
      const cfg = getCurrentSettings();
      if (!cfg.exists) {
        return sendError(res, 400, 'Configuration file does not exist yet. Install Coturn or save config first.');
      }
      const next = cfg.settings;
      if (next.authMode !== 'static' && !body.switchToStaticMode) {
        return sendError(
          res,
          400,
          'Cannot add a static user while in REST API secret mode. Enable "Switch config to lt-cred-mech if needed" first.'
        );
      }
      if (next.users.some((u) => u.username === username)) {
        return sendError(res, 409, `User "${username}" already exists.`);
      }
      next.users.push({ username, password });
      if (body.switchToStaticMode) {
        next.authMode = 'static';
      }
      const raw = serializeCoturnConfig(next);
      backups.create(cfg.raw, 'user-add');
      await system.writeConfigFile(raw);
      return sendJson(res, 201, { ok: true, user: { username, password }, authMode: next.authMode });
    }

    const userMatch = pathname.match(/^\/api\/users\/([^/]+)$/);
    if (userMatch && method === 'PUT') {
      const username = decodeURIComponent(userMatch[1]);
      const body = await readJsonBody(req);
      const password = String(body.password || '').trim();
      if (!password || /[\r\n\0]/.test(password)) {
        return sendError(res, 400, 'Valid new password is required.');
      }
      const cfg = getCurrentSettings();
      const target = cfg.settings.users.find((u) => u.username === username);
      if (!target) return sendError(res, 404, `User "${username}" not found.`);
      target.password = password;
      backups.create(cfg.raw, 'user-update');
      await system.writeConfigFile(serializeCoturnConfig(cfg.settings));
      return sendJson(res, 200, { ok: true, user: target });
    }

    if (userMatch && method === 'DELETE') {
      const username = decodeURIComponent(userMatch[1]);
      const cfg = getCurrentSettings();
      const before = cfg.settings.users.length;
      cfg.settings.users = cfg.settings.users.filter((u) => u.username !== username);
      if (cfg.settings.users.length === before) {
        return sendError(res, 404, `User "${username}" not found.`);
      }
      backups.create(cfg.raw, 'user-del');
      await system.writeConfigFile(serializeCoturnConfig(cfg.settings));
      return sendJson(res, 200, { ok: true });
    }

    // --- Ephemeral REST credentials & WebRTC snippets ---
    if (pathname === '/api/credentials/ephemeral' && method === 'POST') {
      const body = await readJsonBody(req);
      const cfg = getCurrentSettings();
      const secret = body.secret || cfg.settings.staticAuthSecret;
      if (!secret) {
        return sendError(res, 400, 'No static-auth-secret configured. Set one in Configuration first.');
      }
      const creds = generateTurnRestCredentials({
        secret,
        label: body.label || 'webrtc-client',
        ttlSeconds: body.ttlSeconds || 3600,
      });
      const host = body.host || cfg.settings.externalIp?.split('/')[0] || cfg.settings.realm || 'turn.example.com';
      const snippets = buildIceServersSnippet({
        host,
        listeningPort: cfg.settings.listeningPort || 3478,
        tlsPort: cfg.settings.tlsListeningPort || 5349,
        includeTls: !cfg.settings.noTls,
        username: creds.username,
        credential: creds.credential,
      });
      return sendJson(res, 200, { ...creds, host, ...snippets });
    }

    if (pathname === '/api/firewall' && method === 'GET') {
      const cfg = getCurrentSettings();
      return sendJson(res, 200, generateFirewallRules(cfg.settings));
    }

    // --- Diagnostics: STUN UDP & TCP probe ---
    if (pathname === '/api/diagnostics/probe' && method === 'POST') {
      const body = await readJsonBody(req);
      const host = String(body.host || '').trim();
      const port = Number(body.port ?? 3478);
      const tlsPort = Number(body.tlsPort ?? 5349);
      const checkTls = body.checkTls !== false;
      if (!host || !/^[a-zA-Z0-9._:-]+$/.test(host)) {
        return sendError(res, 400, 'Provide a valid hostname or IP address.');
      }
      if (!Number.isInteger(port) || port < 1 || port > 65535) {
        return sendError(res, 400, 'STUN/TURN port must be an integer between 1 and 65535.');
      }
      if (checkTls && (!Number.isInteger(tlsPort) || tlsPort < 1 || tlsPort > 65535)) {
        return sendError(res, 400, 'TLS port must be an integer between 1 and 65535.');
      }
      const [stunUdp, tcpMain, tcpTls] = await Promise.all([
        testStunServer(host, port, 3000),
        testTcpPort(host, port, 2500),
        checkTls ? testTcpPort(host, tlsPort, 2500) : Promise.resolve(null),
      ]);
      return sendJson(res, 200, { host, stunUdp, tcpMain, tcpTls });
    }

    // --- Logs ---
    if (pathname === '/api/logs' && method === 'GET') {
      const count = Number(url.searchParams.get('lines') || 200);
      return sendJson(res, 200, await logs.getRecent(count));
    }

    if (pathname === '/api/logs/stream' && method === 'GET') {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no',
      });
      res.write(': log stream connected\n\n');
      const cleanup = logs.streamToResponse(res);
      req.on('close', cleanup);
      return;
    }

    return sendError(res, 404, `API endpoint not found: ${method} ${pathname}`);
  }

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
      if (url.pathname.startsWith('/api/')) {
        await handleApi(req, res, url);
      } else {
        serveStatic(url.pathname, res);
      }
    } catch (err) {
      if (!res.headersSent) {
        sendError(res, 400, err.message || 'Internal server error');
      } else {
        res.end();
      }
    }
  });

  return { server, appConfig, auth, system, simulator, backups };
}

// Direct CLI execution
if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  const { server, appConfig } = createAppServer();
  server.listen(appConfig.port, appConfig.host, () => {
    console.log('');
    console.log('  Coturn TURN/STUN Manager');
    console.log(`  URL:   http://${appConfig.host}:${appConfig.port}`);
    console.log(`  Mode:  ${appConfig.effectiveMode.toUpperCase()} (${appConfig.modeReason})`);
    console.log(`  Conf:  ${appConfig.configPath}`);
    console.log('');
  });
}
