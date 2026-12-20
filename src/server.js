const fs = require('fs');
const http = require('http');
const path = require('path');
const express = require('express');
const multer = require('multer');
const { WebSocketServer } = require('ws');

const { config, ensureDirs } = require('./config');
ensureDirs();

const auth = require('./auth');
auth.ensureEnvAdmin();

const { mtaManager } = require('./mtaManager');
const resourceManager = require('./resourceManager');
const fileManager = require('./fileManager');
const backupManager = require('./backupManager');
const { scheduler } = require('./scheduler');
const { parseMtaConfig, updateMtaConfig, parseAclGroups, addAclObject, removeAclObject } = require('./xmlHelpers');
const { httpError } = require('./utils');

const app = express();
app.set('trust proxy', 1);

// Security headers
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('Referrer-Policy', 'same-origin');
  next();
});

app.use(express.json({ limit: '10mb' }));

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 100 * 1024 * 1024, files: 15 }
});

function asyncHandler(fn) {
  return (req, res, next) => {
    Promise.resolve(fn(req, res, next)).catch(next);
  };
}

// Optional read-only HTTP proxy for MTA client resource downloads over Railway HTTPS
const BLOCKED_HTTP_PREFIXES = ['/resourcebrowser', '/resourcemanager', '/webadmin', '/performancebrowser', '/ajax'];
app.use('/mta-dl', (req, res) => {
  const settings = auth.getSettings();
  if (!settings.externalHttpProxy) {
    return res.status(403).send('External HTTP resource proxy is disabled in panel settings.');
  }
  if (!['GET', 'HEAD'].includes(req.method)) {
    return res.status(405).send('Method not allowed.');
  }
  const rawPath = req.url || '/';
  const lower = rawPath.toLowerCase();
  if (lower === '/' || BLOCKED_HTTP_PREFIXES.some((p) => lower.startsWith(p))) {
    return res.status(403).send('Access denied.');
  }
  const { httpPort, httpServerEnabled } = mtaManager.getConfiguredPorts();
  if (!httpServerEnabled) {
    return res.status(503).send('MTA built-in HTTP server is disabled.');
  }

  const proxyReq = http.request(
    {
      hostname: '127.0.0.1',
      port: httpPort,
      path: rawPath,
      method: req.method,
      timeout: 15000,
      headers: {
        host: `127.0.0.1:${httpPort}`,
        'accept-encoding': req.headers['accept-encoding'] || 'identity'
      }
    },
    (proxyRes) => {
      res.writeHead(proxyRes.statusCode || 502, proxyRes.headers);
      proxyRes.pipe(res);
    }
  );
  proxyReq.on('error', () => {
    if (!res.headersSent) res.status(502).send('MTA HTTP server is not reachable (is the server running?).');
  });
  proxyReq.on('timeout', () => {
    proxyReq.destroy();
    if (!res.headersSent) res.status(504).send('MTA HTTP proxy timed out.');
  });
  proxyReq.end();
});

// ---------- Public endpoints ----------
app.get('/api/health', (req, res) => {
  res.json({
    ok: true,
    status: mtaManager.status,
    installed: mtaManager.getExecutableInfo().installed,
    uptime: Math.floor(process.uptime())
  });
});

app.get('/api/auth/status', (req, res) => {
  const user = auth.getUserFromRequest(req);
  res.json({
    setupRequired: !auth.hasUsers(),
    authenticated: Boolean(user),
    user: user ? { id: user.id, username: user.username, role: user.role } : null
  });
});

app.post('/api/auth/setup', (req, res) => {
  const { username, password } = req.body || {};
  const user = auth.createAdminUser(username, password);
  const token = auth.signToken(user);
  auth.setSessionCookie(res, req, token);
  res.json({ ok: true, user: { id: user.id, username: user.username, role: user.role } });
});

app.post('/api/auth/login', (req, res) => {
  const { username, password } = req.body || {};
  const user = auth.verifyLogin(username, password, auth.getClientIp(req));
  const token = auth.signToken(user);
  auth.setSessionCookie(res, req, token);
  res.json({ ok: true, user: { id: user.id, username: user.username, role: user.role } });
});

app.post('/api/auth/logout', (req, res) => {
  auth.clearSessionCookie(res);
  res.json({ ok: true });
});

// ---------- Protected API ----------
app.use('/api', auth.requireAuth);

app.post('/api/auth/change-password', (req, res) => {
  const { currentPassword, newPassword } = req.body || {};
  const updated = auth.changePassword(req.user.id, currentPassword, newPassword);
  const token = auth.signToken(updated);
  auth.setSessionCookie(res, req, token);
  res.json({ ok: true });
});

// Server status & lifecycle
app.get('/api/status', asyncHandler(async (req, res) => {
  res.json(mtaManager.getStatusSnapshot());
}));

app.post('/api/server/start', asyncHandler(async (req, res) => {
  const status = await mtaManager.start(req.user.username);
  res.json({ ok: true, status });
}));

app.post('/api/server/stop', asyncHandler(async (req, res) => {
  const status = await mtaManager.stop(req.user.username);
  res.json({ ok: true, status });
}));

app.post('/api/server/restart', asyncHandler(async (req, res) => {
  const status = await mtaManager.restart(req.user.username);
  res.json({ ok: true, status });
}));

app.post('/api/server/kill', (req, res) => {
  const status = mtaManager.forceKill(req.user.username);
  res.json({ ok: true, status });
});

app.post('/api/server/command', (req, res) => {
  const { command } = req.body || {};
  mtaManager.sendCommand(command, req.user.username);
  res.json({ ok: true });
});

app.post('/api/server/install', (req, res) => {
  const { mode } = req.body || {};
  mtaManager.runInstaller(mode || 'all', req.user.username);
  res.json({ ok: true });
});

app.get('/api/console/history', (req, res) => {
  res.json({ lines: mtaManager.consoleBuffer });
});

app.post('/api/console/clear', (req, res) => {
  mtaManager.consoleBuffer = [];
  res.json({ ok: true });
});

app.get('/api/console/log-download', (req, res) => {
  if (!fs.existsSync(config.mtaLogPath)) {
    throw httpError(404, 'server.log has not been created yet.');
  }
  res.download(config.mtaLogPath, 'server.log');
});

// Resources
app.get('/api/resources', (req, res) => {
  res.json(resourceManager.scanResources());
});

app.post('/api/resources/action', (req, res) => {
  const { name, action } = req.body || {};
  const validGlobal = ['refresh', 'refreshall', 'list'];
  if (validGlobal.includes(action)) {
    mtaManager.sendCommand(action, req.user.username);
    return res.json({ ok: true });
  }
  const allowed = ['start', 'stop', 'restart', 'upgrade', 'info'];
  if (!allowed.includes(action)) throw httpError(400, 'Invalid resource action.');
  const cleanName = String(name || '').trim();
  if (!cleanName || /[\r\n;&|]/.test(cleanName)) throw httpError(400, 'Invalid resource name.');
  mtaManager.sendCommand(`${action} ${cleanName}`, req.user.username);
  auth.logAudit(req.user.username, `resource_${action}`, cleanName);
  res.json({ ok: true });
});

app.post('/api/resources/autostart', (req, res) => {
  const { name, enabled, isProtected } = req.body || {};
  const result = resourceManager.toggleAutoStart(name, enabled, isProtected);
  auth.logAudit(req.user.username, 'resource_autostart', `${result.name} -> ${result.autoStart ? 'ON' : 'OFF'}`);
  res.json({ ok: true, result });
});

app.post('/api/resources/create', (req, res) => {
  const created = resourceManager.createResource(req.body || {});
  auth.logAudit(req.user.username, 'resource_create', created.relPath);
  if (req.body && req.body.refresh && mtaManager.process) {
    try { mtaManager.sendCommand('refresh', req.user.username); } catch {}
  }
  res.json({ ok: true, resource: created });
});

app.post('/api/resources/upload', upload.array('files', 10), (req, res) => {
  const files = req.files || [];
  if (!files.length) throw httpError(400, 'No ZIP files received.');
  const category = String(req.body.category || '');
  const extract = String(req.body.extract ?? 'true') !== 'false';
  const results = [];
  for (const file of files) {
    results.push(resourceManager.uploadResourceZip(file.buffer, file.originalname, { category, extract }));
  }
  auth.logAudit(req.user.username, 'resource_upload', results.map((r) => r.name).join(', '));
  if (String(req.body.refresh ?? 'true') === 'true' && mtaManager.process) {
    try { mtaManager.sendCommand('refresh', req.user.username); } catch {}
  }
  res.json({ ok: true, uploaded: results });
});

app.get('/api/resources/download', (req, res) => {
  const { filename, buffer } = resourceManager.buildResourceZipBuffer(String(req.query.path || ''));
  res.setHeader('Content-Type', 'application/zip');
  res.setHeader('Content-Disposition', `attachment; filename="${filename.replace(/"/g, '')}"`);
  res.send(buffer);
});

app.delete('/api/resources', (req, res) => {
  const rel = String(req.query.path || '');
  resourceManager.deleteResource(rel);
  auth.logAudit(req.user.username, 'resource_delete', rel);
  res.json({ ok: true });
});

// File manager
app.get('/api/files/list', (req, res) => {
  res.json(fileManager.listDir(String(req.query.path || '')));
});

app.get('/api/files/read', (req, res) => {
  res.json(fileManager.readTextFile(String(req.query.path || '')));
});

app.put('/api/files/write', (req, res) => {
  const { path: relPath, content } = req.body || {};
  const out = fileManager.writeTextFile(relPath, content);
  auth.logAudit(req.user.username, 'file_edit', out.relPath);
  res.json({ ok: true, ...out });
});

app.post('/api/files/folder', (req, res) => {
  const out = fileManager.createFolder(req.body && req.body.path);
  auth.logAudit(req.user.username, 'folder_create', out.relPath);
  res.json({ ok: true, ...out });
});

app.post('/api/files/rename', (req, res) => {
  const { oldPath, newPath } = req.body || {};
  const out = fileManager.renameItem(oldPath, newPath);
  auth.logAudit(req.user.username, 'file_rename', `${oldPath} -> ${newPath}`);
  res.json({ ok: true, ...out });
});

app.delete('/api/files', (req, res) => {
  const rel = String(req.query.path || '');
  fileManager.deleteItem(rel);
  auth.logAudit(req.user.username, 'file_delete', rel);
  res.json({ ok: true });
});

app.post('/api/files/upload', upload.array('files', 15), (req, res) => {
  const files = req.files || [];
  if (!files.length) throw httpError(400, 'No files uploaded.');
  const dir = String(req.body.dir || '');
  const saved = files.map((f) => fileManager.saveUploadedFile(dir, f.originalname, f.buffer));
  auth.logAudit(req.user.username, 'file_upload', saved.map((s) => s.relPath).join(', '));
  res.json({ ok: true, uploaded: saved });
});

app.get('/api/files/download', (req, res) => {
  const full = fileManager.getDownloadPath(String(req.query.path || ''));
  res.download(full, path.basename(full));
});

app.post('/api/files/compress', (req, res) => {
  const out = fileManager.compressItem(req.body && req.body.path);
  res.json({ ok: true, ...out });
});

app.post('/api/files/extract', (req, res) => {
  const { path: relPath, dest } = req.body || {};
  const out = fileManager.extractZipItem(relPath, dest || '');
  auth.logAudit(req.user.username, 'zip_extract', relPath);
  res.json({ ok: true, ...out });
});

// Server config & ACL
app.get('/api/config/mta', (req, res) => {
  mtaManager.ensureDefaultConfig();
  const raw = fs.readFileSync(config.mtaConfigPath, 'utf8');
  res.json({ raw, parsed: parseMtaConfig(raw) });
});

app.put('/api/config/mta', (req, res) => {
  mtaManager.ensureDefaultConfig();
  const { mode, settings, raw } = req.body || {};
  let nextXml;
  if (mode === 'raw') {
    if (typeof raw !== 'string' || !raw.includes('<config')) {
      throw httpError(400, 'Invalid mtaserver.conf XML (missing <config> root tag).');
    }
    nextXml = raw;
  } else {
    const current = fs.readFileSync(config.mtaConfigPath, 'utf8');
    nextXml = updateMtaConfig(current, settings || {});
  }
  fs.writeFileSync(config.mtaConfigPath, nextXml, 'utf8');
  auth.logAudit(req.user.username, 'config_update', `Updated mtaserver.conf (${mode || 'visual'})`);
  res.json({ ok: true, raw: nextXml, parsed: parseMtaConfig(nextXml), restartRecommended: Boolean(mtaManager.process) });
});

app.get('/api/config/acl', (req, res) => {
  const raw = fs.existsSync(config.mtaAclPath) ? fs.readFileSync(config.mtaAclPath, 'utf8') : '<acl></acl>';
  res.json({ raw, groups: parseAclGroups(raw) });
});

app.put('/api/config/acl', (req, res) => {
  const { raw } = req.body || {};
  if (typeof raw !== 'string' || !raw.includes('<acl')) {
    throw httpError(400, 'Invalid acl.xml (missing <acl> root tag).');
  }
  fs.writeFileSync(config.mtaAclPath, raw, 'utf8');
  auth.logAudit(req.user.username, 'acl_update', 'Edited acl.xml');
  res.json({ ok: true, groups: parseAclGroups(raw) });
});

app.post('/api/config/acl/object', (req, res) => {
  const { group, object, action, accountPassword } = req.body || {};
  if (!group || !object) throw httpError(400, 'Group and object are required.');
  if (!fs.existsSync(config.mtaAclPath)) throw httpError(404, 'acl.xml not found yet.');
  const raw = fs.readFileSync(config.mtaAclPath, 'utf8');
  const next = action === 'remove' ? removeAclObject(raw, group, object) : addAclObject(raw, group, object);
  fs.writeFileSync(config.mtaAclPath, next, 'utf8');
  auth.logAudit(req.user.username, `acl_${action || 'add'}`, `${group}: ${object}`);

  // Optionally register in-game account if server is online and user asked
  if (action !== 'remove' && accountPassword && String(object).startsWith('user.') && mtaManager.process) {
    const accName = String(object).slice(5);
    if (/^[a-zA-Z0-9._-]+$/.test(accName)) {
      try { mtaManager.sendCommand(`addaccount ${accName} ${accountPassword}`, req.user.username); } catch {}
    }
  }
  res.json({ ok: true, raw: next, groups: parseAclGroups(next) });
});

// Backups
app.get('/api/backups', (req, res) => {
  res.json({ backups: backupManager.listBackups() });
});

app.post('/api/backups', (req, res) => {
  const { scope, label, includeLogs } = req.body || {};
  const backup = backupManager.createBackup({ scope, label, includeLogs });
  auth.logAudit(req.user.username, 'backup_create', backup.name);
  res.json({ ok: true, backup });
});

app.get('/api/backups/download/:name', (req, res) => {
  const full = backupManager.getBackupPath(req.params.name);
  res.download(full, path.basename(full));
});

app.post('/api/backups/restore/:name', (req, res) => {
  const result = backupManager.restoreBackup(req.params.name);
  auth.logAudit(req.user.username, 'backup_restore', req.params.name);
  res.json({ ok: true, ...result });
});

app.delete('/api/backups/:name', (req, res) => {
  backupManager.deleteBackup(req.params.name);
  auth.logAudit(req.user.username, 'backup_delete', req.params.name);
  res.json({ ok: true });
});

// Network & Tunnel
app.get('/api/network', asyncHandler(async (req, res) => {
  const ip = await mtaManager.fetchPublicIp();
  const status = mtaManager.getStatusSnapshot();
  const settings = auth.getSettings();
  const proto = String(req.headers['x-forwarded-proto'] || req.protocol || 'http').split(',')[0].trim();
  const hostHeader = req.get('host') || '';
  const proxyBaseUrl = hostHeader ? `${proto}://${hostHeader}/mta-dl` : '';
  res.json({
    detectedIp: ip,
    status,
    proxyBaseUrl,
    settings: auth.sanitizeSettingsForClient(settings),
    playit: mtaManager.getPlayitStatus()
  });
}));

app.post('/api/network/refresh-ip', asyncHandler(async (req, res) => {
  mtaManager.publicIpCache.fetchedAt = 0;
  const ip = await mtaManager.fetchPublicIp();
  res.json({ ok: true, detectedIp: ip });
}));

app.post('/api/network/playit/install', (req, res) => {
  mtaManager.installPlayit(req.user.username);
  res.json({ ok: true });
});

app.post('/api/network/playit/start', (req, res) => {
  const secretKey = req.body && req.body.secretKey ? String(req.body.secretKey).trim() : '';
  if (secretKey) {
    auth.updateSettings({ playitSecretKey: secretKey });
  }
  mtaManager.startPlayit(secretKey, req.user.username);
  res.json({ ok: true });
});

app.post('/api/network/playit/stop', (req, res) => {
  mtaManager.stopPlayit(req.user.username);
  res.json({ ok: true });
});

app.post('/api/network/apply-http-proxy', (req, res) => {
  const proto = String(req.headers['x-forwarded-proto'] || req.protocol || 'http').split(',')[0].trim();
  const hostHeader = req.get('host') || '';
  const url = (req.body && req.body.url) || `${proto}://${hostHeader}/mta-dl`;
  const current = fs.existsSync(config.mtaConfigPath) ? fs.readFileSync(config.mtaConfigPath, 'utf8') : '';
  const next = updateMtaConfig(current, { httpdownloadurl: url });
  fs.writeFileSync(config.mtaConfigPath, next, 'utf8');
  auth.logAudit(req.user.username, 'http_proxy_apply', url);
  res.json({ ok: true, httpdownloadurl: url });
});

// Settings, scheduler & audit logs
app.get('/api/settings', (req, res) => {
  res.json({
    settings: auth.sanitizeSettingsForClient(auth.getSettings()),
    auditLogs: auth.getAuditLogs(100),
    paths: {
      dataDir: config.dataDir,
      mtaDir: config.mtaDir,
      backupsDir: config.backupsDir
    }
  });
});

app.put('/api/settings', (req, res) => {
  const updated = auth.updateSettings(req.body || {});
  auth.logAudit(req.user.username, 'settings_update', 'Updated panel settings');
  res.json({ ok: true, settings: auth.sanitizeSettingsForClient(updated) });
});

app.post('/api/scheduler/run', (req, res) => {
  const { id } = req.body || {};
  const task = (auth.getSettings().schedules || []).find((t) => t.id === id);
  if (!task) throw httpError(404, 'Schedule not found.');
  scheduler.runTask(task);
  res.json({ ok: true });
});

// Static SPA files
app.use(express.static(config.publicDir));

// Unknown API route handler
app.use('/api', (req, res) => {
  res.status(404).json({ error: 'API endpoint not found.' });
});

// SPA fallback
app.get('*', (req, res) => {
  res.sendFile(path.join(config.publicDir, 'index.html'));
});

// Error handler
app.use((err, req, res, next) => {
  if (err && err.code === 'LIMIT_FILE_SIZE') {
    return res.status(413).json({ error: 'Uploaded file exceeds the 100 MB limit.' });
  }
  const status = err.status || 500;
  res.status(status).json({ error: err.message || 'Internal server error.' });
});

// ---------- HTTP + WebSocket Server ----------
const server = http.createServer(app);
const wss = new WebSocketServer({ noServer: true });

server.on('upgrade', (req, socket, head) => {
  const pathname = (req.url || '').split('?')[0];
  if (pathname !== '/ws') {
    socket.destroy();
    return;
  }
  const user = auth.getUserFromRequest(req);
  if (!user) {
    socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
    socket.destroy();
    return;
  }
  wss.handleUpgrade(req, socket, head, (ws) => {
    ws.user = user;
    wss.emit('connection', ws, req);
  });
});

function broadcast(payload) {
  const data = JSON.stringify(payload);
  for (const client of wss.clients) {
    if (client.readyState === 1) {
      client.send(data);
    }
  }
}

wss.on('connection', (ws) => {
  ws.send(JSON.stringify({
    type: 'init',
    status: mtaManager.getStatusSnapshot(),
    consoleHistory: mtaManager.consoleBuffer.slice(-600),
    playit: mtaManager.getPlayitStatus()
  }));

  ws.on('message', (raw) => {
    try {
      const msg = JSON.parse(raw.toString('utf8'));
      if (msg.type === 'command' && msg.command) {
        mtaManager.sendCommand(msg.command, ws.user ? ws.user.username : 'ws');
      }
    } catch (err) {
      ws.send(JSON.stringify({ type: 'error', message: err.message }));
    }
  });
});

mtaManager.on('console', (entry) => broadcast({ type: 'console', entry }));

// Throttle status/metrics updates cleanly
mtaManager.on('status', (status) => broadcast({ type: 'status', status }));
mtaManager.on('metrics', (status) => broadcast({ type: 'metrics', status }));
mtaManager.on('resourcesChanged', () => broadcast({ type: 'resourcesChanged' }));
mtaManager.on('playitLog', (entry) => broadcast({ type: 'playitLog', entry }));

// Start services
scheduler.start();
mtaManager.fetchPublicIp().catch(() => {});

server.listen(config.port, config.host, () => {
  console.log(`[MTA Cloud Panel] Running on http://${config.host}:${config.port}`);
  console.log(`[MTA Cloud Panel] Data directory: ${config.dataDir}`);
  console.log(`[MTA Cloud Panel] Environment: ${config.env.isRailway ? 'Railway' : config.env.isDocker ? 'Docker' : config.env.platform}`);

  const settings = auth.getSettings();
  if (settings.autoStartServer && mtaManager.getExecutableInfo().installed) {
    setTimeout(() => {
      mtaManager.start('auto-boot').catch((err) => {
        mtaManager.pushConsole(`[Panel] Auto-start failed: ${err.message}`, 'error');
      });
    }, 1500);
  }
  if (settings.playitAutoStart && mtaManager.getPlayitStatus().installed && (settings.playitSecretKey || config.env.playitSecretFromEnv)) {
    setTimeout(() => {
      try { mtaManager.startPlayit('', 'auto-boot'); } catch {}
    }, 2500);
  }
});

// Graceful shutdown
let shuttingDown = false;
async function handleShutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`[MTA Cloud Panel] Received ${signal}, shutting down cleanly...`);
  scheduler.stop();
  await mtaManager.shutdownAll();
  for (const ws of wss.clients) ws.close();
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 5000).unref();
}
process.on('SIGTERM', () => handleShutdown('SIGTERM'));
process.on('SIGINT', () => handleShutdown('SIGINT'));
