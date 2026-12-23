import fs from 'node:fs';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export class LogManager {
  constructor(appConfig, simulator) {
    this.appConfig = appConfig;
    this.simulator = simulator;
  }

  async getRecent(lines = 200) {
    const count = Math.max(20, Math.min(Number(lines) || 200, 1000));
    const logPath = this.appConfig.logPath;

    if (fs.existsSync(logPath)) {
      try {
        const content = fs.readFileSync(logPath, 'utf8');
        const allLines = content.split(/\r?\n/).filter(Boolean);
        return {
          source: logPath,
          lines: allLines.slice(-count),
        };
      } catch {
        // Fall through to journalctl in live mode
      }
    }

    if (this.appConfig.effectiveMode === 'live') {
      try {
        const { stdout } = await execFileAsync(
          'journalctl',
          ['-u', 'coturn', '-n', String(count), '--no-pager'],
          { timeout: 5000 }
        );
        return {
          source: 'journalctl -u coturn',
          lines: stdout.split(/\r?\n/).filter(Boolean),
        };
      } catch (err) {
        return {
          source: 'unavailable',
          lines: [`Unable to read logs: ${err.message}`],
        };
      }
    }

    return {
      source: logPath,
      lines: [],
    };
  }

  /**
   * Streams log lines to an SSE response and returns a cleanup callback.
   */
  streamToResponse(res) {
    let closed = false;
    const send = (line) => {
      if (closed || !line || res.writableEnded || res.destroyed) return;
      res.write(`data: ${JSON.stringify({ line, ts: new Date().toISOString() })}\n\n`);
    };

    const logPath = this.appConfig.logPath;
    if (this.appConfig.effectiveMode === 'simulate') {
      let lastSize = fs.existsSync(logPath) ? fs.statSync(logPath).size : 0;
      let reading = false;
      const poll = setInterval(() => {
        if (closed || reading || !fs.existsSync(logPath)) return;
        const size = fs.statSync(logPath).size;
        if (size < lastSize) {
          lastSize = 0;
        }
        if (size > lastSize) {
          reading = true;
          const start = lastSize;
          const end = size - 1;
          const stream = fs.createReadStream(logPath, { start, end });
          let chunk = '';
          stream.on('data', (d) => { chunk += d.toString('utf8'); });
          stream.on('error', () => { reading = false; });
          stream.on('end', () => {
            reading = false;
            lastSize = size;
            for (const line of chunk.split(/\r?\n/)) {
              if (line.trim()) send(line);
            }
          });
        }
      }, 1000);

      // Periodic realistic heartbeat in simulation mode when running (poll loop delivers it once)
      const simBeat = setInterval(() => {
        if (closed) return;
        const state = this.simulator.getState();
        if (state.installed && state.running) {
          const msgs = [
            'session 001000000000000001: usage: realm=<turn.example.com>, username=<ephemeral>, rp=14, rb=8960, sp=14, sb=8960',
            'INFO: STUN Binding request served in 0.4ms',
            'session 001000000000000002: refresh allocation (lifetime=600s)',
            'INFO: total allocations active: 2, relay bandwidth: 128 kbps',
          ];
          const picked = msgs[Math.floor(Math.random() * msgs.length)];
          this.simulator.appendLog('INFO', picked);
        }
      }, 6500);

      return () => {
        closed = true;
        clearInterval(poll);
        clearInterval(simBeat);
      };
    }

    // Live mode: prefer tailing log file if readable, else journalctl -f (0 backlog to avoid duplicating GET /api/logs)
    let canReadFile = false;
    try {
      if (fs.existsSync(logPath)) {
        fs.accessSync(logPath, fs.constants.R_OK);
        canReadFile = true;
      }
    } catch {
      canReadFile = false;
    }

    const child = canReadFile
      ? spawn('tail', ['-n', '0', '-f', logPath], { stdio: ['ignore', 'pipe', 'pipe'] })
      : spawn('journalctl', ['-u', 'coturn', '-n', '0', '-f', '--no-pager'], { stdio: ['ignore', 'pipe', 'pipe'] });

    const createLineForwarder = () => {
      let remainder = '';
      return (data) => {
        const parts = (remainder + data.toString('utf8')).split(/\r?\n/);
        remainder = parts.pop() || '';
        for (const line of parts) {
          if (line.trim()) send(line);
        }
      };
    };
    child.stdout.on('data', createLineForwarder());
    child.stderr.on('data', createLineForwarder());
    child.on('error', (err) => send(`ERROR: log stream failed: ${err.message}`));

    return () => {
      closed = true;
      try { child.kill('SIGTERM'); } catch { /* ignore */ }
    };
  }
}
