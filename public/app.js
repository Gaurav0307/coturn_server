const state = {
  auth: { configured: false, authenticated: false, user: null, mode: 'simulate' },
  view: 'overview',
  status: null,
  preflight: null,
  configData: null,
  configTab: 'form',
  usersData: null,
  firewall: null,
  backups: [],
  ephemeralResult: null,
  probeResult: null,
  iceCandidates: [],
  iceStatus: 'idle',
  activeIceCleanup: null,
  logLines: [],
  logSource: '',
  logFilter: '',
  logLevel: 'ALL',
  logPaused: false,
  logEventSource: null,
  operationRunning: false,
  operationLines: [],
};

const VIEW_META = {
  overview: ['Overview', 'Coturn TURN/STUN server status and quick lifecycle controls'],
  lifecycle: ['Install & Remove', 'Pre-flight checks, guided installation, and safe uninstallation'],
  config: ['Configuration', 'Structured editor, raw turnserver.conf, validation, and security audit'],
  credentials: ['Credentials', 'Ephemeral REST API secrets, WebRTC snippets, and static TURN users'],
  diagnostics: ['Test & Firewall', 'UDP STUN probe, live browser ICE tester, and firewall rules'],
  logs: ['Live Logs', 'Real-time Coturn log streaming via Server-Sent Events'],
  backups: ['Backups', 'Automatic and manual snapshots of turnserver.conf'],
  settings: ['Admin & Mode', 'Switch between Simulation and Live mode, or update password'],
};

function esc(str) {
  return String(str ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function formatDuration(seconds) {
  const s = Math.max(0, Math.floor(Number(seconds) || 0));
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (d > 0) return `${d}d ${h}h ${m}m`;
  if (h > 0) return `${h}h ${m}m`;
  return `${m}m ${s % 60}s`;
}

function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function toast(message, type = 'info') {
  const container = document.getElementById('toast-container');
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.textContent = message;
  container.appendChild(el);
  setTimeout(() => el.remove(), 4200);
}

async function copyText(text, label = 'Copied to clipboard') {
  try {
    await navigator.clipboard.writeText(text);
    toast(label, 'success');
  } catch {
    toast('Clipboard copy failed', 'error');
  }
}

async function api(path, options = {}) {
  const res = await fetch(path, {
    headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
    ...options,
    body: options.body && typeof options.body !== 'string' ? JSON.stringify(options.body) : options.body,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    if (res.status === 401 && path !== '/api/auth/login') {
      state.auth.authenticated = false;
      showAuthScreen();
    }
    throw new Error(data.error || `Request failed (${res.status})`);
  }
  return data;
}

async function streamPost(path, body, onEvent) {
  const res = await fetch(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.error || `Request failed (${res.status})`);
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const parts = buffer.split('\n\n');
    buffer = parts.pop() || '';
    for (const part of parts) {
      const line = part.split('\n').find((l) => l.startsWith('data: '));
      if (!line) continue;
      try {
        onEvent(JSON.parse(line.slice(6)));
      } catch {
        // Ignore malformed frame
      }
    }
  }
}

function showModal(title, htmlContent) {
  document.getElementById('modal-title').textContent = title;
  document.getElementById('modal-body').innerHTML = htmlContent;
  document.getElementById('modal-backdrop').classList.remove('hidden');
}

function closeModal() {
  document.getElementById('modal-backdrop').classList.add('hidden');
}

function renderModeBadges() {
  const mode = state.status?.mode || state.auth?.mode || 'simulate';
  const label = mode === 'live' ? 'LIVE SYSTEM MODE' : 'SIMULATION MODE';
  const cls = mode === 'live' ? 'mode-pill mode-live' : 'mode-pill mode-simulate';

  const authPill = document.getElementById('auth-mode-pill');
  if (authPill) {
    authPill.className = cls;
    authPill.textContent = label;
  }
  const sidePill = document.getElementById('sidebar-mode-badge');
  if (sidePill) {
    sidePill.className = cls;
    sidePill.textContent = label;
  }

  const banner = document.getElementById('sim-banner');
  if (banner) {
    if (mode === 'simulate') {
      banner.classList.remove('hidden');
      document.getElementById('sim-banner-reason').textContent =
        state.status?.modeReason || 'Actions run safely in ./data/simulated without modifying the host OS.';
    } else {
      banner.classList.add('hidden');
    }
  }
}

function showAuthScreen() {
  document.getElementById('app-shell').classList.add('hidden');
  document.getElementById('auth-screen').classList.remove('hidden');
  stopLogStream();
  renderModeBadges();

  const isSetup = !state.auth.configured;
  document.getElementById('auth-title').textContent = isSetup ? 'Create Admin Account' : 'Sign In';
  document.getElementById('auth-subtitle').textContent = isSetup
    ? 'First-run setup: create an administrator password (min. 8 characters).'
    : 'Sign in to manage your Coturn TURN/STUN server.';
  document.getElementById('auth-submit').textContent = isSetup ? 'Create Account & Enter' : 'Sign In';
  document.getElementById('auth-confirm-wrap').classList.toggle('hidden', !isSetup);
  document.getElementById('auth-password').setAttribute('autocomplete', isSetup ? 'new-password' : 'current-password');
  document.getElementById('auth-error').classList.add('hidden');
}

function showAppShell() {
  document.getElementById('auth-screen').classList.add('hidden');
  document.getElementById('app-shell').classList.remove('hidden');
}

async function initAuth() {
  try {
    state.auth = await api('/api/auth/status');
  } catch (err) {
    toast(err.message, 'error');
    return;
  }
  if (state.auth.authenticated) {
    showAppShell();
    await loadAllData();
    switchView(state.view);
  } else {
    showAuthScreen();
  }
}

async function loadAllData() {
  try {
    const [status, configData, backupsData, firewall] = await Promise.all([
      api('/api/status'),
      api('/api/config'),
      api('/api/backups'),
      api('/api/firewall'),
    ]);
    state.status = status;
    state.configData = configData;
    state.backups = backupsData.backups || [];
    state.firewall = firewall;
    renderModeBadges();
    renderCurrentView();
  } catch (err) {
    toast(err.message, 'error');
  }
}

async function switchView(view) {
  state.view = view;
  document.querySelectorAll('.nav-item').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.view === view);
  });
  document.querySelectorAll('.view').forEach((el) => {
    el.classList.toggle('active', el.id === `view-${view}`);
  });
  const [title, subtitle] = VIEW_META[view] || ['Coturn Manager', ''];
  document.getElementById('page-title').textContent = title;
  document.getElementById('page-subtitle').textContent = subtitle;

  if (view === 'lifecycle') {
    try {
      state.preflight = await api('/api/preflight');
    } catch (err) {
      toast(err.message, 'error');
    }
  }
  if (view === 'credentials') {
    try {
      state.usersData = await api('/api/users');
    } catch (err) {
      toast(err.message, 'error');
    }
  }
  if (view === 'logs') {
    await loadRecentLogs();
    startLogStream();
  } else {
    stopLogStream();
  }
  renderCurrentView();
}

function renderCurrentView() {
  switch (state.view) {
    case 'overview': renderOverview(); break;
    case 'lifecycle': renderLifecycle(); break;
    case 'config': renderConfig(); break;
    case 'credentials': renderCredentials(); break;
    case 'diagnostics': renderDiagnostics(); break;
    case 'logs': renderLogs(); break;
    case 'backups': renderBackups(); break;
    case 'settings': renderSettings(); break;
  }
}

async function runServiceAction(action) {
  try {
    const res = await api(`/api/service/${action}`, { method: 'POST' });
    toast(`Service ${action} completed.`, 'success');
    await loadAllData();
    if (res.status) {
      state.status = { ...state.status, ...res.status };
      renderCurrentView();
    }
  } catch (err) {
    toast(err.message, 'error');
  }
}

// ==================== OVERVIEW ====================
function renderOverview() {
  const el = document.getElementById('view-overview');
  const st = state.status;
  if (!st) {
    el.innerHTML = '<div class="card muted">Loading server status...</div>';
    return;
  }
  const c = st.coturn;
  const cfg = st.configSummary;
  const statusBadge = !c.installed
    ? '<span class="badge badge-muted"><span class="dot"></span>Not Installed</span>'
    : c.running
      ? '<span class="badge badge-green"><span class="dot"></span>Running</span>'
      : '<span class="badge badge-amber"><span class="dot"></span>Stopped</span>';

  const gradeClass = cfg?.securityGrade === 'A' ? 'badge-green'
    : cfg?.securityGrade === 'B' ? 'badge-blue'
      : cfg?.securityGrade === 'C' ? 'badge-amber' : 'badge-red';

  const ipsList = (st.localIps || []).map((i) => `${i.interface}: ${i.address}`).join(', ') || 'None detected';

  el.innerHTML = `
    <div class="grid-4">
      <div class="stat-card">
        <div class="stat-label">Coturn Package</div>
        <div class="stat-value">${c.installed ? 'Installed' : 'Not Installed'}</div>
        <div class="stat-meta">${c.installed ? `Version ${esc(c.version || 'unknown')}` : 'Go to Install & Remove to set up'}</div>
      </div>
      <div class="stat-card">
        <div class="stat-label">Service Status</div>
        <div class="stat-value">${statusBadge}</div>
        <div class="stat-meta">${c.pid ? `PID ${c.pid} · ` : ''}${c.enabled ? 'Enabled on boot' : 'Boot auto-start off'}</div>
      </div>
      <div class="stat-card">
        <div class="stat-label">Listeners &amp; Relay</div>
        <div class="stat-value mono" style="font-size:18px">${cfg ? `${cfg.listeningPort} / ${cfg.tlsListeningPort}` : '—'}</div>
        <div class="stat-meta">${cfg ? `Relay UDP ${cfg.minPort}-${cfg.maxPort}` : 'No config file yet'}</div>
      </div>
      <div class="stat-card">
        <div class="stat-label">Security Score</div>
        <div class="stat-value">${cfg ? `<span class="badge ${gradeClass}" style="font-size:16px">Grade ${cfg.securityGrade} · ${cfg.securityScore}%</span>` : '—'}</div>
        <div class="stat-meta">${cfg ? (cfg.authMode === 'secret' ? 'REST API Auth Secret' : `${cfg.staticUsersCount} static user(s)`) : 'Configure to run audit'}</div>
      </div>
    </div>

    <div class="grid-2">
      <div class="card">
        <div class="card-header">
          <h2>Quick Controls</h2>
          ${statusBadge}
        </div>
        ${!c.installed ? `
          <p class="muted">Coturn is not installed yet. Run the guided installer to deploy your STUN/TURN server with secure defaults.</p>
          <button class="btn btn-primary" data-jump="lifecycle">Open Install Wizard</button>
        ` : `
          <div class="row">
            <button class="btn btn-success btn-sm" id="act-start" ${c.running ? 'disabled' : ''}>Start</button>
            <button class="btn btn-secondary btn-sm" id="act-stop" ${!c.running ? 'disabled' : ''}>Stop</button>
            <button class="btn btn-secondary btn-sm" id="act-restart">Restart</button>
            <button class="btn btn-secondary btn-sm" id="act-reload" ${!c.running ? 'disabled' : ''}>Reload Config</button>
            <button class="btn btn-ghost btn-sm" id="act-boot">${c.enabled ? 'Disable Boot Start' : 'Enable Boot Start'}</button>
          </div>
          <p class="muted small" style="margin-top:14px">
            ${c.lastAction ? `Last action: <strong>${esc(c.lastAction)}</strong>` : `Systemd unit: <span class="mono">coturn.service</span>`}
          </p>
        `}
      </div>

      <div class="card">
        <div class="card-header">
          <h2>Host Environment</h2>
          <span class="badge ${st.mode === 'live' ? 'badge-green' : 'badge-amber'}">${st.mode.toUpperCase()}</span>
        </div>
        <dl class="kv-list">
          <dt>Operating System</dt><dd>${esc(st.os)}</dd>
          <dt>Package Manager</dt><dd>${esc(st.packageManager || 'Not detected')}</dd>
          <dt>Hostname / Arch</dt><dd>${esc(st.hostname)} (${esc(st.arch)})</dd>
          <dt>Node.js / Uptime</dt><dd>${esc(st.nodeVersion)} · ${formatDuration(st.uptimeSeconds)}</dd>
          <dt>Network IPs</dt><dd>${esc(ipsList)}</dd>
          <dt>Config File</dt><dd>${esc(st.configPath)}</dd>
        </dl>
      </div>
    </div>

    <div class="card">
      <div class="card-header">
        <h2>WebRTC Quick Jump</h2>
      </div>
      <div class="row">
        <button class="btn btn-secondary btn-sm" data-jump="config">Edit turnserver.conf</button>
        <button class="btn btn-secondary btn-sm" data-jump="credentials">Generate TURN Credentials</button>
        <button class="btn btn-secondary btn-sm" data-jump="diagnostics">Run STUN / ICE Test</button>
        <button class="btn btn-secondary btn-sm" data-jump="logs">Stream Live Logs</button>
        <button class="btn btn-secondary btn-sm" data-jump="backups">Manage Backups (${state.backups.length})</button>
      </div>
    </div>
  `;

  el.querySelectorAll('[data-jump]').forEach((b) => b.addEventListener('click', () => switchView(b.dataset.jump)));
  el.querySelector('#act-start')?.addEventListener('click', () => runServiceAction('start'));
  el.querySelector('#act-stop')?.addEventListener('click', () => runServiceAction('stop'));
  el.querySelector('#act-restart')?.addEventListener('click', () => runServiceAction('restart'));
  el.querySelector('#act-reload')?.addEventListener('click', () => runServiceAction('reload'));
  el.querySelector('#act-boot')?.addEventListener('click', () => runServiceAction(c.enabled ? 'disable' : 'enable'));
}

// ==================== LIFECYCLE (INSTALL / REMOVE) ====================
function renderLifecycle() {
  const el = document.getElementById('view-lifecycle');
  const installed = Boolean(state.status?.coturn?.installed);
  const checks = state.preflight?.checks || [];
  const defaultRealm = state.configData?.settings?.realm || 'turn.example.com';

  el.innerHTML = `
    <div class="grid-2">
      <div class="card">
        <div class="card-header">
          <h2>Pre-flight System Checks</h2>
          <button class="btn btn-ghost btn-xs" id="rerun-preflight">Re-check</button>
        </div>
        <div class="check-list">
          ${checks.length === 0 ? '<p class="muted">No checks loaded.</p>' : checks.map((ck) => `
            <div class="check-item">
              <div>
                <strong>${esc(ck.label)}</strong>
                <div class="muted small">${esc(ck.detail)}</div>
              </div>
              <span class="badge ${ck.passed ? 'badge-green' : 'badge-amber'}">${ck.passed ? 'Pass' : 'Warn'}</span>
            </div>
          `).join('')}
        </div>
      </div>

      <div class="card">
        <div class="card-header">
          <h2>Install Coturn</h2>
          <span class="badge ${installed ? 'badge-green' : 'badge-muted'}">${installed ? 'Already Installed' : 'Ready'}</span>
        </div>
        <form id="install-form" class="stack-md">
          <div class="grid-2">
            <label class="field">
              <span>Initial Realm</span>
              <input type="text" id="inst-realm" value="${esc(defaultRealm)}" required />
            </label>
            <label class="field">
              <span>External IP (optional)</span>
              <input type="text" id="inst-ext-ip" placeholder="e.g. 203.0.113.10" />
            </label>
          </div>
          <label class="field">
            <span>Authentication Mode</span>
            <select id="inst-auth-mode">
              <option value="secret">REST API Shared Secret (use-auth-secret) — Recommended</option>
              <option value="static">Static Long-Term Users (lt-cred-mech)</option>
            </select>
          </label>
          <div class="stack-sm">
            <label class="checkbox-row"><input type="checkbox" id="inst-write-cfg" checked /> Initialize hardened <span class="mono">turnserver.conf</span> (blocks private peer IPs)</label>
            <label class="checkbox-row"><input type="checkbox" id="inst-enable" checked /> Enable Coturn service on boot</label>
            <label class="checkbox-row"><input type="checkbox" id="inst-start" checked /> Start service immediately after install</label>
          </div>
          <button type="submit" class="btn btn-primary" ${state.operationRunning ? 'disabled' : ''}>
            ${state.operationRunning ? 'Operation Running...' : (installed ? 'Re-install / Repair Coturn' : 'Install Coturn Server')}
          </button>
        </form>
      </div>
    </div>

    <div class="card">
      <div class="card-header">
        <h2>Operation Output</h2>
        <button class="btn btn-ghost btn-xs" id="clear-op-log">Clear</button>
      </div>
      <div id="op-terminal" class="terminal">${renderOpLines()}</div>
    </div>

    <div class="card card-danger">
      <div class="card-header">
        <h2>Remove / Uninstall Coturn</h2>
        <span class="badge badge-red">Destructive</span>
      </div>
      <p class="muted small">Stops and disables the Coturn systemd service, then removes the package using your system package manager.</p>
      <form id="remove-form" class="stack-md" style="max-width:520px">
        <label class="checkbox-row"><input type="checkbox" id="rm-purge-cfg" /> Also purge configuration files (<span class="mono">turnserver.conf</span> &amp; user DB)</label>
        <label class="checkbox-row"><input type="checkbox" id="rm-purge-logs" /> Also delete Coturn log file</label>
        <label class="field">
          <span>Type <strong>REMOVE</strong> to confirm</span>
          <input type="text" id="rm-confirm" placeholder="REMOVE" autocomplete="off" />
        </label>
        <button type="submit" class="btn btn-danger" ${state.operationRunning || !installed ? 'disabled' : ''}>
          Uninstall Coturn
        </button>
      </form>
    </div>
  `;

  el.querySelector('#rerun-preflight').addEventListener('click', async () => {
    try {
      state.preflight = await api('/api/preflight');
      renderLifecycle();
    } catch (err) {
      toast(err.message, 'error');
    }
  });
  el.querySelector('#clear-op-log').addEventListener('click', () => {
    state.operationLines = [];
    el.querySelector('#op-terminal').innerHTML = renderOpLines();
  });

  el.querySelector('#install-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    state.operationRunning = true;
    state.operationLines = [];
    renderLifecycle();
    try {
      await streamPost('/api/install', {
        writeDefaultConfig: document.getElementById('inst-write-cfg').checked,
        enableOnBoot: document.getElementById('inst-enable').checked,
        startAfterInstall: document.getElementById('inst-start').checked,
        configOverrides: {
          realm: document.getElementById('inst-realm').value.trim(),
          serverName: document.getElementById('inst-realm').value.trim(),
          externalIp: document.getElementById('inst-ext-ip').value.trim(),
          authMode: document.getElementById('inst-auth-mode').value,
        },
      }, handleOpEvent);
    } catch (err) {
      state.operationLines.push({ stream: 'error', line: err.message });
      toast(err.message, 'error');
    } finally {
      state.operationRunning = false;
      await loadAllData();
      state.preflight = await api('/api/preflight').catch(() => state.preflight);
      renderLifecycle();
    }
  });

  el.querySelector('#remove-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const confirmVal = document.getElementById('rm-confirm').value.trim();
    if (confirmVal !== 'REMOVE') {
      toast('Please type REMOVE to confirm uninstallation.', 'error');
      return;
    }
    state.operationRunning = true;
    state.operationLines = [];
    renderLifecycle();
    try {
      await streamPost('/api/remove', {
        confirm: confirmVal,
        purgeConfig: document.getElementById('rm-purge-cfg').checked,
        purgeLogs: document.getElementById('rm-purge-logs').checked,
      }, handleOpEvent);
    } catch (err) {
      state.operationLines.push({ stream: 'error', line: err.message });
      toast(err.message, 'error');
    } finally {
      state.operationRunning = false;
      await loadAllData();
      state.preflight = await api('/api/preflight').catch(() => state.preflight);
      renderLifecycle();
    }
  });
}

function handleOpEvent(event) {
  if (event.type === 'log') {
    state.operationLines.push({ stream: event.stream || 'stdout', line: event.line });
  } else if (event.type === 'done') {
    if (event.ok) {
      state.operationLines.push({ stream: 'ok', line: 'Completed successfully.' });
      toast('Operation completed successfully.', 'success');
    } else {
      state.operationLines.push({ stream: 'error', line: `Failed: ${event.error}` });
      toast(event.error || 'Operation failed.', 'error');
    }
  }
  const term = document.getElementById('op-terminal');
  if (term) {
    term.innerHTML = renderOpLines();
    term.scrollTop = term.scrollHeight;
  }
}

function renderOpLines() {
  if (state.operationLines.length === 0) {
    return '<span class="muted">Install or removal logs will stream here in real time.</span>';
  }
  return state.operationLines.map((item) => {
    const cls = item.stream === 'info' ? 'line-info'
      : item.stream === 'stderr' ? 'line-warn'
        : item.stream === 'error' ? 'line-error'
          : item.stream === 'ok' ? 'line-ok' : '';
    return `<div class="${cls}">${esc(item.line)}</div>`;
  }).join('');
}

// ==================== CONFIGURATION ====================
function renderConfig() {
  const el = document.getElementById('view-config');
  const data = state.configData;
  if (!data) {
    el.innerHTML = '<div class="card muted">Loading configuration...</div>';
    return;
  }
  const s = data.settings;
  const audit = data.audit;
  const gradeCls = audit.grade === 'A' ? 'badge-green' : audit.grade === 'B' ? 'badge-blue' : audit.grade === 'C' ? 'badge-amber' : 'badge-red';

  el.innerHTML = `
    <div class="row-between">
      <div class="tabs">
        <button class="tab-btn ${state.configTab === 'form' ? 'active' : ''}" data-cfg-tab="form">Structured Editor</button>
        <button class="tab-btn ${state.configTab === 'raw' ? 'active' : ''}" data-cfg-tab="raw">Raw File</button>
        <button class="tab-btn ${state.configTab === 'audit' ? 'active' : ''}" data-cfg-tab="audit">Security Audit (${audit.score}%)</button>
      </div>
      <div class="row">
        <span class="muted small mono">${esc(data.path)}</span>
        <span class="badge ${gradeCls}">Grade ${audit.grade}</span>
      </div>
    </div>

    ${!data.exists ? `
      <div class="banner banner-amber">
        No <span class="mono">turnserver.conf</span> exists yet. Saving below will create it automatically with your chosen settings.
      </div>
    ` : ''}

    ${state.configTab === 'form' ? renderConfigForm(s) : state.configTab === 'raw' ? renderConfigRaw(data.raw) : renderConfigAudit(audit)}
  `;

  el.querySelectorAll('[data-cfg-tab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.configTab = btn.dataset.cfgTab;
      renderConfig();
    });
  });

  if (state.configTab === 'form') bindConfigFormHandlers();
  if (state.configTab === 'raw') bindConfigRawHandlers();
}

function renderConfigForm(s) {
  return `
    <form id="cfg-form" class="stack-md">
      <div class="grid-2">
        <div class="card stack-md">
          <div class="card-header"><h3>Network &amp; Listeners</h3></div>
          <div class="grid-2">
            <label class="field">
              <span>Listening Port (STUN/TURN)</span>
              <input type="number" id="cfg-port" value="${s.listeningPort}" min="1" max="65535" required />
            </label>
            <label class="field">
              <span>TLS Listening Port (TURNS)</span>
              <input type="number" id="cfg-tls-port" value="${s.tlsListeningPort}" min="1" max="65535" required />
            </label>
            <label class="field">
              <span>Relay Min Port</span>
              <input type="number" id="cfg-min-port" value="${s.minPort}" min="1" max="65535" required />
            </label>
            <label class="field">
              <span>Relay Max Port</span>
              <input type="number" id="cfg-max-port" value="${s.maxPort}" min="1" max="65535" required />
            </label>
          </div>
          <label class="field">
            <span>External IP (for NAT / cloud VMs)</span>
            <input type="text" id="cfg-ext-ip" value="${esc(s.externalIp)}" placeholder="203.0.113.10 or 203.0.113.10/10.0.0.5" />
          </label>
          <label class="field">
            <span>Listening IPs (comma-separated, blank = all)</span>
            <input type="text" id="cfg-listen-ip" value="${esc((s.listeningIp || []).join(', '))}" placeholder="0.0.0.0" />
          </label>
          <label class="field">
            <span>Relay IPs (comma-separated, optional)</span>
            <input type="text" id="cfg-relay-ip" value="${esc((s.relayIp || []).join(', '))}" />
          </label>
        </div>

        <div class="card stack-md">
          <div class="card-header"><h3>Identity &amp; Authentication</h3></div>
          <div class="grid-2">
            <label class="field">
              <span>Realm</span>
              <input type="text" id="cfg-realm" value="${esc(s.realm)}" placeholder="turn.yourdomain.com" required />
            </label>
            <label class="field">
              <span>Server Name</span>
              <input type="text" id="cfg-server-name" value="${esc(s.serverName)}" placeholder="turn.yourdomain.com" />
            </label>
          </div>
          <label class="field">
            <span>Authentication Mode</span>
            <select id="cfg-auth-mode">
              <option value="secret" ${s.authMode === 'secret' ? 'selected' : ''}>REST API Secret (use-auth-secret) — Ephemeral tokens</option>
              <option value="static" ${s.authMode === 'static' ? 'selected' : ''}>Long-Term Credentials (lt-cred-mech) — Static users</option>
            </select>
            <small>Note: Coturn treats these two modes as mutually exclusive.</small>
          </label>
          <label class="field" id="cfg-secret-wrap">
            <span>Static Auth Secret</span>
            <div class="input-group">
              <input type="text" id="cfg-secret" class="mono" value="${esc(s.staticAuthSecret)}" placeholder="Minimum 24 random characters" />
              <button type="button" class="btn btn-secondary btn-sm" id="btn-gen-secret">Generate</button>
            </div>
          </label>
          <div class="grid-3">
            <label class="field">
              <span>Total Quota</span>
              <input type="number" id="cfg-total-quota" value="${s.totalQuota}" min="0" />
            </label>
            <label class="field">
              <span>User Quota</span>
              <input type="number" id="cfg-user-quota" value="${s.userQuota}" min="0" />
            </label>
            <label class="field">
              <span>BPS Capacity</span>
              <input type="number" id="cfg-bps" value="${s.bpsCapacity}" min="0" />
            </label>
          </div>
        </div>
      </div>

      <div class="grid-2">
        <div class="card stack-md">
          <div class="card-header"><h3>TLS &amp; Security Hardening</h3></div>
          <label class="field">
            <span>TLS Certificate Path (<span class="mono">cert=</span>)</span>
            <input type="text" id="cfg-cert" class="mono" value="${esc(s.cert)}" placeholder="/etc/letsencrypt/live/turn.example.com/fullchain.pem" />
          </label>
          <label class="field">
            <span>TLS Private Key Path (<span class="mono">pkey=</span>)</span>
            <input type="text" id="cfg-pkey" class="mono" value="${esc(s.pkey)}" placeholder="/etc/letsencrypt/live/turn.example.com/privkey.pem" />
          </label>
          <div class="grid-2" style="gap:8px">
            <label class="checkbox-row"><input type="checkbox" id="cfg-fingerprint" ${s.fingerprint ? 'checked' : ''} /> fingerprint</label>
            <label class="checkbox-row"><input type="checkbox" id="cfg-no-cli" ${s.noCli ? 'checked' : ''} /> no-cli</label>
            <label class="checkbox-row"><input type="checkbox" id="cfg-no-multicast" ${s.noMulticastPeers ? 'checked' : ''} /> no-multicast-peers</label>
            <label class="checkbox-row"><input type="checkbox" id="cfg-no-loopback" ${s.noLoopbackPeers ? 'checked' : ''} /> no-loopback-peers</label>
            <label class="checkbox-row"><input type="checkbox" id="cfg-stale-nonce" ${s.staleNonce ? 'checked' : ''} /> stale-nonce</label>
            <label class="checkbox-row"><input type="checkbox" id="cfg-no-tlsv1" ${s.noTlsv1 ? 'checked' : ''} /> no-tlsv1</label>
            <label class="checkbox-row"><input type="checkbox" id="cfg-no-tlsv11" ${s.noTlsv1_1 ? 'checked' : ''} /> no-tlsv1_1</label>
            <label class="checkbox-row"><input type="checkbox" id="cfg-no-tls" ${s.noTls ? 'checked' : ''} /> no-tls (disable TLS)</label>
            <label class="checkbox-row"><input type="checkbox" id="cfg-no-dtls" ${s.noDtls ? 'checked' : ''} /> no-dtls</label>
            <label class="checkbox-row"><input type="checkbox" id="cfg-simple-log" ${s.simpleLog ? 'checked' : ''} /> simple-log</label>
            <label class="checkbox-row"><input type="checkbox" id="cfg-no-stdout" ${s.noStdoutLog ? 'checked' : ''} /> no-stdout-log</label>
            <label class="checkbox-row"><input type="checkbox" id="cfg-verbose" ${s.verbose ? 'checked' : ''} /> verbose</label>
          </div>
          <label class="field">
            <span>Log File Path</span>
            <input type="text" id="cfg-log-file" class="mono" value="${esc(s.logFile)}" placeholder="/var/log/turnserver.log" />
          </label>
        </div>

        <div class="card stack-md">
          <div class="card-header">
            <h3>Denied Peer IPs (SSRF Protection)</h3>
            <button type="button" class="btn btn-secondary btn-xs" id="btn-fill-private">Apply Private Range Preset</button>
          </div>
          <label class="field">
            <span>One IP or range per line (<span class="mono">denied-peer-ip=</span>)</span>
            <textarea id="cfg-denied" rows="12">${esc((s.deniedPeerIps || []).join('\n'))}</textarea>
          </label>
          <label class="field">
            <span>Allowed Peer IPs (optional, one per line)</span>
            <textarea id="cfg-allowed" rows="3">${esc((s.allowedPeerIps || []).join('\n'))}</textarea>
          </label>
        </div>
      </div>

      <div class="card row-between">
        <label class="checkbox-row">
          <input type="checkbox" id="cfg-restart" checked />
          Restart Coturn service if currently running
        </label>
        <div class="row">
          <button type="button" class="btn btn-secondary" id="btn-preview-cfg">Preview Output</button>
          <button type="submit" class="btn btn-primary">Save Configuration</button>
        </div>
      </div>
    </form>
  `;
}

function collectConfigFormSettings() {
  const splitLines = (id) => document.getElementById(id).value.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const splitCsv = (id) => document.getElementById(id).value.split(',').map((l) => l.trim()).filter(Boolean);
  return {
    ...(state.configData?.settings || {}),
    listeningPort: Number(document.getElementById('cfg-port').value),
    tlsListeningPort: Number(document.getElementById('cfg-tls-port').value),
    minPort: Number(document.getElementById('cfg-min-port').value),
    maxPort: Number(document.getElementById('cfg-max-port').value),
    externalIp: document.getElementById('cfg-ext-ip').value.trim(),
    listeningIp: splitCsv('cfg-listen-ip'),
    relayIp: splitCsv('cfg-relay-ip'),
    realm: document.getElementById('cfg-realm').value.trim(),
    serverName: document.getElementById('cfg-server-name').value.trim(),
    authMode: document.getElementById('cfg-auth-mode').value,
    staticAuthSecret: document.getElementById('cfg-secret').value.trim(),
    totalQuota: Number(document.getElementById('cfg-total-quota').value) || 0,
    userQuota: Number(document.getElementById('cfg-user-quota').value) || 0,
    bpsCapacity: Number(document.getElementById('cfg-bps').value) || 0,
    cert: document.getElementById('cfg-cert').value.trim(),
    pkey: document.getElementById('cfg-pkey').value.trim(),
    fingerprint: document.getElementById('cfg-fingerprint').checked,
    noCli: document.getElementById('cfg-no-cli').checked,
    noMulticastPeers: document.getElementById('cfg-no-multicast').checked,
    noLoopbackPeers: document.getElementById('cfg-no-loopback').checked,
    staleNonce: document.getElementById('cfg-stale-nonce').checked,
    noTlsv1: document.getElementById('cfg-no-tlsv1').checked,
    noTlsv1_1: document.getElementById('cfg-no-tlsv11').checked,
    noTls: document.getElementById('cfg-no-tls').checked,
    noDtls: document.getElementById('cfg-no-dtls').checked,
    simpleLog: document.getElementById('cfg-simple-log').checked,
    noStdoutLog: document.getElementById('cfg-no-stdout').checked,
    verbose: document.getElementById('cfg-verbose').checked,
    logFile: document.getElementById('cfg-log-file').value.trim(),
    deniedPeerIps: splitLines('cfg-denied'),
    allowedPeerIps: splitLines('cfg-allowed'),
  };
}

function bindConfigFormHandlers() {
  document.getElementById('btn-gen-secret')?.addEventListener('click', async () => {
    try {
      const res = await api('/api/config/generate-secret', { method: 'POST' });
      document.getElementById('cfg-secret').value = res.secret;
      toast('Generated 48-character random auth secret.', 'success');
    } catch (err) {
      toast(err.message, 'error');
    }
  });

  document.getElementById('btn-fill-private')?.addEventListener('click', () => {
    const presets = state.configData?.privateDeniedPresets || [];
    document.getElementById('cfg-denied').value = presets.join('\n');
    toast('Applied RFC1918 & IPv6 private range protections.', 'success');
  });

  document.getElementById('btn-preview-cfg')?.addEventListener('click', async () => {
    try {
      const settings = collectConfigFormSettings();
      const res = await api('/api/config/preview', { method: 'POST', body: { settings } });
      showModal('Generated turnserver.conf Preview', `<pre class="code-block">${esc(res.raw)}</pre>`);
    } catch (err) {
      toast(err.message, 'error');
    }
  });

  document.getElementById('cfg-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const settings = collectConfigFormSettings();
      const restartAfterSave = document.getElementById('cfg-restart').checked;
      const res = await api('/api/config', { method: 'PUT', body: { settings, restartAfterSave } });
      toast(`Configuration saved${res.backup ? ' (previous version backed up)' : ''}.`, 'success');
      await loadAllData();
    } catch (err) {
      toast(err.message, 'error');
    }
  });
}

function renderConfigRaw(raw) {
  return `
    <div class="card stack-md">
      <div class="card-header">
        <h3>Raw <span class="mono">turnserver.conf</span></h3>
        <button class="btn btn-ghost btn-xs" id="btn-copy-raw">Copy</button>
      </div>
      <textarea id="cfg-raw-text" rows="24">${esc(raw || '')}</textarea>
      <div class="row-between">
        <label class="checkbox-row"><input type="checkbox" id="raw-restart" checked /> Restart Coturn if running</label>
        <button class="btn btn-primary" id="btn-save-raw">Save Raw Config</button>
      </div>
    </div>
  `;
}

function bindConfigRawHandlers() {
  document.getElementById('btn-copy-raw')?.addEventListener('click', () => {
    copyText(document.getElementById('cfg-raw-text').value, 'Raw config copied');
  });
  document.getElementById('btn-save-raw')?.addEventListener('click', async () => {
    try {
      const raw = document.getElementById('cfg-raw-text').value;
      const restartAfterSave = document.getElementById('raw-restart').checked;
      const res = await api('/api/config', { method: 'PUT', body: { raw, restartAfterSave, backupLabel: 'raw' } });
      toast(`Raw config saved${res.backup ? ' (backup created)' : ''}.`, 'success');
      await loadAllData();
    } catch (err) {
      toast(err.message, 'error');
    }
  });
}

function renderConfigAudit(audit) {
  return `
    <div class="card stack-md">
      <div class="card-header">
        <h3>Security Hardening Audit</h3>
        <span class="badge ${audit.score >= 80 ? 'badge-green' : audit.score >= 60 ? 'badge-amber' : 'badge-red'}">
          ${audit.passedCount}/${audit.totalChecks} passed · Grade ${audit.grade} (${audit.score}%)
        </span>
      </div>
      <div class="check-list">
        ${audit.checks.map((c) => `
          <div class="check-item">
            <div>
              <strong>${esc(c.title)}</strong>
              <div class="muted small">${esc(c.recommendation)}</div>
            </div>
            <div class="row">
              <span class="badge badge-muted">${esc(c.severity)}</span>
              <span class="badge ${c.passed ? 'badge-green' : 'badge-amber'}">${c.passed ? 'Pass' : 'Action Needed'}</span>
            </div>
          </div>
        `).join('')}
      </div>
    </div>
  `;
}

// ==================== CREDENTIALS ====================
function renderCredentials() {
  const el = document.getElementById('view-credentials');
  const s = state.configData?.settings || {};
  const users = state.usersData?.users || [];
  const defaultHost = (s.externalIp || '').split('/')[0] || s.realm || 'turn.example.com';

  el.innerHTML = `
    <div class="grid-2">
      <div class="card stack-md">
        <div class="card-header">
          <h2>Ephemeral REST API Credential Generator</h2>
          <span class="badge ${s.staticAuthSecret ? 'badge-green' : 'badge-amber'}">${s.staticAuthSecret ? 'Secret Ready' : 'No Secret Set'}</span>
        </div>
        <p class="muted small">Generates RFC-compliant time-limited HMAC-SHA1 credentials for Coturn's <span class="mono">use-auth-secret</span> mode.</p>
        <form id="ephemeral-form" class="stack-md">
          <div class="grid-2">
            <label class="field">
              <span>Server Host / Domain</span>
              <input type="text" id="eph-host" value="${esc(defaultHost)}" required />
            </label>
            <label class="field">
              <span>User / Session Label</span>
              <input type="text" id="eph-label" value="webrtc-user" required />
            </label>
          </div>
          <label class="field">
            <span>Token TTL (seconds)</span>
            <select id="eph-ttl">
              <option value="900">15 minutes (900s)</option>
              <option value="3600" selected>1 hour (3600s)</option>
              <option value="21600">6 hours (21600s)</option>
              <option value="86400">24 hours (86400s)</option>
            </select>
          </label>
          <button type="submit" class="btn btn-primary" ${s.staticAuthSecret ? '' : 'disabled'}>Generate Temporary Credentials</button>
        </form>
        ${!s.staticAuthSecret ? `<p class="muted small">Set a <span class="mono">static-auth-secret</span> in Configuration to enable ephemeral token generation.</p>` : ''}

        ${state.ephemeralResult ? `
          <div class="stack-sm" style="margin-top:8px">
            <dl class="kv-list">
              <dt>Username</dt><dd>${esc(state.ephemeralResult.username)}</dd>
              <dt>Credential</dt><dd>${esc(state.ephemeralResult.credential)}</dd>
              <dt>Expires At</dt><dd>${esc(state.ephemeralResult.expiresAt)}</dd>
            </dl>
            <div class="row">
              <button class="btn btn-secondary btn-xs" id="copy-eph-js">Copy Browser JS</button>
              <button class="btn btn-secondary btn-xs" id="copy-eph-node">Copy Node.js Snippet</button>
            </div>
            <pre class="code-block">${esc(state.ephemeralResult.jsSnippet)}</pre>
          </div>
        ` : ''}
      </div>

      <div class="card stack-md">
        <div class="card-header">
          <h2>Static Long-Term Users</h2>
          <span class="badge ${s.authMode === 'static' ? 'badge-green' : 'badge-muted'}">
            Mode: ${s.authMode === 'static' ? 'Active (lt-cred-mech)' : 'REST Secret'}
          </span>
        </div>
        <form id="add-user-form" class="stack-sm">
          <div class="grid-2">
            <input type="text" id="user-name" placeholder="Username" required />
            <input type="text" id="user-pass" placeholder="Password (blank = auto)" />
          </div>
          <label class="checkbox-row small">
            <input type="checkbox" id="user-switch-mode" ${s.authMode !== 'static' ? 'checked' : ''} />
            Switch config to <span class="mono">lt-cred-mech</span> if needed
          </label>
          <button type="submit" class="btn btn-secondary btn-sm">Add Static User</button>
        </form>
        <div class="table-wrap">
          <table>
            <thead><tr><th>Username</th><th>Password</th><th>Actions</th></tr></thead>
            <tbody>
              ${users.length === 0 ? '<tr><td colspan="3" class="muted">No static users configured.</td></tr>' : users.map((u) => `
                <tr>
                  <td class="mono">${esc(u.username)}</td>
                  <td class="mono">${esc(u.password)}</td>
                  <td class="row">
                    <button class="btn btn-ghost btn-xs" data-copy-pass="${esc(u.password)}">Copy</button>
                    <button class="btn btn-danger btn-xs" data-del-user="${esc(u.username)}">Delete</button>
                  </td>
                </tr>
              `).join('')}
            </tbody>
          </table>
        </div>
      </div>
    </div>

    ${state.ephemeralResult ? `
      <div class="card stack-sm">
        <div class="card-header"><h3>Node.js Backend Token Generator</h3></div>
        <pre class="code-block">${esc(state.ephemeralResult.nodeSnippet)}</pre>
      </div>
    ` : ''}
  `;

  el.querySelector('#ephemeral-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      state.ephemeralResult = await api('/api/credentials/ephemeral', {
        method: 'POST',
        body: {
          host: document.getElementById('eph-host').value.trim(),
          label: document.getElementById('eph-label').value.trim(),
          ttlSeconds: Number(document.getElementById('eph-ttl').value),
        },
      });
      toast('Generated ephemeral WebRTC TURN credentials.', 'success');
      renderCredentials();
    } catch (err) {
      toast(err.message, 'error');
    }
  });

  el.querySelector('#copy-eph-js')?.addEventListener('click', () => copyText(state.ephemeralResult.jsSnippet, 'Browser JS copied'));
  el.querySelector('#copy-eph-node')?.addEventListener('click', () => copyText(state.ephemeralResult.nodeSnippet, 'Node.js snippet copied'));

  el.querySelector('#add-user-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      await api('/api/users', {
        method: 'POST',
        body: {
          username: document.getElementById('user-name').value.trim(),
          password: document.getElementById('user-pass').value.trim(),
          switchToStaticMode: document.getElementById('user-switch-mode').checked,
        },
      });
      toast('Static user added.', 'success');
      state.usersData = await api('/api/users');
      await loadAllData();
    } catch (err) {
      toast(err.message, 'error');
    }
  });

  el.querySelectorAll('[data-copy-pass]').forEach((b) => {
    b.addEventListener('click', () => copyText(b.dataset.copyPass, 'Password copied'));
  });
  el.querySelectorAll('[data-del-user]').forEach((b) => {
    b.addEventListener('click', async () => {
      try {
        await api(`/api/users/${encodeURIComponent(b.dataset.delUser)}`, { method: 'DELETE' });
        toast('User deleted.', 'success');
        state.usersData = await api('/api/users');
        await loadAllData();
      } catch (err) {
        toast(err.message, 'error');
      }
    });
  });
}

// ==================== DIAGNOSTICS & FIREWALL ====================
function renderDiagnostics() {
  const el = document.getElementById('view-diagnostics');
  const s = state.configData?.settings || {};
  const fw = state.firewall || { ufw: [], firewalld: [], iptables: [], portsTable: [] };
  const defaultHost = (s.externalIp || '').split('/')[0] || '127.0.0.1';

  const tlsReady = !s.noTls && Boolean(s.cert && s.pkey);
  el.innerHTML = `
    <div class="grid-2">
      <div class="card stack-md">
        <div class="card-header"><h2>Server-Side STUN / Port Probe</h2></div>
        <p class="muted small">Sends a real RFC 5389 UDP STUN Binding Request and checks TCP connectivity from the Node.js server.</p>
        <form id="probe-form" class="stack-sm">
          <div class="grid-3">
            <label class="field"><span>Host / IP</span><input type="text" id="probe-host" value="${esc(defaultHost)}" required /></label>
            <label class="field"><span>STUN/TURN Port</span><input type="number" id="probe-port" value="${s.listeningPort || 3478}" min="1" max="65535" required /></label>
            <label class="field"><span>TLS Port</span><input type="number" id="probe-tls" value="${s.tlsListeningPort || 5349}" min="1" max="65535" required /></label>
          </div>
          <label class="checkbox-row small">
            <input type="checkbox" id="probe-check-tls" ${tlsReady ? 'checked' : ''} />
            Also probe TLS port (${tlsReady ? 'TLS certs configured' : 'no cert/pkey configured — optional'})
          </label>
          <button type="submit" class="btn btn-primary btn-sm">Run Connectivity Probe</button>
        </form>
        ${state.probeResult ? `
          <div class="check-list">
            ${[state.probeResult.stunUdp, state.probeResult.tcpMain, state.probeResult.tcpTls].filter(Boolean).map((r) => `
              <div class="check-item">
                <div>
                  <strong>${esc(r.protocol)} :${r.port}</strong>
                  <div class="muted small">${r.ok
                    ? (r.mappedAddress ? `XOR-MAPPED: ${esc(r.mappedAddress.address)}:${r.mappedAddress.port} (${r.rttMs}ms)` : `Connected in ${r.rttMs}ms`)
                    : esc(r.error || 'Unreachable')}</div>
                </div>
                <span class="badge ${r.ok ? 'badge-green' : 'badge-red'}">${r.ok ? 'Open' : 'Failed'}</span>
              </div>
            `).join('')}
          </div>
        ` : ''}
      </div>

      <div class="card stack-md">
        <div class="card-header">
          <h2>Browser WebRTC ICE Tester</h2>
          <span class="badge ${state.iceStatus === 'done' ? 'badge-green' : 'badge-muted'}">${esc(state.iceStatus)}</span>
        </div>
        <form id="ice-form" class="stack-sm">
          <label class="field">
            <span>ICE Server URL</span>
            <input type="text" id="ice-url" value="stun:${esc(defaultHost)}:${s.listeningPort || 3478}" required />
          </label>
          <div class="grid-2">
            <label class="field"><span>TURN Username (optional)</span><input type="text" id="ice-user" placeholder="for turn:/turns: test" /></label>
            <label class="field"><span>TURN Credential (optional)</span><input type="text" id="ice-cred" placeholder="for turn:/turns: test" /></label>
          </div>
          <button type="submit" class="btn btn-secondary btn-sm">Gather ICE Candidates</button>
        </form>
        <div class="table-wrap">
          <table>
            <thead><tr><th>Type</th><th>Protocol</th><th>Address</th><th>Port</th></tr></thead>
            <tbody>
              ${state.iceCandidates.length === 0 ? '<tr><td colspan="4" class="muted">Run a test to inspect host, srflx, and relay candidates.</td></tr>' : state.iceCandidates.map((c) => `
                <tr>
                  <td><span class="badge ${c.type === 'relay' ? 'badge-green' : c.type === 'srflx' ? 'badge-blue' : 'badge-muted'}">${esc(c.type)}</span></td>
                  <td class="mono">${esc(c.protocol)}</td>
                  <td class="mono">${esc(c.address)}</td>
                  <td class="mono">${esc(c.port)}</td>
                </tr>
              `).join('')}
            </tbody>
          </table>
        </div>
      </div>
    </div>

    <div class="card stack-md">
      <div class="card-header"><h2>Required Ports &amp; Firewall Rules</h2></div>
      <div class="table-wrap">
        <table>
          <thead><tr><th>Protocol</th><th>Port / Range</th><th>Purpose</th></tr></thead>
          <tbody>
            ${fw.portsTable.map((p) => `<tr><td class="mono">${esc(p.protocol)}</td><td class="mono">${esc(p.port)}</td><td>${esc(p.purpose)}</td></tr>`).join('')}
          </tbody>
        </table>
      </div>
      <div class="grid-2">
        <div class="stack-sm">
          <div class="row-between"><strong class="small">UFW (Ubuntu / Debian / Mint)</strong><button class="btn btn-ghost btn-xs" id="copy-ufw">Copy</button></div>
          <pre class="code-block">${esc(fw.ufw.join('\n'))}</pre>
        </div>
        <div class="stack-sm">
          <div class="row-between"><strong class="small">firewalld (RHEL / Fedora / CentOS)</strong><button class="btn btn-ghost btn-xs" id="copy-fwd">Copy</button></div>
          <pre class="code-block">${esc(fw.firewalld.join('\n'))}</pre>
        </div>
      </div>
      <div class="stack-sm">
        <div class="row-between"><strong class="small">iptables</strong><button class="btn btn-ghost btn-xs" id="copy-ipt">Copy</button></div>
        <pre class="code-block">${esc(fw.iptables.join('\n'))}</pre>
      </div>
    </div>
  `;

  el.querySelector('#probe-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      state.probeResult = await api('/api/diagnostics/probe', {
        method: 'POST',
        body: {
          host: document.getElementById('probe-host').value.trim(),
          port: Number(document.getElementById('probe-port').value),
          tlsPort: Number(document.getElementById('probe-tls').value),
          checkTls: document.getElementById('probe-check-tls').checked,
        },
      });
      renderDiagnostics();
    } catch (err) {
      toast(err.message, 'error');
    }
  });

  el.querySelector('#ice-form')?.addEventListener('submit', (e) => {
    e.preventDefault();
    runBrowserIceTest(
      document.getElementById('ice-url').value.trim(),
      document.getElementById('ice-user').value.trim(),
      document.getElementById('ice-cred').value.trim()
    );
  });

  el.querySelector('#copy-ufw')?.addEventListener('click', () => copyText(fw.ufw.join('\n'), 'UFW rules copied'));
  el.querySelector('#copy-fwd')?.addEventListener('click', () => copyText(fw.firewalld.join('\n'), 'firewalld rules copied'));
  el.querySelector('#copy-ipt')?.addEventListener('click', () => copyText(fw.iptables.join('\n'), 'iptables rules copied'));
}

function runBrowserIceTest(url, username, credential) {
  if (typeof RTCPeerConnection === 'undefined') {
    toast('WebRTC is not supported in this browser.', 'error');
    return;
  }
  if (state.activeIceCleanup) {
    state.activeIceCleanup();
    state.activeIceCleanup = null;
  }
  state.iceCandidates = [];
  state.iceStatus = 'gathering';
  renderDiagnostics();

  const iceServer = { urls: url };
  if (username) iceServer.username = username;
  if (credential) iceServer.credential = credential;

  let pc;
  try {
    pc = new RTCPeerConnection({ iceServers: [iceServer] });
  } catch (err) {
    state.iceStatus = 'error';
    toast(err.message, 'error');
    renderDiagnostics();
    return;
  }

  let finished = false;
  let timer;
  const cleanup = () => {
    if (finished) return;
    finished = true;
    clearTimeout(timer);
    pc.onicecandidate = null;
    try { pc.close(); } catch { /* ignore */ }
    if (state.activeIceCleanup === cleanup) {
      state.activeIceCleanup = null;
    }
  };
  const finish = () => {
    if (finished) return;
    cleanup();
    state.iceStatus = 'done';
    renderDiagnostics();
  };

  state.activeIceCleanup = cleanup;
  timer = setTimeout(finish, 7000);
  pc.createDataChannel('coturn-test');
  pc.onicecandidate = (evt) => {
    if (finished) return;
    if (!evt.candidate) {
      finish();
      return;
    }
    const c = evt.candidate;
    state.iceCandidates.push({
      type: c.type || 'unknown',
      protocol: c.protocol || '',
      address: c.address || c.relatedAddress || '—',
      port: c.port ?? '—',
    });
    renderDiagnostics();
  };
  pc.createOffer().then((offer) => {
    if (finished) return;
    return pc.setLocalDescription(offer);
  }).catch((err) => {
    if (finished) return;
    cleanup();
    state.iceStatus = 'error';
    toast(err.message, 'error');
    renderDiagnostics();
  });
}

// ==================== LOGS ====================
async function loadRecentLogs() {
  try {
    const res = await api('/api/logs?lines=200');
    state.logSource = res.source || '';
    state.logLines = res.lines || [];
  } catch (err) {
    toast(err.message, 'error');
  }
}

function startLogStream() {
  stopLogStream();
  const es = new EventSource('/api/logs/stream');
  es.onmessage = (event) => {
    if (state.logPaused) return;
    try {
      const data = JSON.parse(event.data);
      if (data.line) {
        state.logLines.push(data.line);
        if (state.logLines.length > 800) state.logLines = state.logLines.slice(-800);
        const box = document.getElementById('live-log-terminal');
        if (box) {
          box.innerHTML = formatFilteredLogs();
          box.scrollTop = box.scrollHeight;
        }
      }
    } catch { /* ignore */ }
  };
  es.onerror = () => {
    if (es.readyState === EventSource.CLOSED) {
      stopLogStream();
    }
  };
  state.logEventSource = es;
}

function stopLogStream() {
  if (state.logEventSource) {
    state.logEventSource.close();
    state.logEventSource = null;
  }
}

function formatFilteredLogs() {
  const q = state.logFilter.toLowerCase();
  const lvl = state.logLevel;
  const filtered = state.logLines.filter((line) => {
    if (lvl !== 'ALL' && !line.toUpperCase().includes(lvl)) return false;
    if (q && !line.toLowerCase().includes(q)) return false;
    return true;
  });
  if (filtered.length === 0) {
    return '<span class="muted">No matching log lines yet.</span>';
  }
  return filtered.map((line) => {
    const upper = line.toUpperCase();
    const cls = upper.includes('ERROR') ? 'line-error'
      : upper.includes('WARN') ? 'line-warn'
        : upper.includes('INFO') ? 'line-info' : '';
    return `<div class="${cls}">${esc(line)}</div>`;
  }).join('');
}

function renderLogs() {
  const el = document.getElementById('view-logs');
  el.innerHTML = `
    <div class="card stack-md">
      <div class="row-between">
        <div class="row">
          <input type="text" id="log-filter" placeholder="Filter logs..." value="${esc(state.logFilter)}" style="width:240px" />
          <select id="log-level" style="width:130px">
            <option value="ALL" ${state.logLevel === 'ALL' ? 'selected' : ''}>All levels</option>
            <option value="INFO" ${state.logLevel === 'INFO' ? 'selected' : ''}>INFO</option>
            <option value="WARN" ${state.logLevel === 'WARN' ? 'selected' : ''}>WARN</option>
            <option value="ERROR" ${state.logLevel === 'ERROR' ? 'selected' : ''}>ERROR</option>
          </select>
        </div>
        <div class="row">
          <span class="muted small mono">${esc(state.logSource)}</span>
          <button class="btn btn-secondary btn-sm" id="log-pause">${state.logPaused ? 'Resume' : 'Pause'}</button>
          <button class="btn btn-ghost btn-sm" id="log-download">Download</button>
          <button class="btn btn-ghost btn-sm" id="log-clear">Clear View</button>
        </div>
      </div>
      <div id="live-log-terminal" class="terminal" style="max-height:520px;min-height:360px">${formatFilteredLogs()}</div>
    </div>
  `;

  el.querySelector('#log-filter').addEventListener('input', (e) => {
    state.logFilter = e.target.value;
    document.getElementById('live-log-terminal').innerHTML = formatFilteredLogs();
  });
  el.querySelector('#log-level').addEventListener('change', (e) => {
    state.logLevel = e.target.value;
    document.getElementById('live-log-terminal').innerHTML = formatFilteredLogs();
  });
  el.querySelector('#log-pause').addEventListener('click', () => {
    state.logPaused = !state.logPaused;
    renderLogs();
  });
  el.querySelector('#log-clear').addEventListener('click', () => {
    state.logLines = [];
    document.getElementById('live-log-terminal').innerHTML = formatFilteredLogs();
  });
  el.querySelector('#log-download').addEventListener('click', () => {
    const blob = new Blob([state.logLines.join('\n') + '\n'], { type: 'text/plain' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `coturn-logs-${new Date().toISOString().slice(0, 19).replace(/:/g, '-')}.log`;
    a.click();
    URL.revokeObjectURL(a.href);
  });

  const term = document.getElementById('live-log-terminal');
  term.scrollTop = term.scrollHeight;
}

// ==================== BACKUPS ====================
function renderBackups() {
  const el = document.getElementById('view-backups');
  el.innerHTML = `
    <div class="card stack-md">
      <div class="card-header">
        <h2>Configuration Backups</h2>
        <button class="btn btn-primary btn-sm" id="btn-create-backup">Create Snapshot Now</button>
      </div>
      <div class="table-wrap">
        <table>
          <thead><tr><th>Filename</th><th>Created</th><th>Size</th><th>Actions</th></tr></thead>
          <tbody>
            ${state.backups.length === 0 ? '<tr><td colspan="4" class="muted">No backups yet. Backups are automatically created before every config save.</td></tr>' : state.backups.map((b) => `
              <tr>
                <td class="mono">${esc(b.filename)}</td>
                <td class="small muted">${esc(new Date(b.createdAt).toLocaleString())}</td>
                <td class="small">${formatBytes(b.size)}</td>
                <td class="row">
                  <button class="btn btn-ghost btn-xs" data-view-bk="${esc(b.filename)}">Preview</button>
                  <button class="btn btn-secondary btn-xs" data-restore-bk="${esc(b.filename)}">Restore</button>
                  <button class="btn btn-danger btn-xs" data-del-bk="${esc(b.filename)}">Delete</button>
                </td>
              </tr>
            `).join('')}
          </tbody>
        </table>
      </div>
    </div>
  `;

  el.querySelector('#btn-create-backup')?.addEventListener('click', async () => {
    try {
      await api('/api/backups', { method: 'POST', body: { label: 'manual' } });
      toast('Backup snapshot created.', 'success');
      await loadAllData();
    } catch (err) {
      toast(err.message, 'error');
    }
  });

  el.querySelectorAll('[data-view-bk]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      try {
        const res = await api(`/api/backups/${encodeURIComponent(btn.dataset.viewBk)}`);
        showModal(res.filename, `<pre class="code-block">${esc(res.content)}</pre>`);
      } catch (err) {
        toast(err.message, 'error');
      }
    });
  });

  el.querySelectorAll('[data-restore-bk]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      try {
        await api(`/api/backups/${encodeURIComponent(btn.dataset.restoreBk)}/restore`, { method: 'POST' });
        toast(`Restored ${btn.dataset.restoreBk}.`, 'success');
        await loadAllData();
      } catch (err) {
        toast(err.message, 'error');
      }
    });
  });

  el.querySelectorAll('[data-del-bk]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      try {
        await api(`/api/backups/${encodeURIComponent(btn.dataset.delBk)}`, { method: 'DELETE' });
        toast('Backup deleted.', 'success');
        await loadAllData();
      } catch (err) {
        toast(err.message, 'error');
      }
    });
  });
}

// ==================== SETTINGS ====================
function renderSettings() {
  const el = document.getElementById('view-settings');
  const st = state.status || {};
  const priv = st.privileges || {};

  el.innerHTML = `
    <div class="grid-2">
      <div class="card stack-md">
        <div class="card-header"><h2>Execution Mode</h2></div>
        <p class="muted small">${esc(st.modeReason || '')}</p>
        <dl class="kv-list">
          <dt>Active Mode</dt><dd>${esc(st.mode || 'simulate')}</dd>
          <dt>Running as Root</dt><dd>${priv.isRoot ? 'Yes' : 'No'}</dd>
          <dt>Passwordless sudo</dt><dd>${priv.hasPasswordlessSudo ? 'Available' : 'Not configured'}</dd>
        </dl>
        <div class="row">
          <button class="btn ${st.mode === 'simulate' ? 'btn-primary' : 'btn-secondary'} btn-sm" id="set-sim">Simulation Mode</button>
          <button class="btn ${st.mode === 'live' ? 'btn-primary' : 'btn-secondary'} btn-sm" id="set-live">Live System Mode</button>
        </div>
        <p class="muted small">To manage the real host Coturn server, run <span class="mono">sudo npm start</span> or configure passwordless sudo for <span class="mono">apt-get</span>, <span class="mono">systemctl</span>, and <span class="mono">tee</span>.</p>
      </div>

      <div class="card stack-md">
        <div class="card-header"><h2>Change Admin Password</h2></div>
        <form id="pw-form" class="stack-md">
          <label class="field">
            <span>Current Password</span>
            <input type="password" id="pw-current" required />
          </label>
          <label class="field">
            <span>New Password (min 8 chars)</span>
            <input type="password" id="pw-new" minlength="8" required />
          </label>
          <button type="submit" class="btn btn-primary btn-sm">Update Password</button>
        </form>
      </div>
    </div>
  `;

  el.querySelector('#set-sim').addEventListener('click', async () => {
    try {
      await api('/api/mode', { method: 'POST', body: { mode: 'simulate' } });
      toast('Switched to Simulation Mode.', 'success');
      await loadAllData();
    } catch (err) {
      toast(err.message, 'error');
    }
  });
  el.querySelector('#set-live').addEventListener('click', async () => {
    try {
      await api('/api/mode', { method: 'POST', body: { mode: 'live' } });
      toast('Switched to Live System Mode.', 'info');
      await loadAllData();
    } catch (err) {
      toast(err.message, 'error');
    }
  });
  el.querySelector('#pw-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      await api('/api/auth/password', {
        method: 'POST',
        body: {
          currentPassword: document.getElementById('pw-current').value,
          newPassword: document.getElementById('pw-new').value,
        },
      });
      toast('Admin password updated.', 'success');
      e.target.reset();
    } catch (err) {
      toast(err.message, 'error');
    }
  });
}

// ==================== GLOBAL EVENTS ====================
document.getElementById('auth-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const errEl = document.getElementById('auth-error');
  errEl.classList.add('hidden');
  const username = document.getElementById('auth-username').value.trim();
  const password = document.getElementById('auth-password').value;
  const isSetup = !state.auth.configured;

  if (isSetup) {
    const confirm = document.getElementById('auth-password-confirm').value;
    if (password !== confirm) {
      errEl.textContent = 'Passwords do not match.';
      errEl.classList.remove('hidden');
      return;
    }
  }

  try {
    const endpoint = isSetup ? '/api/auth/setup' : '/api/auth/login';
    await api(endpoint, { method: 'POST', body: { username, password } });
    state.auth = await api('/api/auth/status');
    showAppShell();
    await loadAllData();
    switchView('overview');
  } catch (err) {
    errEl.textContent = err.message;
    errEl.classList.remove('hidden');
  }
});

document.getElementById('sidebar-nav').addEventListener('click', (e) => {
  const btn = e.target.closest('.nav-item');
  if (btn?.dataset.view) switchView(btn.dataset.view);
});

document.getElementById('logout-btn').addEventListener('click', async () => {
  await api('/api/auth/logout', { method: 'POST' }).catch(() => {});
  state.auth.authenticated = false;
  showAuthScreen();
});

document.getElementById('refresh-all-btn').addEventListener('click', async () => {
  await loadAllData();
  if (state.view === 'lifecycle') state.preflight = await api('/api/preflight').catch(() => state.preflight);
  if (state.view === 'credentials') state.usersData = await api('/api/users').catch(() => state.usersData);
  renderCurrentView();
  toast('Refreshed.', 'info');
});

document.getElementById('sim-banner').addEventListener('click', (e) => {
  const btn = e.target.closest('[data-jump]');
  if (btn) switchView(btn.dataset.jump);
});

document.getElementById('modal-close').addEventListener('click', closeModal);
document.getElementById('modal-backdrop').addEventListener('click', (e) => {
  if (e.target.id === 'modal-backdrop') closeModal();
});

initAuth();
