import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const PRIVATE_DENIED_PEER_IPS = [
  '0.0.0.0-0.255.255.255',
  '10.0.0.0-10.255.255.255',
  '100.64.0.0-100.127.255.255',
  '127.0.0.0-127.255.255.255',
  '169.254.0.0-169.254.255.255',
  '172.16.0.0-172.31.255.255',
  '192.0.0.0-192.0.0.255',
  '192.0.2.0-192.0.2.255',
  '192.88.99.0-192.88.99.255',
  '192.168.0.0-192.168.255.255',
  '198.18.0.0-198.19.255.255',
  '198.51.100.0-198.51.100.255',
  '203.0.113.0-203.0.113.255',
  '240.0.0.0-255.255.255.255',
  '::1',
  '64:ff9b::-64:ff9b::ffff:ffff',
  '::ffff:0.0.0.0-::ffff:255.255.255.255',
  '100::-100::ffff:ffff:ffff:ffff',
  '2001::-2001:1ff:ffff:ffff:ffff:ffff:ffff:ffff',
  '2002::-2002:ffff:ffff:ffff:ffff:ffff:ffff:ffff',
  'fc00::-fdff:ffff:ffff:ffff:ffff:ffff:ffff:ffff',
  'fe80::-febf:ffff:ffff:ffff:ffff:ffff:ffff:ffff',
];

const BOOLEAN_KEYS = new Set([
  'fingerprint',
  'lt-cred-mech',
  'use-auth-secret',
  'no-tlsv1',
  'no-tlsv1_1',
  'no-cli',
  'no-stdout-log',
  'no-multicast-peers',
  'no-udp',
  'no-tcp',
  'no-tls',
  'no-dtls',
  'simple-log',
  'verbose',
  'stale-nonce',
  'no-loopback-peers',
  'no-software-attribute',
  'secure-stun',
  'mobility',
]);

const NUMBER_KEYS = new Set([
  'listening-port',
  'tls-listening-port',
  'min-port',
  'max-port',
  'total-quota',
  'user-quota',
  'bps-capacity',
  'max-bps',
  'stale-nonce-value',
]);

const MULTI_KEYS = new Set([
  'user',
  'denied-peer-ip',
  'allowed-peer-ip',
  'listening-ip',
  'relay-ip',
]);

export function createDefaultSettings(overrides = {}) {
  return {
    listeningPort: 3478,
    tlsListeningPort: 5349,
    minPort: 49152,
    maxPort: 65535,
    listeningIp: [],
    relayIp: [],
    externalIp: '',
    realm: 'turn.example.com',
    serverName: 'turn.example.com',
    authMode: 'secret', // 'secret' (use-auth-secret) | 'static' (lt-cred-mech)
    staticAuthSecret: crypto.randomBytes(24).toString('hex'),
    users: [],
    fingerprint: true,
    noCli: true,
    noMulticastPeers: true,
    noLoopbackPeers: true,
    noStdoutLog: true,
    noTls: false,
    noDtls: false,
    noTlsv1: true,
    noTlsv1_1: true,
    staleNonce: true,
    simpleLog: true,
    verbose: false,
    logFile: '/var/log/turnserver.log',
    cert: '',
    pkey: '',
    totalQuota: 100,
    userQuota: 0,
    bpsCapacity: 0,
    deniedPeerIps: [...PRIVATE_DENIED_PEER_IPS],
    allowedPeerIps: [],
    ...overrides,
  };
}

export function generateDefaultConfigText(overrides = {}) {
  return serializeCoturnConfig(createDefaultSettings(overrides));
}

function assertSafeValue(value, label) {
  const str = String(value);
  if (/[\r\n\0]/.test(str)) {
    throw new Error(`Invalid control or newline character in ${label}.`);
  }
  return str;
}

export function parseCoturnConfig(rawText) {
  const text = String(rawText || '');
  const settings = createDefaultSettings({
    staticAuthSecret: '',
    users: [],
    listeningIp: [],
    relayIp: [],
    externalIp: '',
    realm: '',
    serverName: '',
    cert: '',
    pkey: '',
    logFile: '',
    deniedPeerIps: [],
    allowedPeerIps: [],
    fingerprint: false,
    noCli: false,
    noMulticastPeers: false,
    noLoopbackPeers: false,
    noStdoutLog: false,
    noTls: false,
    noDtls: false,
    noTlsv1: false,
    noTlsv1_1: false,
    staleNonce: false,
    simpleLog: false,
    verbose: false,
    totalQuota: 0,
    userQuota: 0,
    bpsCapacity: 0,
    authMode: 'static',
  });

  const extraLines = [];
  let hasUseAuthSecret = false;
  let hasLtCredMech = false;

  for (const rawLine of text.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith(';')) continue;

    const eqIdx = trimmed.indexOf('=');
    const key = (eqIdx === -1 ? trimmed : trimmed.slice(0, eqIdx)).trim().toLowerCase();
    const val = eqIdx === -1 ? '' : trimmed.slice(eqIdx + 1).trim();

    if (key === 'use-auth-secret') {
      hasUseAuthSecret = true;
      continue;
    }
    if (key === 'lt-cred-mech') {
      hasLtCredMech = true;
      continue;
    }

    switch (key) {
      case 'listening-port': settings.listeningPort = Number(val) || 3478; break;
      case 'tls-listening-port': settings.tlsListeningPort = Number(val) || 5349; break;
      case 'min-port': settings.minPort = Number(val) || 49152; break;
      case 'max-port': settings.maxPort = Number(val) || 65535; break;
      case 'listening-ip': if (val) settings.listeningIp.push(val); break;
      case 'relay-ip': if (val) settings.relayIp.push(val); break;
      case 'external-ip': settings.externalIp = val; break;
      case 'realm': settings.realm = val; break;
      case 'server-name': settings.serverName = val; break;
      case 'static-auth-secret': settings.staticAuthSecret = val; break;
      case 'user': {
        const colonIdx = val.indexOf(':');
        if (colonIdx > 0) {
          settings.users.push({
            username: val.slice(0, colonIdx),
            password: val.slice(colonIdx + 1),
          });
        }
        break;
      }
      case 'fingerprint': settings.fingerprint = true; break;
      case 'no-cli': settings.noCli = true; break;
      case 'no-multicast-peers': settings.noMulticastPeers = true; break;
      case 'no-loopback-peers': settings.noLoopbackPeers = true; break;
      case 'no-stdout-log': settings.noStdoutLog = true; break;
      case 'no-tls': settings.noTls = true; break;
      case 'no-dtls': settings.noDtls = true; break;
      case 'no-tlsv1': settings.noTlsv1 = true; break;
      case 'no-tlsv1_1': settings.noTlsv1_1 = true; break;
      case 'stale-nonce': settings.staleNonce = true; break;
      case 'simple-log': settings.simpleLog = true; break;
      case 'verbose': settings.verbose = true; break;
      case 'log-file': settings.logFile = val; break;
      case 'cert': settings.cert = val; break;
      case 'pkey': settings.pkey = val; break;
      case 'total-quota': settings.totalQuota = Number(val) || 0; break;
      case 'user-quota': settings.userQuota = Number(val) || 0; break;
      case 'bps-capacity': settings.bpsCapacity = Number(val) || 0; break;
      case 'denied-peer-ip': if (val) settings.deniedPeerIps.push(val); break;
      case 'allowed-peer-ip': if (val) settings.allowedPeerIps.push(val); break;
      default:
        if (BOOLEAN_KEYS.has(key) || NUMBER_KEYS.has(key) || MULTI_KEYS.has(key) || key) {
          extraLines.push(trimmed);
        }
        break;
    }
  }

  if (hasUseAuthSecret) {
    settings.authMode = 'secret';
  } else if (hasLtCredMech || settings.users.length > 0) {
    settings.authMode = 'static';
  } else if (settings.staticAuthSecret) {
    settings.authMode = 'secret';
  }

  settings.extraLines = extraLines;
  return settings;
}

export function validateCoturnSettings(settings) {
  const errors = [];
  const warnings = [];

  const checkPort = (value, name) => {
    const n = Number(value);
    if (!Number.isInteger(n) || n < 1 || n > 65535) {
      errors.push(`${name} must be an integer between 1 and 65535.`);
    }
    return n;
  };

  const listeningPort = checkPort(settings.listeningPort, 'Listening port');
  const tlsPort = checkPort(settings.tlsListeningPort, 'TLS listening port');
  const minPort = checkPort(settings.minPort, 'Relay min port');
  const maxPort = checkPort(settings.maxPort, 'Relay max port');

  if (listeningPort === tlsPort && !settings.noTls) {
    errors.push('Listening port and TLS listening port cannot be identical.');
  }
  if (minPort >= maxPort) {
    errors.push('Relay min port must be less than relay max port.');
  }
  if (maxPort - minPort < 10) {
    warnings.push('Relay port range is very small (< 10 ports); concurrent calls may fail.');
  }

  if (!String(settings.realm || '').trim() || !/^[a-zA-Z0-9._:-]+$/.test(String(settings.realm).trim())) {
    errors.push('Realm is required and may only contain letters, numbers, dots, hyphens, underscores, or colons.');
  }

  if (settings.serverName && !/^[a-zA-Z0-9._:-]+$/.test(String(settings.serverName).trim())) {
    errors.push('Server name contains invalid characters.');
  }

  if (settings.externalIp) {
    const ext = String(settings.externalIp).trim();
    if (!/^[a-fA-F0-9.:/]+$/.test(ext)) {
      errors.push('External IP must be an IPv4/IPv6 address or "public-ip/private-ip" mapping.');
    }
  }

  if (settings.authMode === 'secret') {
    if (!settings.staticAuthSecret || String(settings.staticAuthSecret).length < 16) {
      warnings.push('Static auth secret should be at least 16 characters long for security.');
    }
    if (/[\r\n\0]/.test(String(settings.staticAuthSecret || ''))) {
      errors.push('Static auth secret contains invalid newline/control characters.');
    }
  } else if (settings.authMode === 'static') {
    if (!Array.isArray(settings.users) || settings.users.length === 0) {
      warnings.push('No static users configured. Add at least one user for TURN authentication.');
    }
  }

  if (Array.isArray(settings.users)) {
    const seen = new Set();
    for (const user of settings.users) {
      const u = String(user.username || '');
      const p = String(user.password || '');
      if (!u || /[:\r\n\0\s]/.test(u)) {
        errors.push(`Invalid username "${u}" (cannot contain spaces, colons, or newlines).`);
      }
      if (!p || /[\r\n\0]/.test(p)) {
        errors.push(`Invalid password for user "${u}".`);
      }
      if (seen.has(u)) {
        errors.push(`Duplicate username "${u}".`);
      }
      seen.add(u);
    }
  }

  const cert = String(settings.cert || '').trim();
  const pkey = String(settings.pkey || '').trim();
  if (Boolean(cert) !== Boolean(pkey)) {
    errors.push('Both TLS certificate path and private key path must be provided together.');
  }
  if (/[\r\n\0]/.test(cert) || /[\r\n\0]/.test(pkey)) {
    errors.push('TLS certificate and private key paths cannot contain control characters.');
  }

  for (const [val, label] of [
    [settings.totalQuota, 'Total quota'],
    [settings.userQuota, 'User quota'],
    [settings.bpsCapacity, 'BPS capacity'],
  ]) {
    if (val !== undefined && val !== null && val !== '') {
      const n = Number(val);
      if (!Number.isFinite(n) || n < 0) {
        errors.push(`${label} must be a non-negative number.`);
      }
    }
  }

  const checkIpList = (list, label) => {
    for (const entry of list || []) {
      const trimmed = String(entry).trim();
      if (!trimmed) continue;
      if (!/^[a-fA-F0-9.:/-]+$/.test(trimmed)) {
        errors.push(`Invalid ${label} entry: "${trimmed}".`);
      }
    }
  };
  checkIpList(settings.listeningIp, 'listening-ip');
  checkIpList(settings.relayIp, 'relay-ip');
  checkIpList(settings.deniedPeerIps, 'denied-peer-ip');
  checkIpList(settings.allowedPeerIps, 'allowed-peer-ip');

  return { valid: errors.length === 0, errors, warnings };
}

export function serializeCoturnConfig(settings) {
  const validation = validateCoturnSettings(settings);
  if (!validation.valid) {
    throw new Error(`Invalid Coturn configuration: ${validation.errors.join(' ')}`);
  }

  const lines = [
    '# Coturn TURN/STUN Server Configuration',
    `# Managed by Coturn Manager (${new Date().toISOString()})`,
    '',
    '# Network & Listeners',
    `listening-port=${Number(settings.listeningPort)}`,
    `tls-listening-port=${Number(settings.tlsListeningPort)}`,
    `min-port=${Number(settings.minPort)}`,
    `max-port=${Number(settings.maxPort)}`,
  ];

  for (const ip of settings.listeningIp || []) {
    if (String(ip).trim()) lines.push(`listening-ip=${assertSafeValue(ip.trim(), 'listening-ip')}`);
  }
  for (const ip of settings.relayIp || []) {
    if (String(ip).trim()) lines.push(`relay-ip=${assertSafeValue(ip.trim(), 'relay-ip')}`);
  }
  if (settings.externalIp && String(settings.externalIp).trim()) {
    lines.push(`external-ip=${assertSafeValue(settings.externalIp.trim(), 'external-ip')}`);
  }

  lines.push('');
  lines.push('# Realm & Server Identity');
  lines.push(`realm=${assertSafeValue(settings.realm.trim(), 'realm')}`);
  if (settings.serverName && String(settings.serverName).trim()) {
    lines.push(`server-name=${assertSafeValue(settings.serverName.trim(), 'server-name')}`);
  }

  lines.push('');
  lines.push('# Authentication');
  if (settings.authMode === 'secret') {
    lines.push('use-auth-secret');
    if (settings.staticAuthSecret) {
      lines.push(`static-auth-secret=${assertSafeValue(settings.staticAuthSecret, 'static-auth-secret')}`);
    }
  } else {
    lines.push('lt-cred-mech');
    for (const user of settings.users || []) {
      lines.push(`user=${assertSafeValue(user.username, 'username')}:${assertSafeValue(user.password, 'password')}`);
    }
  }

  lines.push('');
  lines.push('# Protocol & Security Options');
  if (settings.fingerprint) lines.push('fingerprint');
  if (settings.noCli) lines.push('no-cli');
  if (settings.noMulticastPeers) lines.push('no-multicast-peers');
  if (settings.noLoopbackPeers) lines.push('no-loopback-peers');
  if (settings.staleNonce) lines.push('stale-nonce');
  if (settings.noTls) lines.push('no-tls');
  if (settings.noDtls) lines.push('no-dtls');
  if (settings.noTlsv1) lines.push('no-tlsv1');
  if (settings.noTlsv1_1) lines.push('no-tlsv1_1');

  if (settings.cert && settings.pkey) {
    lines.push('');
    lines.push('# TLS Certificates');
    lines.push(`cert=${assertSafeValue(settings.cert.trim(), 'cert')}`);
    lines.push(`pkey=${assertSafeValue(settings.pkey.trim(), 'pkey')}`);
  }

  if (Number(settings.totalQuota) > 0 || Number(settings.userQuota) > 0 || Number(settings.bpsCapacity) > 0) {
    lines.push('');
    lines.push('# Quotas & Bandwidth Limits');
    if (Number(settings.totalQuota) > 0) lines.push(`total-quota=${Number(settings.totalQuota)}`);
    if (Number(settings.userQuota) > 0) lines.push(`user-quota=${Number(settings.userQuota)}`);
    if (Number(settings.bpsCapacity) > 0) lines.push(`bps-capacity=${Number(settings.bpsCapacity)}`);
  }

  lines.push('');
  lines.push('# Logging');
  if (settings.logFile && String(settings.logFile).trim()) {
    lines.push(`log-file=${assertSafeValue(settings.logFile.trim(), 'log-file')}`);
  }
  if (settings.noStdoutLog) lines.push('no-stdout-log');
  if (settings.simpleLog) lines.push('simple-log');
  if (settings.verbose) lines.push('verbose');

  if ((settings.deniedPeerIps || []).length > 0) {
    lines.push('');
    lines.push('# Denied Peer IP Ranges (SSRF / internal network protection)');
    for (const entry of settings.deniedPeerIps) {
      if (String(entry).trim()) lines.push(`denied-peer-ip=${assertSafeValue(entry.trim(), 'denied-peer-ip')}`);
    }
  }

  if ((settings.allowedPeerIps || []).length > 0) {
    lines.push('');
    lines.push('# Allowed Peer IP Ranges');
    for (const entry of settings.allowedPeerIps) {
      if (String(entry).trim()) lines.push(`allowed-peer-ip=${assertSafeValue(entry.trim(), 'allowed-peer-ip')}`);
    }
  }

  if (Array.isArray(settings.extraLines) && settings.extraLines.length > 0) {
    lines.push('');
    lines.push('# Additional Directives');
    for (const line of settings.extraLines) {
      if (String(line).trim()) lines.push(assertSafeValue(line.trim(), 'extra directive'));
    }
  }

  return `${lines.join('\n')}\n`;
}

export function auditCoturnConfig(settings) {
  const checks = [];
  const add = (id, title, passed, severity, recommendation) => {
    checks.push({ id, title, passed, severity, recommendation });
  };

  add(
    'auth-secret',
    'Strong Authentication Mechanism',
    settings.authMode === 'secret'
      ? (settings.staticAuthSecret || '').length >= 24
      : (settings.users || []).every((u) => (u.password || '').length >= 12) && (settings.users || []).length > 0,
    'high',
    settings.authMode === 'secret'
      ? 'Use a static-auth-secret of at least 24 random characters for ephemeral REST credentials.'
      : 'Ensure every static user has a strong password (12+ chars), or switch to REST API auth secret.'
  );

  add(
    'ssrf-protection',
    'Internal / Private Peer IPs Blocked',
    ['10.0.0.0-10.255.255.255', '127.0.0.0-127.255.255.255', '192.168.0.0-192.168.255.255'].every((cidr) =>
      (settings.deniedPeerIps || []).includes(cidr)
    ),
    'high',
    'Block RFC1918 and loopback ranges with denied-peer-ip to prevent TURN relay SSRF abuse.'
  );

  add(
    'tls',
    'TLS Certificates Configured (turns:)',
    !settings.noTls && Boolean(settings.cert) && Boolean(settings.pkey),
    'medium',
    'Configure Let\'s Encrypt or valid TLS certificate & key so clients behind strict firewalls can use turns:5349.'
  );

  add(
    'legacy-tls',
    'Legacy TLS 1.0 / 1.1 Disabled',
    Boolean(settings.noTlsv1) && Boolean(settings.noTlsv1_1),
    'medium',
    'Enable no-tlsv1 and no-tlsv1_1 to enforce modern TLS 1.2+ connections.'
  );

  add(
    'no-cli',
    'Admin CLI Telnet Interface Disabled',
    Boolean(settings.noCli),
    'high',
    'Enable no-cli to disable the unencrypted telnet management interface on port 5766.'
  );

  add(
    'no-multicast',
    'Multicast Peer Relaying Disabled',
    Boolean(settings.noMulticastPeers),
    'medium',
    'Enable no-multicast-peers to prevent multicast amplification attacks.'
  );

  add(
    'fingerprint',
    'STUN/TURN Message Fingerprint Enabled',
    Boolean(settings.fingerprint),
    'low',
    'Enable fingerprint to include the FINGERPRINT attribute in STUN/TURN messages.'
  );

  add(
    'stale-nonce',
    'Replay Protection (stale-nonce) Enabled',
    Boolean(settings.staleNonce),
    'medium',
    'Enable stale-nonce to force nonce rotation and prevent credential replay attacks.'
  );

  add(
    'realm-custom',
    'Custom Realm Configured',
    Boolean(settings.realm) && settings.realm !== 'turn.example.com',
    'low',
    'Replace the placeholder realm "turn.example.com" with your own domain name.'
  );

  const passedCount = checks.filter((c) => c.passed).length;
  const score = Math.round((passedCount / checks.length) * 100);
  return {
    score,
    passedCount,
    totalChecks: checks.length,
    grade: score >= 90 ? 'A' : score >= 75 ? 'B' : score >= 60 ? 'C' : 'D',
    checks,
  };
}

export class BackupStore {
  constructor(backupsDir) {
    this.backupsDir = backupsDir;
    fs.mkdirSync(this.backupsDir, { recursive: true });
  }

  create(content, label = 'manual') {
    const safeLabel = String(label || 'manual').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 24) || 'manual';
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const filename = `turnserver-${stamp}-${safeLabel}.conf`;
    const fullPath = path.join(this.backupsDir, filename);
    fs.writeFileSync(fullPath, content, 'utf8');
    return {
      filename,
      size: Buffer.byteLength(content, 'utf8'),
      createdAt: new Date().toISOString(),
      label: safeLabel,
    };
  }

  list() {
    if (!fs.existsSync(this.backupsDir)) return [];
    return fs.readdirSync(this.backupsDir)
      .filter((f) => /^turnserver-[a-zA-Z0-9._-]+\.conf$/.test(f))
      .map((filename) => {
        const stat = fs.statSync(path.join(this.backupsDir, filename));
        return {
          filename,
          size: stat.size,
          createdAt: stat.mtime.toISOString(),
        };
      })
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  read(filename) {
    if (!/^turnserver-[a-zA-Z0-9._-]+\.conf$/.test(String(filename || ''))) {
      throw new Error('Invalid backup filename.');
    }
    const fullPath = path.join(this.backupsDir, filename);
    if (!fs.existsSync(fullPath)) {
      throw new Error('Backup file not found.');
    }
    return fs.readFileSync(fullPath, 'utf8');
  }

  remove(filename) {
    if (!/^turnserver-[a-zA-Z0-9._-]+\.conf$/.test(String(filename || ''))) {
      throw new Error('Invalid backup filename.');
    }
    const fullPath = path.join(this.backupsDir, filename);
    if (fs.existsSync(fullPath)) fs.unlinkSync(fullPath);
    return true;
  }
}
