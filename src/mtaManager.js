const fs = require('fs');
const os = require('os');
const path = require('path');
const https = require('https');
const { spawn, execFile } = require('child_process');
const { EventEmitter } = require('events');
const { config } = require('./config');
const { stripAnsi, readJsonSafe } = require('./utils');
const { parseMtaConfig, createDefaultMtaConfig } = require('./xmlHelpers');
const { queryMtaServer } = require('./aseQuery');
const { getSettings, logAudit } = require('./auth');

class MtaManager extends EventEmitter {
  constructor() {
    super();
    this.process = null;
    this.status = 'offline'; // offline | starting | online | stopping | crashed | installing
    this.startedAt = null;
    this.manualStop = false;
    this.crashCount = 0;
    this.restartTimer = null;
    this.consoleBuffer = [];
    this.resourceStates = new Map(); // name -> { state, updatedAt }
    this.queryInfo = null;
    this.metrics = {
      cpuPercent: 0,
      ramUsedBytes: 0,
      ramTotalBytes: os.totalmem(),
      sysCpuPercent: 0,
      sysRamUsedBytes: os.totalmem() - os.freemem(),
      history: []
    };
    this.prevProcTicks = null;
    this.prevTotalTicks = null;
    this.prevSysCpu = null;
    this.supportedFlags = null;
    this.recentLines = new Map();
    this.logWatcherOffset = 0;
    this.lastStdoutAt = 0;
    this.publicIpCache = { ip: '', fetchedAt: 0 };
    this.installerProcess = null;
    this.playitProcess = null;
    this.playitStatus = 'stopped'; // stopped | installing | running | error
    this.playitLogs = [];
    this.listingBuffer = null;
    this.ensureDefaultConfig();
    this.startMonitors();
  }

  ensureDefaultConfig() {
    if (!fs.existsSync(config.mtaConfigPath)) {
      fs.mkdirSync(config.deathmatchDir, { recursive: true });
      fs.writeFileSync(
        config.mtaConfigPath,
        createDefaultMtaConfig({
          serverPort: config.defaults.mtaPort,
          httpPort: config.defaults.mtaHttpPort,
          maxPlayers: config.defaults.maxPlayers
        }),
        'utf8'
      );
    }
    fs.mkdirSync(config.resourcesDir, { recursive: true });
    fs.mkdirSync(config.logsDir, { recursive: true });
  }

  getExecutableInfo() {
    const candidates = process.platform === 'win32'
      ? ['MTA Server64.exe', 'MTA Server.exe']
      : ['mta-server64', 'mta-server'];

    for (const file of candidates) {
      const full = path.join(config.mtaDir, file);
      if (fs.existsSync(full)) {
        return { installed: true, path: full, filename: file };
      }
    }
    return { installed: false, path: null, filename: candidates[0] };
  }

  getMtaConfigData() {
    try {
      if (!fs.existsSync(config.mtaConfigPath)) return parseMtaConfig('');
      return parseMtaConfig(fs.readFileSync(config.mtaConfigPath, 'utf8'));
    } catch {
      return parseMtaConfig('');
    }
  }

  getConfiguredPorts() {
    const cfg = this.getMtaConfigData().settings;
    const gamePort = parseInt(cfg.serverport, 10) || config.defaults.mtaPort;
    const httpPort = parseInt(cfg.httpport, 10) || config.defaults.mtaHttpPort;
    const maxPlayers = parseInt(cfg.maxplayers, 10) || config.defaults.maxPlayers;
    return {
      gamePort,
      asePort: gamePort + 123,
      httpPort,
      maxPlayers,
      serverName: cfg.servername || 'MTA:SA Server',
      aseEnabled: cfg.ase !== '0',
      httpServerEnabled: cfg.httpserver !== '0',
      httpDownloadUrl: cfg.httpdownloadurl || ''
    };
  }

  pushConsole(line, type = 'stdout', source = 'mta') {
    const clean = stripAnsi(line).replace(/\n$/, '');
    if (!clean && type === 'stdout') return;

    const now = Date.now();
    // Deduplicate identical lines arriving from stdout + server.log tail within 1.5s
    if (source === 'logtail') {
      const seenAt = this.recentLines.get(clean);
      if (seenAt && now - seenAt < 2000) return;
    }
    this.recentLines.set(clean, now);
    if (this.recentLines.size > 400) {
      const cutoff = now - 5000;
      for (const [k, t] of this.recentLines) {
        if (t < cutoff) this.recentLines.delete(k);
      }
    }

    const inferredType = type === 'stdout' ? this.classifyLine(clean) : type;
    const entry = {
      id: `${now}-${Math.random().toString(36).slice(2, 7)}`,
      ts: new Date(now).toISOString(),
      type: inferredType,
      text: clean
    };

    const maxLines = getSettings().maxConsoleLines || 1500;
    this.consoleBuffer.push(entry);
    if (this.consoleBuffer.length > maxLines) {
      this.consoleBuffer.splice(0, this.consoleBuffer.length - maxLines);
    }

    this.parseLineState(clean);
    this.emit('console', entry);
  }

  classifyLine(line) {
    if (/\b(ERROR|FATAL|CRASH|failed|cannot|unable to)/i.test(line)) return 'error';
    if (/\b(WARNING|WARN)/i.test(line)) return 'warn';
    if (/Server started and is ready/i.test(line)) return 'success';
    if (/\b(JOIN|QUIT|CONNECT|LOGIN|LOGOUT|NICK):/i.test(line)) return 'player';
    if (/^(start|stop|restart|refresh|upgrade):/i.test(line)) return 'success';
    return 'stdout';
  }

  parseLineState(line) {
    if (/Server started and is ready to accept connections/i.test(line) || /Querying MTA master server/i.test(line)) {
      if (this.status === 'starting') {
        this.setStatus('online');
        this.crashCount = 0;
      }
    }

    // Track resource start/stop/restart/failure states
    let m;
    if ((m = line.match(/^(?:start|restart):\s*Resource '([^']+)' (?:started|restarted)/i))) {
      this.resourceStates.set(m[1], { state: 'running', updatedAt: Date.now() });
      this.emit('resourcesChanged');
    } else if ((m = line.match(/^Starting ([A-Za-z0-9_.\-\[\]]+)\s*$/))) {
      this.resourceStates.set(m[1], { state: 'running', updatedAt: Date.now() });
      this.emit('resourcesChanged');
    } else if ((m = line.match(/^stop:\s*Resource '([^']+)' stopped/i)) || (m = line.match(/^Stopping ([A-Za-z0-9_.\-\[\]]+)\s*$/))) {
      this.resourceStates.set(m[1], { state: 'stopped', updatedAt: Date.now() });
      this.emit('resourcesChanged');
    } else if ((m = line.match(/start:\s*Failed to start resource '([^']+)'/i))) {
      this.resourceStates.set(m[1], { state: 'failed', updatedAt: Date.now() });
      this.emit('resourcesChanged');
    } else if ((m = line.match(/Loaded resource '([^']+)'/i))) {
      if (!this.resourceStates.has(m[1])) {
        this.resourceStates.set(m[1], { state: 'stopped', updatedAt: Date.now() });
      }
    } else if ((m = line.match(/^===\s*Resource list/i))) {
      this.listingBuffer = true;
    } else if (this.listingBuffer && (m = line.match(/^\s*([A-Za-z0-9_.\-]+)\s+\((running|loaded|failed|starting|stopping)\)/i))) {
      const st = m[2].toLowerCase() === 'loaded' ? 'stopped' : m[2].toLowerCase();
      this.resourceStates.set(m[1], { state: st, updatedAt: Date.now() });
      this.emit('resourcesChanged');
    } else if (/^===\s*Total:/i.test(line) || /resources running/i.test(line)) {
      this.listingBuffer = false;
    }
  }

  setStatus(next) {
    if (this.status === next) return;
    this.status = next;
    this.emit('status', this.getStatusSnapshot());
  }

  async detectSupportedFlags(exePath) {
    if (this.supportedFlags) return this.supportedFlags;
    if (process.platform === 'win32') {
      this.supportedFlags = [];
      return this.supportedFlags;
    }
    return new Promise((resolve) => {
      execFile(exePath, ['--help'], { cwd: config.mtaDir, timeout: 3000 }, (err, stdout, stderr) => {
        const out = `${stdout || ''}
${stderr || ''}`;
        const flags = [];
        // Prefer basic non-ncurses terminal mode & unbuffered stdout if binary lists them
        if (/(^|\s)-t(\s|,|$)/m.test(out)) flags.push('-t');
        if (/(^|\s)-u(\s|,|$)/m.test(out)) flags.push('-u');
        if (/(^|\s)-n(\s|,|$)/m.test(out)) flags.push('-n');
        this.supportedFlags = flags;
        resolve(flags);
      });
    });
  }

  async start(actor = 'system') {
    if (this.process) {
      throw new Error('MTA server is already running or starting.');
    }
    if (this.installerProcess) {
      throw new Error('Cannot start while MTA installer is running.');
    }
    const exe = this.getExecutableInfo();
    if (!exe.installed) {
      throw new Error(`MTA server executable (${exe.filename}) not found in ${config.mtaDir}. Install it first.`);
    }

    this.ensureDefaultConfig();
    clearTimeout(this.restartTimer);
    this.restartTimer = null;
    this.manualStop = false;
    this.resourceStates.clear();
    this.prevProcTicks = null;
    this.prevTotalTicks = null;

    try {
      if (fs.existsSync(config.mtaLogPath)) {
        this.logWatcherOffset = fs.statSync(config.mtaLogPath).size;
      } else {
        this.logWatcherOffset = 0;
      }
    } catch {
      this.logWatcherOffset = 0;
    }

    if (process.platform !== 'win32') {
      try { fs.chmodSync(exe.path, 0o755); } catch {}
    }

    const flags = await this.detectSupportedFlags(exe.path);
    this.setStatus('starting');
    this.startedAt = Date.now();
    this.pushConsole(`[Panel] Starting ${exe.filename} ${flags.join(' ')} (requested by ${actor})`, 'system');
    logAudit(actor, 'server_start', `Started ${exe.filename}`);

    const child = spawn(exe.path, flags, {
      cwd: config.mtaDir,
      stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...process.env, TERM: 'dumb' }
    });

    this.process = child;

    let outRemainder = '';
    child.stdout.on('data', (chunk) => {
      this.lastStdoutAt = Date.now();
      outRemainder += chunk.toString('utf8');
      const parts = outRemainder.split(/\r?\n/);
      outRemainder = parts.pop() || '';
      for (const line of parts) {
        this.pushConsole(line, 'stdout', 'mta');
      }
    });

    let errRemainder = '';
    child.stderr.on('data', (chunk) => {
      this.lastStdoutAt = Date.now();
      errRemainder += chunk.toString('utf8');
      const parts = errRemainder.split(/\r?\n/);
      errRemainder = parts.pop() || '';
      for (const line of parts) {
        this.pushConsole(line, 'error', 'mta');
      }
    });

    child.on('error', (err) => {
      this.pushConsole(`[Panel] Failed to launch MTA server: ${err.message}`, 'error', 'system');
      this.process = null;
      this.startedAt = null;
      this.setStatus('offline');
    });

    child.on('exit', (code, signal) => {
      if (outRemainder.trim()) this.pushConsole(outRemainder, 'stdout', 'mta');
      if (errRemainder.trim()) this.pushConsole(errRemainder, 'error', 'mta');
      this.process = null;
      this.startedAt = null;
      this.queryInfo = null;
      this.metrics.cpuPercent = 0;
      this.metrics.ramUsedBytes = 0;
      for (const [k] of this.resourceStates) {
        this.resourceStates.set(k, { state: 'stopped', updatedAt: Date.now() });
      }
      this.emit('resourcesChanged');

      if (this.manualStop) {
        this.pushConsole(`[Panel] Server stopped cleanly (code=${code}, signal=${signal || 'none'}).`, 'system');
        this.setStatus('offline');
      } else {
        this.pushConsole(`[Panel] Server exited unexpectedly (code=${code}, signal=${signal || 'none'}).`, 'error');
        this.setStatus('crashed');
        const settings = getSettings();
        if (settings.autoRestartOnCrash && this.crashCount < 5) {
          this.crashCount++;
          const delaySec = Math.min(60, 5 * this.crashCount);
          this.pushConsole(`[Panel] Auto-restart scheduled in ${delaySec}s (attempt ${this.crashCount}/5)...`, 'warn');
          this.restartTimer = setTimeout(() => {
            this.start('auto-restart').catch((e) => {
              this.pushConsole(`[Panel] Auto-restart failed: ${e.message}`, 'error');
            });
          }, delaySec * 1000);
        } else if (this.crashCount >= 5) {
          this.pushConsole('[Panel] Auto-restart paused after 5 consecutive crashes. Check console errors above.', 'error');
          this.setStatus('offline');
        }
      }
    });

    // If server runs silently or stderr/stdout is buffered, fallback to online once alive after 5s
    setTimeout(() => {
      if (this.process === child && this.status === 'starting') {
        this.setStatus('online');
      }
    }, 6000);

    return this.getStatusSnapshot();
  }

  async stop(actor = 'system') {
    clearTimeout(this.restartTimer);
    this.restartTimer = null;
    this.manualStop = true;
    if (!this.process) {
      this.setStatus('offline');
      return this.getStatusSnapshot();
    }
    const child = this.process;
    this.setStatus('stopping');
    this.pushConsole(`[Panel] Sending graceful shutdown command (requested by ${actor})...`, 'system');
    logAudit(actor, 'server_stop', 'Sent shutdown command');

    try {
      child.stdin.write('shutdown\n');
    } catch {}

    await new Promise((resolve) => {
      let resolved = false;
      const done = () => {
        if (resolved) return;
        resolved = true;
        clearTimeout(t1);
        clearTimeout(t2);
        resolve();
      };
      child.once('exit', done);
      const t1 = setTimeout(() => {
        if (this.process === child) {
          this.pushConsole('[Panel] Graceful shutdown timed out; sending SIGTERM...', 'warn');
          try { child.kill('SIGTERM'); } catch {}
        }
      }, 10000);
      const t2 = setTimeout(() => {
        if (this.process === child) {
          this.pushConsole('[Panel] Process did not terminate; sending SIGKILL...', 'error');
          try { child.kill('SIGKILL'); } catch {}
        }
      }, 15000);
    });

    return this.getStatusSnapshot();
  }

  forceKill(actor = 'system') {
    clearTimeout(this.restartTimer);
    this.restartTimer = null;
    this.manualStop = true;
    if (!this.process) {
      this.setStatus('offline');
      return this.getStatusSnapshot();
    }
    this.pushConsole(`[Panel] Force killing server process (requested by ${actor}).`, 'warn');
    logAudit(actor, 'server_kill', 'Force killed MTA server process');
    try { this.process.kill('SIGKILL'); } catch {}
    return this.getStatusSnapshot();
  }

  async restart(actor = 'system') {
    this.pushConsole(`[Panel] Restarting server (requested by ${actor})...`, 'system');
    logAudit(actor, 'server_restart', 'Restarted MTA server');
    if (this.process) {
      await this.stop(actor);
    }
    await new Promise((r) => setTimeout(r, 1200));
    return this.start(actor);
  }

  sendCommand(command, actor = 'system') {
    const clean = String(command || '').replace(/[\r\n]+/g, ' ').trim();
    if (!clean) throw new Error('Command cannot be empty.');
    if (!this.process || !this.process.stdin.writable) {
      throw new Error('Server is not running.');
    }
    this.pushConsole(`> ${clean}`, 'command', 'user');
    this.process.stdin.write(`${clean}\n`);
    logAudit(actor, 'console_cmd', clean);
    return true;
  }

  runInstaller(mode = 'all', actor = 'system') {
    if (process.platform === 'win32') {
      throw new Error('Automatic Linux server download only works on Linux / Docker / Railway. On Windows, copy MTA Server files into data/mta manually.');
    }
    if (this.process) {
      throw new Error('Stop the MTA server before running the installer.');
    }
    if (this.installerProcess) {
      throw new Error('Installer is already running.');
    }

    const scriptPath = path.join(config.scriptsDir, 'install-mta.sh');
    if (!fs.existsSync(scriptPath)) {
      throw new Error('scripts/install-mta.sh not found.');
    }

    const validMode = ['all', 'server', 'resources'].includes(mode) ? mode : 'all';
    this.setStatus('installing');
    this.pushConsole(`[Installer] Running install-mta.sh (${validMode}) -> ${config.mtaDir}`, 'system');
    logAudit(actor, 'install_mta', `Mode: ${validMode}`);

    const child = spawn('bash', [scriptPath, config.mtaDir, validMode], {
      env: { ...process.env }
    });
    this.installerProcess = child;

    const handleChunk = (chunk, isErr) => {
      const lines = chunk.toString('utf8').split(/\r?\n/).filter(Boolean);
      for (const l of lines) {
        this.pushConsole(l, isErr ? 'warn' : 'system');
      }
    };

    child.stdout.on('data', (c) => handleChunk(c, false));
    child.stderr.on('data', (c) => handleChunk(c, true));
    child.on('exit', (code) => {
      this.installerProcess = null;
      this.supportedFlags = null;
      this.setStatus('offline');
      if (code === 0) {
        this.pushConsole('[Installer] Finished successfully! Ready to start server.', 'success');
        this.emit('resourcesChanged');
      } else {
        this.pushConsole(`[Installer] Failed with exit code ${code}.`, 'error');
      }
    });
    return true;
  }

  // Optional Playit.gg UDP/TCP tunnel helper for Railway or firewalled hosts
  pushPlayitLog(line) {
    const clean = stripAnsi(line).trim();
    if (!clean) return;
    this.playitLogs.push({ ts: new Date().toISOString(), text: clean });
    if (this.playitLogs.length > 200) this.playitLogs.shift();
    this.emit('playitLog', { ts: new Date().toISOString(), text: clean });
  }

  getPlayitBinaryPath() {
    return path.join(config.toolsDir, 'playit');
  }

  getPlayitStatus() {
    return {
      installed: fs.existsSync(this.getPlayitBinaryPath()),
      status: this.playitStatus,
      logs: this.playitLogs.slice(-80)
    };
  }

  installPlayit(actor = 'system') {
    if (process.platform !== 'linux' || !['x64', 'amd64'].includes(process.arch)) {
      throw new Error('Built-in Playit installer supports Linux x64 (Docker / Railway / Ubuntu VPS).');
    }
    if (this.playitStatus === 'installing' || this.playitProcess) {
      throw new Error('Playit is already running or installing.');
    }
    const outPath = this.getPlayitBinaryPath();
    fs.mkdirSync(config.toolsDir, { recursive: true });
    const url = 'https://github.com/playit-cloud/playit-agent/releases/latest/download/playit-linux-amd64';
    this.playitStatus = 'installing';
    this.pushPlayitLog(`Downloading official playit-linux-amd64 from GitHub releases...`);
    logAudit(actor, 'playit_install', 'Started playit binary download');

    const child = spawn('curl', ['-fSL', '--retry', '3', url, '-o', outPath]);
    child.stderr.on('data', (c) => this.pushPlayitLog(c.toString('utf8')));
    child.on('exit', (code) => {
      if (code === 0 && fs.existsSync(outPath)) {
        try { fs.chmodSync(outPath, 0o755); } catch {}
        this.playitStatus = 'stopped';
        this.pushPlayitLog('Playit agent installed successfully! Enter your Playit Secret Key and click Start.');
      } else {
        this.playitStatus = 'error';
        this.pushPlayitLog(`Playit download failed (exit code ${code}).`);
      }
      this.emit('status', this.getStatusSnapshot());
    });
    return true;
  }

  startPlayit(secretOverride, actor = 'system') {
    const bin = this.getPlayitBinaryPath();
    if (!fs.existsSync(bin)) {
      throw new Error('Playit binary is not installed yet. Click "Install Playit" first.');
    }
    if (this.playitProcess) {
      throw new Error('Playit tunnel is already running.');
    }
    const secret = String(secretOverride || getSettings().playitSecretKey || config.env.playitSecretFromEnv || '').trim();
    if (!secret) {
      throw new Error('Enter your Playit.gg Secret Key first.');
    }
    const secretFile = path.join(config.toolsDir, 'playit.toml');
    fs.writeFileSync(secretFile, `secret_key = "${secret.replace(/"/g, '')}"\n`, { mode: 0o600, encoding: 'utf8' });

    this.playitStatus = 'running';
    this.pushPlayitLog('Starting Playit.gg tunnel agent...');
    logAudit(actor, 'playit_start', 'Started Playit.gg tunnel agent');

    // Detect playit flag style gracefully: prefer --secret (raw key) or TOML --secret_path
    execFile(bin, ['--help'], { timeout: 3000 }, (err, stdout, stderr) => {
      const helpText = `${stdout || ''}\n${stderr || ''}`;
      const hasRawSecretFlag = /--secret(?![_a-z])/i.test(helpText);
      const args = hasRawSecretFlag
        ? ['--secret', secret]
        : helpText.includes('--secret_path')
          ? ['--secret_path', secretFile]
          : [];
      this.pushPlayitLog(`Using agent mode: ${hasRawSecretFlag ? '--secret' : args[0] || 'SECRET_KEY env'}`);
      const env = { ...process.env, SECRET_KEY: secret };
      const proc = spawn(bin, args, { env, cwd: config.toolsDir });
      this.playitProcess = proc;
      proc.stdout.on('data', (c) => this.pushPlayitLog(c.toString('utf8')));
      proc.stderr.on('data', (c) => this.pushPlayitLog(c.toString('utf8')));
      proc.on('exit', (code) => {
        this.playitProcess = null;
        this.playitStatus = 'stopped';
        this.pushPlayitLog(`Playit agent exited (code=${code}).`);
        this.emit('status', this.getStatusSnapshot());
      });
      this.emit('status', this.getStatusSnapshot());
    });
    return true;
  }

  stopPlayit(actor = 'system') {
    if (this.playitProcess) {
      logAudit(actor, 'playit_stop', 'Stopped Playit.gg tunnel agent');
      try { this.playitProcess.kill('SIGTERM'); } catch {}
      this.playitProcess = null;
    }
    this.playitStatus = 'stopped';
    this.pushPlayitLog('Playit agent stopped.');
    this.emit('status', this.getStatusSnapshot());
    return true;
  }

  sampleMetrics() {
    const totalMem = os.totalmem();
    const usedMem = totalMem - os.freemem();
    this.metrics.ramTotalBytes = totalMem;
    this.metrics.sysRamUsedBytes = usedMem;

    // System CPU delta
    const cpus = os.cpus();
    let idle = 0;
    let total = 0;
    for (const c of cpus) {
      for (const t of Object.values(c.times)) total += t;
      idle += c.times.idle;
    }
    if (this.prevSysCpu) {
      const dTotal = total - this.prevSysCpu.total;
      const dIdle = idle - this.prevSysCpu.idle;
      this.metrics.sysCpuPercent = dTotal > 0 ? Math.max(0, Math.min(100, Number((((dTotal - dIdle) / dTotal) * 100).toFixed(1)))) : 0;
    }
    this.prevSysCpu = { idle, total };

    // Child process CPU & RSS on Linux via /proc
    if (this.process && this.process.pid && process.platform === 'linux') {
      try {
        const statRaw = fs.readFileSync(`/proc/${this.process.pid}/stat`, 'utf8');
        const afterComm = statRaw.slice(statRaw.lastIndexOf(')') + 2).split(' ');
        const utime = Number(afterComm[11]) || 0;
        const stime = Number(afterComm[12]) || 0;
        const procTicks = utime + stime;

        const procCpuStat = fs.readFileSync('/proc/stat', 'utf8').split('\n')[0].trim().split(/\s+/).slice(1).map(Number);
        const totalTicks = procCpuStat.reduce((a, b) => a + (b || 0), 0);

        if (this.prevProcTicks !== null && this.prevTotalTicks !== null && totalTicks > this.prevTotalTicks) {
          const cpuCores = cpus.length || 1;
          const pct = ((procTicks - this.prevProcTicks) / (totalTicks - this.prevTotalTicks)) * 100 * cpuCores;
          this.metrics.cpuPercent = Math.max(0, Math.min(100 * cpuCores, Number(pct.toFixed(1))));
        }
        this.prevProcTicks = procTicks;
        this.prevTotalTicks = totalTicks;

        const statusRaw = fs.readFileSync(`/proc/${this.process.pid}/status`, 'utf8');
        const rssMatch = statusRaw.match(/^VmRSS:\s+(\d+)\s+kB/m);
        this.metrics.ramUsedBytes = rssMatch ? Number(rssMatch[1]) * 1024 : 0;
      } catch {
        // process likely exiting
      }
    } else if (!this.process) {
      this.metrics.cpuPercent = 0;
      this.metrics.ramUsedBytes = 0;
    }

    this.metrics.history.push({
      ts: Date.now(),
      cpu: this.process ? this.metrics.cpuPercent : 0,
      ramPct: this.metrics.ramTotalBytes > 0 ? Number(((this.metrics.ramUsedBytes / this.metrics.ramTotalBytes) * 100).toFixed(1)) : 0,
      sysCpu: this.metrics.sysCpuPercent
    });
    if (this.metrics.history.length > 60) this.metrics.history.shift();
  }

  tailServerLog() {
    if (!this.process) return;
    // Only use log tail fallback if stdout has been quiet for > 2.5s
    if (Date.now() - this.lastStdoutAt < 2500) return;
    try {
      if (!fs.existsSync(config.mtaLogPath)) return;
      const stat = fs.statSync(config.mtaLogPath);
      if (stat.size < this.logWatcherOffset) this.logWatcherOffset = 0;
      if (stat.size === this.logWatcherOffset) return;
      const fd = fs.openSync(config.mtaLogPath, 'r');
      const len = Math.min(64 * 1024, stat.size - this.logWatcherOffset);
      const buf = Buffer.alloc(len);
      fs.readSync(fd, buf, 0, len, this.logWatcherOffset);
      fs.closeSync(fd);
      this.logWatcherOffset += len;
      const lines = buf.toString('utf8').split(/\r?\n/).filter(Boolean);
      for (const l of lines) {
        this.pushConsole(l, 'stdout', 'logtail');
      }
    } catch {
      // ignore
    }
  }

  async fetchPublicIp() {
    const now = Date.now();
    if (this.publicIpCache.ip && now - this.publicIpCache.fetchedAt < 10 * 60 * 1000) {
      return this.publicIpCache.ip;
    }
    return new Promise((resolve) => {
      const req = https.get('https://api.ipify.org?format=json', { timeout: 3000 }, (res) => {
        let data = '';
        res.on('data', (c) => { data += c; });
        res.on('end', () => {
          try {
            const parsed = JSON.parse(data);
            if (parsed.ip) {
              this.publicIpCache = { ip: parsed.ip, fetchedAt: Date.now() };
              return resolve(parsed.ip);
            }
          } catch {}
          resolve(this.publicIpCache.ip || '');
        });
      });
      req.on('error', () => resolve(this.publicIpCache.ip || ''));
      req.on('timeout', () => { req.destroy(); resolve(this.publicIpCache.ip || ''); });
    });
  }

  startMonitors() {
    this.metricsInterval = setInterval(() => {
      this.sampleMetrics();
      this.tailServerLog();
      this.emit('metrics', this.getStatusSnapshot());
    }, 2500);

    this.queryInterval = setInterval(async () => {
      if (!this.process) {
        this.queryInfo = null;
        return;
      }
      const ports = this.getConfiguredPorts();
      if (!ports.aseEnabled) return;
      const q = await queryMtaServer({ host: '127.0.0.1', gamePort: ports.gamePort, timeoutMs: 1200 });
      this.queryInfo = q;
      if (q && this.status === 'starting') {
        this.setStatus('online');
      }
    }, 4500);

    if (this.metricsInterval.unref) this.metricsInterval.unref();
    if (this.queryInterval.unref) this.queryInterval.unref();
  }

  getStatusSnapshot() {
    const exe = this.getExecutableInfo();
    const ports = this.getConfiguredPorts();
    const settings = getSettings();
    const uptimeSec = this.startedAt && this.process ? Math.floor((Date.now() - this.startedAt) / 1000) : 0;
    // On Railway, raw container egress IP blocks inbound UDP, so only show host once tunnel/override is configured
    const effectiveHost = settings.publicAddressOverride || (config.env.isRailway ? '' : (this.publicIpCache.ip || config.env.publicDomain || ''));
    const effectiveGamePort = parseInt(settings.publicGamePortOverride, 10) || ports.gamePort;
    const effectiveHttpPort = parseInt(settings.publicHttpPortOverride, 10) || ports.httpPort;

    return {
      status: exe.installed ? this.status : (this.installerProcess ? 'installing' : 'not_installed'),
      installed: exe.installed,
      executable: exe.filename,
      pid: this.process ? this.process.pid : null,
      uptimeSec,
      ports,
      publicAddress: {
        host: effectiveHost,
        detectedIp: this.publicIpCache.ip || '',
        gamePort: effectiveGamePort,
        httpPort: effectiveHttpPort,
        connectUrl: effectiveHost ? `mtasa://${effectiveHost}:${effectiveGamePort}` : ''
      },
      query: this.queryInfo,
      metrics: this.metrics,
      playit: {
        installed: fs.existsSync(this.getPlayitBinaryPath()),
        status: this.playitStatus
      },
      environment: {
        platform: config.env.platform,
        arch: config.env.arch,
        isRailway: config.env.isRailway,
        isDocker: config.env.isDocker,
        publicDomain: config.env.publicDomain,
        railwayRegion: config.env.railwayRegion
      },
      nodeVersion: process.version,
      crashCount: this.crashCount
    };
  }

  async shutdownAll() {
    clearInterval(this.metricsInterval);
    clearInterval(this.queryInterval);
    clearTimeout(this.restartTimer);
    this.stopPlayit('shutdown');
    if (this.process) {
      await this.stop('shutdown');
    }
  }
}

const mtaManager = new MtaManager();
module.exports = { mtaManager };
