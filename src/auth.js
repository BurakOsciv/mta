const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const { config } = require('./config');
const { atomicWriteJson, readJsonSafe, httpError } = require('./utils');

const USERS_FILE = path.join(config.panelDir, 'users.json');
const SECRET_FILE = path.join(config.panelDir, 'secret.key');
const SETTINGS_FILE = path.join(config.panelDir, 'settings.json');
const AUDIT_FILE = path.join(config.panelDir, 'audit.json');
const COOKIE_NAME = 'mta_panel_session';
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days

const loginAttempts = new Map();
const MAX_ATTEMPTS = 12;
const WINDOW_MS = 15 * 60 * 1000;

let cachedSecret = null;

function getSecret() {
  if (cachedSecret) return cachedSecret;
  if (config.env.sessionSecretFromEnv && config.env.sessionSecretFromEnv.length >= 16) {
    cachedSecret = config.env.sessionSecretFromEnv;
    return cachedSecret;
  }
  if (fs.existsSync(SECRET_FILE)) {
    const existing = fs.readFileSync(SECRET_FILE, 'utf8').trim();
    if (existing.length >= 32) {
      cachedSecret = existing;
      return cachedSecret;
    }
  }
  const generated = crypto.randomBytes(32).toString('hex');
  fs.mkdirSync(path.dirname(SECRET_FILE), { recursive: true });
  fs.writeFileSync(SECRET_FILE, generated, { mode: 0o600, encoding: 'utf8' });
  cachedSecret = generated;
  return cachedSecret;
}

function loadUsersData() {
  return readJsonSafe(USERS_FILE, { users: [] });
}

function saveUsersData(data) {
  atomicWriteJson(USERS_FILE, data);
}

function ensureEnvAdmin() {
  const data = loadUsersData();
  if (data.users.length === 0 && config.env.adminUsernameFromEnv && config.env.adminPasswordFromEnv) {
    const username = config.env.adminUsernameFromEnv.trim();
    const password = config.env.adminPasswordFromEnv;
    if (username.length >= 3 && password.length >= 6) {
      data.users.push({
        id: crypto.randomUUID(),
        username,
        passwordHash: bcrypt.hashSync(password, 10),
        role: 'admin',
        tokenVersion: 1,
        createdAt: new Date().toISOString()
      });
      saveUsersData(data);
    }
  }
}

function hasUsers() {
  return loadUsersData().users.length > 0;
}

function createAdminUser(username, password) {
  const cleanUser = String(username || '').trim();
  const cleanPass = String(password || '');
  if (!/^[a-zA-Z0-9._-]{3,32}$/.test(cleanUser)) {
    throw httpError(400, 'Username must be 3-32 characters (letters, numbers, ., _, -).');
  }
  if (cleanPass.length < 6) {
    throw httpError(400, 'Password must be at least 6 characters.');
  }
  const data = loadUsersData();
  if (data.users.length > 0) {
    throw httpError(403, 'Setup is already completed. Please sign in.');
  }
  const user = {
    id: crypto.randomUUID(),
    username: cleanUser,
    passwordHash: bcrypt.hashSync(cleanPass, 10),
    role: 'admin',
    tokenVersion: 1,
    createdAt: new Date().toISOString()
  };
  data.users.push(user);
  saveUsersData(data);
  logAudit(cleanUser, 'setup', 'Initialized admin account');
  return { id: user.id, username: user.username, role: user.role, tokenVersion: user.tokenVersion };
}

function checkRateLimit(ip) {
  const now = Date.now();
  const rec = loginAttempts.get(ip);
  if (!rec || now > rec.resetAt) {
    return { ok: true };
  }
  if (rec.count >= MAX_ATTEMPTS) {
    const waitMin = Math.ceil((rec.resetAt - now) / 60000);
    return { ok: false, waitMin };
  }
  return { ok: true };
}

function recordFailedLogin(ip) {
  const now = Date.now();
  const rec = loginAttempts.get(ip);
  if (!rec || now > rec.resetAt) {
    loginAttempts.set(ip, { count: 1, resetAt: now + WINDOW_MS });
  } else {
    rec.count++;
  }
}

function clearLoginAttempts(ip) {
  loginAttempts.delete(ip);
}

function verifyLogin(username, password, ip) {
  const rl = checkRateLimit(ip);
  if (!rl.ok) {
    throw httpError(429, `Too many failed attempts. Try again in ${rl.waitMin} minute(s).`);
  }
  const data = loadUsersData();
  const user = data.users.find((u) => u.username.toLowerCase() === String(username || '').trim().toLowerCase());
  if (!user || !bcrypt.compareSync(String(password || ''), user.passwordHash)) {
    recordFailedLogin(ip);
    throw httpError(401, 'Invalid username or password.');
  }
  clearLoginAttempts(ip);
  logAudit(user.username, 'login', `Signed in from ${ip}`);
  return { id: user.id, username: user.username, role: user.role, tokenVersion: user.tokenVersion || 1 };
}

function changePassword(userId, currentPassword, newPassword) {
  if (String(newPassword || '').length < 6) {
    throw httpError(400, 'New password must be at least 6 characters.');
  }
  const data = loadUsersData();
  const user = data.users.find((u) => u.id === userId);
  if (!user) throw httpError(404, 'User not found.');
  if (!bcrypt.compareSync(String(currentPassword || ''), user.passwordHash)) {
    throw httpError(401, 'Current password is incorrect.');
  }
  user.passwordHash = bcrypt.hashSync(String(newPassword), 10);
  user.tokenVersion = (user.tokenVersion || 1) + 1;
  saveUsersData(data);
  logAudit(user.username, 'password_change', 'Changed panel admin password');
  return { id: user.id, username: user.username, role: user.role, tokenVersion: user.tokenVersion };
}

function signToken(user) {
  const now = Date.now();
  const payload = {
    uid: user.id,
    u: user.username,
    r: user.role,
    v: user.tokenVersion || 1,
    iat: now,
    exp: now + SESSION_TTL_MS
  };
  const b64 = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = crypto.createHmac('sha256', getSecret()).update(b64).digest('base64url');
  return `${b64}.${sig}`;
}

function verifyToken(token) {
  if (!token || typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [b64, sig] = parts;
  const expected = crypto.createHmac('sha256', getSecret()).update(b64).digest('base64url');
  const sigBuf = Buffer.from(sig);
  const expBuf = Buffer.from(expected);
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    return null;
  }
  try {
    const payload = JSON.parse(Buffer.from(b64, 'base64url').toString('utf8'));
    if (!payload.exp || Date.now() > payload.exp) return null;
    const user = loadUsersData().users.find((u) => u.id === payload.uid);
    if (!user) return null;
    if ((user.tokenVersion || 1) !== payload.v) return null;
    return { id: user.id, username: user.username, role: user.role, tokenVersion: user.tokenVersion || 1 };
  } catch {
    return null;
  }
}

function parseCookies(cookieHeader) {
  const out = {};
  if (!cookieHeader) return out;
  for (const part of String(cookieHeader).split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    out[key] = decodeURIComponent(val);
  }
  return out;
}

function getUserFromRequest(req) {
  const cookies = parseCookies(req.headers.cookie);
  let token = cookies[COOKIE_NAME];
  if (!token && req.headers.authorization && req.headers.authorization.startsWith('Bearer ')) {
    token = req.headers.authorization.slice(7).trim();
  }
  return verifyToken(token);
}

function isSecureRequest(req) {
  if (req.secure) return true;
  const proto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase();
  return proto === 'https';
}

function setSessionCookie(res, req, token) {
  const parts = [
    `${COOKIE_NAME}=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${Math.floor(SESSION_TTL_MS / 1000)}`
  ];
  if (isSecureRequest(req)) parts.push('Secure');
  res.setHeader('Set-Cookie', parts.join('; '));
}

function clearSessionCookie(res) {
  res.setHeader('Set-Cookie', `${COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`);
}

function requireAuth(req, res, next) {
  const user = getUserFromRequest(req);
  if (!user) {
    return res.status(401).json({ error: 'Authentication required.' });
  }
  req.user = user;
  return next();
}

const DEFAULT_SETTINGS = {
  autoStartServer: config.defaults.autoStart,
  autoRestartOnCrash: true,
  externalHttpProxy: true,
  publicAddressOverride: '',
  publicGamePortOverride: '',
  publicHttpPortOverride: '',
  playitSecretKey: config.env.playitSecretFromEnv || '',
  playitAutoStart: Boolean(config.env.playitSecretFromEnv),
  maxConsoleLines: 1500,
  schedules: []
};

function getSettings() {
  const saved = readJsonSafe(SETTINGS_FILE, {});
  return { ...DEFAULT_SETTINGS, ...saved };
}

function updateSettings(partial) {
  const current = getSettings();
  const next = { ...current };
  const allowed = [
    'autoStartServer',
    'autoRestartOnCrash',
    'externalHttpProxy',
    'publicAddressOverride',
    'publicGamePortOverride',
    'publicHttpPortOverride',
    'playitAutoStart',
    'maxConsoleLines',
    'schedules'
  ];
  for (const key of allowed) {
    if (partial[key] !== undefined) next[key] = partial[key];
  }
  if (typeof partial.playitSecretKey === 'string' && partial.playitSecretKey !== '__UNCHANGED__') {
    next.playitSecretKey = partial.playitSecretKey.trim();
  }
  next.maxConsoleLines = Math.max(200, Math.min(5000, parseInt(next.maxConsoleLines, 10) || 1500));
  atomicWriteJson(SETTINGS_FILE, next);
  return next;
}

function sanitizeSettingsForClient(settings) {
  const { playitSecretKey, ...rest } = settings;
  return {
    ...rest,
    hasPlayitSecret: Boolean(playitSecretKey || config.env.playitSecretFromEnv),
    playitSecretMasked: playitSecretKey ? `${playitSecretKey.slice(0, 4)}••••••••${playitSecretKey.slice(-4)}` : ''
  };
}

function logAudit(username, action, details = '') {
  const entries = readJsonSafe(AUDIT_FILE, []);
  entries.unshift({
    id: crypto.randomUUID(),
    at: new Date().toISOString(),
    user: username || 'system',
    action,
    details: String(details || '').slice(0, 400)
  });
  if (entries.length > 300) entries.length = 300;
  atomicWriteJson(AUDIT_FILE, entries);
}

function getAuditLogs(limit = 100) {
  const entries = readJsonSafe(AUDIT_FILE, []);
  return entries.slice(0, Math.min(300, Math.max(1, parseInt(limit, 10) || 100)));
}

function getClientIp(req) {
  const fwd = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
  return fwd || req.socket.remoteAddress || 'unknown';
}

module.exports = {
  ensureEnvAdmin,
  hasUsers,
  createAdminUser,
  verifyLogin,
  changePassword,
  signToken,
  verifyToken,
  getUserFromRequest,
  setSessionCookie,
  clearSessionCookie,
  requireAuth,
  getSettings,
  updateSettings,
  sanitizeSettingsForClient,
  logAudit,
  getAuditLogs,
  getClientIp
};
