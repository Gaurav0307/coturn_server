import fs from 'node:fs';
import os from 'node:os';
import net from 'node:net';
import path from 'node:path';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { generateDefaultConfigText } from './coturn-config.js';

const execFileAsync = promisify(execFile);

export function detectLocalIps() {
  const interfaces = os.networkInterfaces();
  const ips = [];
  for (const [name, list] of Object.entries(interfaces)) {
    for (const info of list || []) {
      if (info.internal) continue;
      ips.push({
        interface: name,
        family: info.family,
        address: info.address,
      });
    }
  }
  return ips;
}

export async function detectPackageManager() {
  const candidates = [
    { name: 'apt', bin: 'apt-get' },
    { name: 'dnf', bin: 'dnf' },
    { name: 'yum', bin: 'yum' },
    { name: 'pacman', bin: 'pacman' },
  ];
  for (const candidate of candidates) {
    try {
      await execFileAsync('which', [candidate.bin], { timeout: 2000 });
      return candidate.name;
    } catch {
      // Try next
    }
  }
  return null;
}

export function readOsRelease() {
  try {
    const text = fs.readFileSync('/etc/os-release', 'utf8');
    const info = {};
    for (const line of text.split(/\r?\n/)) {
      const idx = line.indexOf('=');
      if (idx <= 0) continue;
      const key = line.slice(0, idx);
      const val = line.slice(idx + 1).replace(/^"|"$/g, '');
      info[key] = val;
    }
    return info.PRETTY_NAME || info.NAME || `${os.type()} ${os.release()}`;
  } catch {
    return `${os.type()} ${os.release()}`;
  }
}

export function checkTcpPortInUse(port, host = '127.0.0.1', timeoutMs = 600) {
  return new Promise((resolve) => {
    const socket = new net.Socket();
    let settled = false;
    const finish = (inUse) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(inUse);
    };
    socket.setTimeout(timeoutMs);
    socket.once('connect', () => finish(true));
    socket.once('timeout', () => finish(false));
    socket.once('error', () => finish(false));
    socket.connect(port, host);
  });
}

export class SystemManager {
  constructor(appConfig, simulator) {
    this.appConfig = appConfig;
    this.simulator = simulator;
  }

  #wrapPrivileged(command, args) {
    if (this.appConfig.privileges.isRoot) {
      return { cmd: command, args };
    }
    return { cmd: 'sudo', args: ['-n', command, ...args] };
  }

  async #run(command, args, { privileged = false, timeout = 15000 } = {}) {
    const { cmd, args: finalArgs } = privileged ? this.#wrapPrivileged(command, args) : { cmd: command, args };
    return execFileAsync(cmd, finalArgs, { timeout, maxBuffer: 2 * 1024 * 1024 });
  }

  async #stream(command, args, { privileged = false, emit = () => {}, env = {} } = {}) {
    const { cmd, args: finalArgs } = privileged ? this.#wrapPrivileged(command, args) : { cmd: command, args };
    emit({ type: 'log', stream: 'info', line: `$ ${command} ${args.join(' ')}` });
    return new Promise((resolve, reject) => {
      let stderrBuf = '';
      const child = spawn(cmd, finalArgs, {
        env: { ...process.env, DEBIAN_FRONTEND: 'noninteractive', ...env },
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      const forward = (stream, chunk) => {
        const text = chunk.toString('utf8');
        if (stream === 'stderr') stderrBuf += text;
        for (const line of text.split(/\r?\n/)) {
          if (line.length > 0) {
            emit({ type: 'log', stream, line });
          }
        }
      };
      child.stdout.on('data', (chunk) => forward('stdout', chunk));
      child.stderr.on('data', (chunk) => forward('stderr', chunk));
      child.on('error', (err) => reject(err));
      child.on('close', (code) => {
        if (code === 0) resolve();
        else {
          const err = new Error(`Command "${command}" exited with status ${code}.`);
          err.stderr = stderrBuf;
          err.code = code;
          reject(err);
        }
      });
    });
  }

  async #streamApt(args, { emit = () => {}, maxAttempts = 6, retryDelayMs = 5000 } = {}) {
    const fullArgs = ['-o', 'DPkg::Lock::Timeout=120', ...args];
    const lockPattern = /Could not get lock|Unable to lock directory|Unable to acquire the dpkg frontend lock/i;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        await this.#stream('apt-get', fullArgs, { privileged: true, emit });
        return;
      } catch (err) {
        const isLocked = lockPattern.test(err.stderr || '');
        if (!isLocked || attempt === maxAttempts) {
          throw err;
        }
        emit({
          type: 'log',
          stream: 'info',
          line: `APT lock is held by another process (e.g. mint-refresh-cache or Update Manager). Waiting ${retryDelayMs / 1000}s and retrying (${attempt}/${maxAttempts - 1})...`,
        });
        await new Promise((resolve) => setTimeout(resolve, retryDelayMs));
      }
    }
  }

  async getStatus() {
    const pkgManager = await detectPackageManager();
    const osName = readOsRelease();
    const localIps = detectLocalIps();

    const base = {
      mode: this.appConfig.effectiveMode,
      modeReason: this.appConfig.modeReason,
      privileges: this.appConfig.privileges,
      os: osName,
      hostname: os.hostname(),
      uptimeSeconds: Math.floor(os.uptime()),
      arch: os.arch(),
      nodeVersion: process.version,
      packageManager: pkgManager,
      localIps,
      configPath: this.appConfig.configPath,
      logPath: this.appConfig.logPath,
    };

    if (this.appConfig.effectiveMode === 'simulate') {
      const sim = this.simulator.getState();
      return {
        ...base,
        coturn: {
          installed: sim.installed,
          version: sim.installed ? sim.version : null,
          serviceStatus: sim.installed ? (sim.running ? 'active' : 'inactive') : 'not-installed',
          running: sim.running,
          enabled: sim.enabled,
          pid: sim.pid,
          startedAt: sim.startedAt,
          configExists: fs.existsSync(this.appConfig.configPath),
          lastAction: sim.lastAction,
        },
      };
    }

    // Live system inspection
    let installed = false;
    let version = null;
    try {
      await this.#run('which', ['turnserver'], { timeout: 3000 });
      installed = true;
    } catch {
      installed = false;
    }

    if (installed) {
      try {
        const { stdout } = await this.#run('dpkg-query', ['-W', '-f=${Version}', 'coturn'], { timeout: 3000 });
        version = stdout.trim() || null;
      } catch {
        try {
          const { stdout, stderr } = await this.#run('turnserver', ['--version'], { timeout: 3000 });
          version = (stdout || stderr).trim().split('\n')[0] || 'installed';
        } catch {
          version = 'installed';
        }
      }
    }

    let serviceStatus = installed ? 'unknown' : 'not-installed';
    let running = false;
    let enabled = false;
    let pid = null;
    let startedAt = null;

    if (installed) {
      try {
        const { stdout } = await this.#run('systemctl', ['show', 'coturn', '--property=ActiveState,UnitFileState,MainPID,ActiveEnterTimestamp'], { timeout: 4000 });
        const props = {};
        for (const line of stdout.split(/\r?\n/)) {
          const idx = line.indexOf('=');
          if (idx > 0) props[line.slice(0, idx)] = line.slice(idx + 1);
        }
        serviceStatus = props.ActiveState || 'inactive';
        running = props.ActiveState === 'active';
        enabled = props.UnitFileState === 'enabled';
        pid = props.MainPID && Number(props.MainPID) > 0 ? Number(props.MainPID) : null;
        startedAt = props.ActiveEnterTimestamp && props.ActiveEnterTimestamp !== '' ? props.ActiveEnterTimestamp : null;
      } catch {
        serviceStatus = 'inactive';
      }
    }

    return {
      ...base,
      coturn: {
        installed,
        version,
        serviceStatus,
        running,
        enabled,
        pid,
        startedAt,
        configExists: fs.existsSync(this.appConfig.configPath),
      },
    };
  }

  async runPreflightChecks() {
    const status = await this.getStatus();
    const port3478InUse = await checkTcpPortInUse(3478);
    const port5349InUse = await checkTcpPortInUse(5349);

    const checks = [
      {
        id: 'os',
        label: 'Supported Linux OS',
        passed: process.platform === 'linux',
        detail: status.os,
      },
      {
        id: 'pkg',
        label: 'Package manager detected',
        passed: Boolean(status.packageManager),
        detail: status.packageManager || 'Not found (install coturn manually)',
      },
      {
        id: 'privileges',
        label: 'Install privileges',
        passed: this.appConfig.effectiveMode === 'simulate' || this.appConfig.privileges.canManageSystem,
        detail: this.appConfig.effectiveMode === 'simulate'
          ? 'Simulation mode active (no root required)'
          : (this.appConfig.privileges.isRoot
            ? 'Running as root'
            : (this.appConfig.privileges.hasPasswordlessSudo ? 'Passwordless sudo available' : 'Needs root or passwordless sudo')),
      },
      {
        id: 'port-3478',
        label: 'Port 3478 availability',
        passed: !port3478InUse || status.coturn.running,
        detail: port3478InUse
          ? (status.coturn.running ? 'In use by running Coturn service' : 'TCP 3478 already in use')
          : 'Available',
      },
      {
        id: 'port-5349',
        label: 'Port 5349 (TLS) availability',
        passed: !port5349InUse || status.coturn.running,
        detail: port5349InUse
          ? (status.coturn.running ? 'In use by running Coturn service' : 'TCP 5349 already in use')
          : 'Available',
      },
    ];

    return { checks, status };
  }

  async install(options = {}, emit = () => {}) {
    if (this.appConfig.effectiveMode === 'simulate') {
      return this.simulator.install(options, emit);
    }

    if (!this.appConfig.privileges.canManageSystem) {
      throw new Error('Root privileges or passwordless sudo are required to install Coturn in live mode.');
    }

    const pkgManager = await detectPackageManager();
    if (!pkgManager) {
      throw new Error('No supported package manager found (apt, dnf, yum, pacman).');
    }

    emit({ type: 'log', stream: 'info', line: `Detected package manager: ${pkgManager}` });

    if (pkgManager === 'apt') {
      try {
        await this.#streamApt(['update'], { emit });
      } catch (err) {
        const isLockErr = /Could not get lock|Unable to lock directory/i.test(err.stderr || '');
        if (!isLockErr) throw err;
        try {
          await this.#run('apt-cache', ['show', 'coturn'], { timeout: 5000 });
          emit({
            type: 'log',
            stream: 'stderr',
            line: 'Warning: /var/lib/apt/lists/lock is still held, but coturn is already in the local package cache. Continuing to install...',
          });
        } catch {
          throw err;
        }
      }
      await this.#streamApt(['install', '-y', 'coturn'], { emit });
      if (options.enableOnBoot !== false && fs.existsSync(this.appConfig.paths.liveDefaultPath)) {
        await this.#enableDebianCoturnDefault(emit);
      }
    } else if (pkgManager === 'dnf' || pkgManager === 'yum') {
      await this.#stream(pkgManager, ['install', '-y', 'coturn'], { privileged: true, emit });
    } else if (pkgManager === 'pacman') {
      await this.#stream('pacman', ['-Sy', '--noconfirm', 'coturn'], { privileged: true, emit });
    }

    if (options.writeDefaultConfig !== false) {
      const content = generateDefaultConfigText(options.configOverrides || {});
      await this.writeConfigFile(content, emit);
      emit({ type: 'log', stream: 'info', line: `Wrote initial config to ${this.appConfig.configPath}` });
    }

    if (options.enableOnBoot !== false) {
      await this.#stream('systemctl', ['enable', 'coturn'], { privileged: true, emit });
    }

    if (options.startAfterInstall !== false) {
      await this.#stream('systemctl', ['start', 'coturn'], { privileged: true, emit });
    }

    emit({ type: 'log', stream: 'info', line: 'Coturn installation completed successfully.' });
    return this.getStatus();
  }

  async #enableDebianCoturnDefault(emit) {
    try {
      const defaultPath = this.appConfig.paths.liveDefaultPath;
      const content = fs.readFileSync(defaultPath, 'utf8');
      const updated = content.match(/^#?\s*TURNSERVER_ENABLED=/m)
        ? content.replace(/^#?\s*TURNSERVER_ENABLED=.*/m, 'TURNSERVER_ENABLED=1')
        : `${content.trimEnd()}\nTURNSERVER_ENABLED=1\n`;
      await this.#writeFilePrivileged(defaultPath, updated);
      emit({ type: 'log', stream: 'info', line: `Enabled TURNSERVER_ENABLED=1 in ${defaultPath}` });
    } catch (err) {
      emit({ type: 'log', stream: 'stderr', line: `Warning: could not update /etc/default/coturn: ${err.message}` });
    }
  }

  async serviceAction(action) {
    const allowed = ['start', 'stop', 'restart', 'reload', 'enable', 'disable'];
    if (!allowed.includes(action)) {
      throw new Error(`Unsupported service action "${action}".`);
    }
    if (this.appConfig.effectiveMode === 'simulate') {
      this.simulator.serviceAction(action);
      return this.getStatus();
    }
    if (!this.appConfig.privileges.canManageSystem) {
      throw new Error(`Root privileges or passwordless sudo are required to ${action} Coturn.`);
    }
    await this.#run('systemctl', [action, 'coturn'], { privileged: true, timeout: 15000 });
    return this.getStatus();
  }

  async remove(options = {}, emit = () => {}) {
    if (this.appConfig.effectiveMode === 'simulate') {
      return this.simulator.remove(options, emit);
    }

    if (!this.appConfig.privileges.canManageSystem) {
      throw new Error('Root privileges or passwordless sudo are required to remove Coturn in live mode.');
    }

    const pkgManager = await detectPackageManager();
    if (!pkgManager) {
      throw new Error('No supported package manager found.');
    }

    // Best-effort stop & disable
    try {
      await this.#stream('systemctl', ['stop', 'coturn'], { privileged: true, emit });
    } catch (err) {
      emit({ type: 'log', stream: 'stderr', line: `Note: ${err.message}` });
    }
    try {
      await this.#stream('systemctl', ['disable', 'coturn'], { privileged: true, emit });
    } catch (err) {
      emit({ type: 'log', stream: 'stderr', line: `Note: ${err.message}` });
    }

    if (pkgManager === 'apt') {
      const aptCmd = options.purgeConfig ? 'purge' : 'remove';
      await this.#streamApt([aptCmd, '-y', 'coturn'], { emit });
      await this.#streamApt(['autoremove', '-y'], { emit });
    } else if (pkgManager === 'dnf' || pkgManager === 'yum') {
      await this.#stream(pkgManager, ['remove', '-y', 'coturn'], { privileged: true, emit });
    } else if (pkgManager === 'pacman') {
      const args = options.purgeConfig ? ['-Rns', '--noconfirm', 'coturn'] : ['-R', '--noconfirm', 'coturn'];
      await this.#stream('pacman', args, { privileged: true, emit });
    }

    if (options.purgeConfig) {
      for (const target of [this.appConfig.paths.liveConfigPath, this.appConfig.paths.liveUserDbPath]) {
        if (fs.existsSync(target)) {
          try {
            await this.#run('rm', ['-f', target], { privileged: true });
            emit({ type: 'log', stream: 'info', line: `Removed ${target}` });
          } catch (err) {
            emit({ type: 'log', stream: 'stderr', line: `Could not remove ${target}: ${err.message}` });
          }
        }
      }
    }

    if (options.purgeLogs && fs.existsSync(this.appConfig.paths.liveLogPath)) {
      try {
        await this.#run('rm', ['-f', this.appConfig.paths.liveLogPath], { privileged: true });
        emit({ type: 'log', stream: 'info', line: `Removed ${this.appConfig.paths.liveLogPath}` });
      } catch (err) {
        emit({ type: 'log', stream: 'stderr', line: `Could not remove log file: ${err.message}` });
      }
    }

    emit({ type: 'log', stream: 'info', line: 'Coturn removal completed.' });
    return this.getStatus();
  }

  readConfigFile() {
    const target = this.appConfig.configPath;
    if (!fs.existsSync(target)) {
      return { exists: false, path: target, content: '' };
    }
    try {
      return { exists: true, path: target, content: fs.readFileSync(target, 'utf8') };
    } catch (err) {
      if (this.appConfig.effectiveMode === 'live' && err.code === 'EACCES') {
        return { exists: true, path: target, content: '', unreadable: true };
      }
      throw err;
    }
  }

  async writeConfigFile(content, emit = null) {
    const target = this.appConfig.configPath;
    if (this.appConfig.effectiveMode === 'simulate') {
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, content, 'utf8');
      return { path: target, written: true };
    }
    if (this.appConfig.privileges.isRoot) {
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, content, 'utf8');
      await this.#ensureLogFileWritable(content, emit);
      return { path: target, written: true };
    }
    await this.#writeFilePrivileged(target, content);
    await this.#ensureLogFileWritable(content, emit);
    return { path: target, written: true };
  }

  async #ensureLogFileWritable(configContent, emit = null) {
    if (this.appConfig.effectiveMode !== 'live') return;
    const match = String(configContent || '').match(/^\s*log-file\s*=\s*(.+)$/m);
    const logFile = (match ? match[1].trim() : this.appConfig.paths.liveLogPath) || '';
    if (!logFile || logFile === 'stdout' || !logFile.startsWith('/') || /[\r\n\0]/.test(logFile)) {
      return;
    }
    try {
      const dir = path.dirname(logFile);
      await this.#run('mkdir', ['-p', dir], { privileged: true });
      await this.#run('touch', [logFile], { privileged: true });
      await this.#run('chown', ['turnserver:turnserver', logFile], { privileged: true });
      await this.#run('chmod', ['640', logFile], { privileged: true });
      if (emit) {
        emit({ type: 'log', stream: 'info', line: `Ensured ${logFile} is writable by turnserver:turnserver` });
      }
    } catch (err) {
      if (emit) {
        emit({ type: 'log', stream: 'stderr', line: `Warning: could not prepare log file ${logFile}: ${err.message}` });
      }
    }
  }

  async #writeFilePrivileged(targetPath, content) {
    const { cmd, args } = this.#wrapPrivileged('tee', [targetPath]);
    await new Promise((resolve, reject) => {
      const child = spawn(cmd, args, { stdio: ['pipe', 'ignore', 'pipe'] });
      let errBuf = '';
      child.stderr.on('data', (d) => { errBuf += d.toString('utf8'); });
      child.on('error', reject);
      child.on('close', (code) => {
        if (code === 0) resolve();
        else reject(new Error(errBuf.trim() || `Failed to write ${targetPath} (exit ${code}).`));
      });
      child.stdin.write(content, 'utf8');
      child.stdin.end();
    });
  }
}
