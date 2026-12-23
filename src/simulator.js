import fs from 'node:fs';
import path from 'node:path';
import { generateDefaultConfigText } from './coturn-config.js';

const DEFAULT_SIM_STATE = {
  installed: false,
  version: '4.6.1-1build4',
  running: false,
  enabled: false,
  pid: null,
  startedAt: null,
  configInitialized: false,
  lastAction: 'Initialized simulation sandbox',
  updatedAt: new Date().toISOString(),
};

export class Simulator {
  constructor(appConfig) {
    this.appConfig = appConfig;
    this.statePath = appConfig.paths.simStatePath;
    this.configPath = appConfig.paths.simConfigPath;
    this.logPath = appConfig.paths.simLogPath;
    fs.mkdirSync(path.dirname(this.statePath), { recursive: true });
    if (!fs.existsSync(this.statePath)) {
      this.#writeState({ ...DEFAULT_SIM_STATE, updatedAt: new Date().toISOString() });
    }
    if (!fs.existsSync(this.logPath)) {
      fs.writeFileSync(this.logPath, '', 'utf8');
    }
  }

  getState() {
    try {
      return { ...DEFAULT_SIM_STATE, ...JSON.parse(fs.readFileSync(this.statePath, 'utf8')) };
    } catch {
      return { ...DEFAULT_SIM_STATE };
    }
  }

  #writeState(nextState) {
    nextState.updatedAt = new Date().toISOString();
    fs.writeFileSync(this.statePath, JSON.stringify(nextState, null, 2), 'utf8');
    return nextState;
  }

  appendLog(level, message) {
    const ts = new Date().toISOString().replace('T', ' ').slice(0, 19);
    const line = `${ts}: ${level}: ${message}\n`;
    fs.appendFileSync(this.logPath, line, 'utf8');
    return line.trimEnd();
  }

  async install(options = {}, emit = () => {}) {
    const emitLine = async (stream, text, delayMs = 180) => {
      emit({ type: 'log', stream, line: text });
      if (delayMs > 0) await sleep(delayMs);
    };

    emitLine('info', '[SIMULATE] Running pre-flight checks...');
    await sleep(150);
    await emitLine('stdout', '$ apt-get update', 220);
    await emitLine('stdout', 'Hit:1 http://archive.ubuntu.com/ubuntu noble InRelease', 140);
    await emitLine('stdout', 'Reading package lists... Done', 150);
    await emitLine('stdout', '$ apt-get install -y coturn', 220);
    await emitLine('stdout', 'Selecting previously unselected package coturn.', 160);
    await emitLine('stdout', 'Preparing to unpack .../coturn_4.6.1-1build4_amd64.deb ...', 160);
    await emitLine('stdout', 'Unpacking coturn (4.6.1-1build4) ...', 160);
    await emitLine('stdout', 'Setting up coturn (4.6.1-1build4) ...', 180);

    if (options.enableOnBoot !== false) {
      await emitLine('stdout', '$ sed -i "s/^#TURNSERVER_ENABLED=1/TURNSERVER_ENABLED=1/" /etc/default/coturn', 150);
      await emitLine('stdout', '$ systemctl enable coturn', 160);
      await emitLine('stdout', 'Synchronizing state of coturn.service with SysV service script...', 120);
    }

    if (options.writeDefaultConfig !== false) {
      const text = generateDefaultConfigText(options.configOverrides || {});
      fs.writeFileSync(this.configPath, text, 'utf8');
      await emitLine('info', `[SIMULATE] Wrote initial config to ${this.configPath}`, 150);
    }

    const startNow = options.startAfterInstall !== false;
    const next = this.#writeState({
      installed: true,
      version: '4.6.1-1build4',
      running: startNow,
      enabled: options.enableOnBoot !== false,
      pid: startNow ? Math.floor(12000 + Math.random() * 20000) : null,
      startedAt: startNow ? new Date().toISOString() : null,
      configInitialized: options.writeDefaultConfig !== false || fs.existsSync(this.configPath),
      lastAction: 'Installed Coturn (simulated)',
    });

    if (startNow) {
      await emitLine('stdout', '$ systemctl start coturn', 180);
      this.appendLog('INFO', `Coturn server v${next.version} started (PID ${next.pid}) [simulated]`);
      this.appendLog('INFO', 'IO method (main listener thread): epoll (with changelist)');
      this.appendLog('INFO', 'Relay address configured; STUN/TURN listener bound to 0.0.0.0:3478');
    } else {
      this.appendLog('INFO', `Coturn package v${next.version} installed (service stopped) [simulated]`);
    }

    await emitLine('info', '[SIMULATE] Coturn installation completed successfully.', 80);
    return next;
  }

  serviceAction(action) {
    const state = this.getState();
    if (!state.installed) {
      throw new Error('Coturn is not installed yet.');
    }
    switch (action) {
      case 'start':
        state.running = true;
        state.pid = Math.floor(12000 + Math.random() * 20000);
        state.startedAt = new Date().toISOString();
        state.lastAction = 'Started service (simulated)';
        this.appendLog('INFO', `turnserver started with PID ${state.pid} [simulated]`);
        this.appendLog('INFO', 'Listening for STUN/TURN on UDP/TCP port 3478');
        break;
      case 'stop':
        state.running = false;
        state.pid = null;
        state.startedAt = null;
        state.lastAction = 'Stopped service (simulated)';
        this.appendLog('INFO', 'SIGTERM received; shutting down turnserver gracefully [simulated]');
        break;
      case 'restart':
        state.running = true;
        state.pid = Math.floor(12000 + Math.random() * 20000);
        state.startedAt = new Date().toISOString();
        state.lastAction = 'Restarted service (simulated)';
        this.appendLog('INFO', 'Restarting turnserver service [simulated]');
        this.appendLog('INFO', `turnserver reloaded and running (PID ${state.pid}) [simulated]`);
        break;
      case 'reload':
        if (!state.running) throw new Error('Cannot reload a stopped service. Start it first.');
        state.lastAction = 'Reloaded configuration (simulated)';
        this.appendLog('INFO', 'SIGHUP received; reloaded turnserver.conf [simulated]');
        break;
      case 'enable':
        state.enabled = true;
        state.lastAction = 'Enabled on boot (simulated)';
        this.appendLog('INFO', 'Enabled coturn.service to start on boot [simulated]');
        break;
      case 'disable':
        state.enabled = false;
        state.lastAction = 'Disabled on boot (simulated)';
        this.appendLog('INFO', 'Disabled coturn.service auto-start [simulated]');
        break;
      default:
        throw new Error(`Unsupported service action: ${action}`);
    }
    return this.#writeState(state);
  }

  async remove(options = {}, emit = () => {}) {
    const emitLine = async (stream, text, delayMs = 160) => {
      emit({ type: 'log', stream, line: text });
      if (delayMs > 0) await sleep(delayMs);
    };

    const state = this.getState();
    await emitLine('stdout', '$ systemctl stop coturn', 180);
    await emitLine('stdout', '$ systemctl disable coturn', 150);

    if (options.purgeConfig) {
      await emitLine('stdout', '$ apt-get purge -y coturn', 220);
      await emitLine('stdout', 'Purging configuration files for coturn (4.6.1-1build4) ...', 160);
      if (fs.existsSync(this.configPath)) {
        fs.unlinkSync(this.configPath);
        await emitLine('info', `[SIMULATE] Removed ${this.configPath}`, 120);
      }
      if (options.purgeLogs && fs.existsSync(this.logPath)) {
        fs.writeFileSync(this.logPath, '', 'utf8');
        await emitLine('info', `[SIMULATE] Cleared ${this.logPath}`, 100);
      }
    } else {
      await emitLine('stdout', '$ apt-get remove -y coturn', 220);
      await emitLine('stdout', 'Removing coturn (4.6.1-1build4) ...', 160);
      await emitLine('info', '[SIMULATE] Configuration file preserved.', 120);
    }

    await emitLine('stdout', '$ apt-get autoremove -y', 140);

    const next = this.#writeState({
      ...state,
      installed: false,
      running: false,
      enabled: false,
      pid: null,
      startedAt: null,
      configInitialized: !options.purgeConfig && fs.existsSync(this.configPath),
      lastAction: options.purgeConfig ? 'Removed & purged Coturn (simulated)' : 'Removed Coturn (simulated)',
    });

    if (!options.purgeLogs) {
      this.appendLog('WARN', 'Coturn package removed [simulated]');
    }
    await emitLine('info', '[SIMULATE] Coturn removal completed.', 80);
    return next;
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
