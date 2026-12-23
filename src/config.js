import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
export const ROOT_DIR = path.resolve(__dirname, '..');

/**
 * Lightweight .env loader (does not overwrite existing process.env variables).
 */
export function loadDotEnv(envPath = path.join(ROOT_DIR, '.env')) {
  if (!fs.existsSync(envPath)) return;
  const content = fs.readFileSync(envPath, 'utf8');
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eqIndex = line.indexOf('=');
    if (eqIndex <= 0) continue;
    const key = line.slice(0, eqIndex).trim();
    let value = line.slice(eqIndex + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    if (!(key in process.env)) {
      process.env[key] = value;
    }
  }
}

export function checkPrivilegeStatus() {
  const isRoot = typeof process.getuid === 'function' && process.getuid() === 0;
  let hasPasswordlessSudo = false;
  if (!isRoot && process.platform === 'linux') {
    try {
      execFileSync('sudo', ['-n', 'true'], { stdio: 'ignore', timeout: 2000 });
      hasPasswordlessSudo = true;
    } catch {
      hasPasswordlessSudo = false;
    }
  }
  return {
    isRoot,
    hasPasswordlessSudo,
    canManageSystem: isRoot || hasPasswordlessSudo,
  };
}

export function createAppConfig(overrides = {}) {
  loadDotEnv();
  const dataDir = overrides.dataDir || process.env.DATA_DIR || path.join(ROOT_DIR, 'data');
  const simulatedDir = path.join(dataDir, 'simulated');
  const backupsDir = path.join(dataDir, 'backups');

  fs.mkdirSync(dataDir, { recursive: true });
  fs.mkdirSync(simulatedDir, { recursive: true });
  fs.mkdirSync(backupsDir, { recursive: true });

  const requestedMode = (overrides.mode || process.env.COTURN_MANAGER_MODE || 'auto').toLowerCase();
  const privileges = checkPrivilegeStatus();

  let effectiveMode = 'simulate';
  let modeReason = 'Running in simulation mode.';

  if (requestedMode === 'live') {
    effectiveMode = 'live';
    modeReason = privileges.canManageSystem
      ? (privileges.isRoot ? 'Running as root in live mode.' : 'Using passwordless sudo in live mode.')
      : 'Forced live mode without root/passwordless sudo; privileged commands may fail.';
  } else if (requestedMode === 'simulate') {
    effectiveMode = 'simulate';
    modeReason = 'Simulation mode explicitly enabled via COTURN_MANAGER_MODE=simulate.';
  } else {
    if (process.platform === 'linux' && privileges.canManageSystem) {
      effectiveMode = 'live';
      modeReason = privileges.isRoot
        ? 'Auto-detected root privileges; managing host Coturn server.'
        : 'Auto-detected passwordless sudo; managing host Coturn server.';
    } else {
      effectiveMode = 'simulate';
      modeReason = 'No root/passwordless sudo detected; started safely in simulation mode.';
    }
  }

  return {
    host: overrides.host || process.env.HOST || '127.0.0.1',
    port: Number(overrides.port || process.env.PORT || 3080),
    rootDir: ROOT_DIR,
    publicDir: path.join(ROOT_DIR, 'public'),
    dataDir,
    simulatedDir,
    backupsDir,
    authFilePath: path.join(dataDir, 'auth.json'),
    requestedMode,
    effectiveMode,
    modeReason,
    privileges,
    paths: {
      liveConfigPath: process.env.COTURN_CONFIG_PATH || '/etc/turnserver.conf',
      liveDefaultPath: process.env.COTURN_DEFAULT_PATH || '/etc/default/coturn',
      liveLogPath: process.env.COTURN_LOG_PATH || '/var/log/turnserver.log',
      liveUserDbPath: process.env.COTURN_USERDB_PATH || '/var/lib/turn/turndb',
      simStatePath: path.join(simulatedDir, 'state.json'),
      simConfigPath: path.join(simulatedDir, 'turnserver.conf'),
      simLogPath: path.join(simulatedDir, 'turnserver.log'),
    },
    get configPath() {
      return this.effectiveMode === 'live' ? this.paths.liveConfigPath : this.paths.simConfigPath;
    },
    get logPath() {
      return this.effectiveMode === 'live' ? this.paths.liveLogPath : this.paths.simLogPath;
    },
    setMode(newMode) {
      const normalized = String(newMode || '').toLowerCase();
      if (!['live', 'simulate'].includes(normalized)) {
        throw new Error('Mode must be "live" or "simulate".');
      }
      this.effectiveMode = normalized;
      this.requestedMode = normalized;
      this.modeReason = normalized === 'live'
        ? (this.privileges.canManageSystem
          ? 'Switched to live system mode.'
          : 'Switched to live mode without root/passwordless sudo; privileged actions may fail.')
        : 'Switched to safe simulation mode.';
      return {
        effectiveMode: this.effectiveMode,
        modeReason: this.modeReason,
        privileges: this.privileges,
      };
    },
  };
}
