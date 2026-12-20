const fs = require('fs');
const path = require('path');
require('dotenv').config();

const ROOT_DIR = path.resolve(__dirname, '..');
const DATA_DIR = path.resolve(process.env.DATA_DIR || path.join(ROOT_DIR, 'data'));
const MTA_DIR = path.join(DATA_DIR, 'mta');
const DEATHMATCH_DIR = path.join(MTA_DIR, 'mods', 'deathmatch');
const RESOURCES_DIR = path.join(DEATHMATCH_DIR, 'resources');
const LOGS_DIR = path.join(DEATHMATCH_DIR, 'logs');
const BACKUPS_DIR = path.join(DATA_DIR, 'backups');
const PANEL_DIR = path.join(DATA_DIR, 'panel');
const TOOLS_DIR = path.join(DATA_DIR, 'tools');
const SCRIPTS_DIR = path.join(ROOT_DIR, 'scripts');
const PUBLIC_DIR = path.join(ROOT_DIR, 'public');

const isRailway = Boolean(
  process.env.RAILWAY_ENVIRONMENT ||
  process.env.RAILWAY_PROJECT_ID ||
  process.env.RAILWAY_PUBLIC_DOMAIN ||
  process.env.RAILWAY_STATIC_URL
);

const isDocker = fs.existsSync('/.dockerenv');

const config = {
  port: parseInt(process.env.PORT, 10) || 3000,
  host: process.env.HOST || '0.0.0.0',
  rootDir: ROOT_DIR,
  dataDir: DATA_DIR,
  mtaDir: MTA_DIR,
  deathmatchDir: DEATHMATCH_DIR,
  resourcesDir: RESOURCES_DIR,
  logsDir: LOGS_DIR,
  backupsDir: BACKUPS_DIR,
  panelDir: PANEL_DIR,
  toolsDir: TOOLS_DIR,
  scriptsDir: SCRIPTS_DIR,
  publicDir: PUBLIC_DIR,
  templateDir: process.env.MTA_TEMPLATE_DIR || '/opt/mta-template',
  mtaConfigPath: path.join(DEATHMATCH_DIR, 'mtaserver.conf'),
  mtaAclPath: path.join(DEATHMATCH_DIR, 'acl.xml'),
  mtaLogPath: path.join(DEATHMATCH_DIR, 'logs', 'server.log'),
  defaults: {
    mtaPort: parseInt(process.env.MTA_PORT, 10) || 22003,
    mtaHttpPort: parseInt(process.env.MTA_HTTP_PORT, 10) || 22005,
    maxPlayers: parseInt(process.env.MTA_MAX_PLAYERS, 10) || 32,
    autoStart: String(process.env.MTA_AUTO_START || 'false').toLowerCase() === 'true'
  },
  env: {
    nodeEnv: process.env.NODE_ENV || 'development',
    platform: process.platform,
    arch: process.arch,
    isRailway,
    isDocker,
    publicDomain: process.env.RAILWAY_PUBLIC_DOMAIN || process.env.PUBLIC_DOMAIN || '',
    railwayService: process.env.RAILWAY_SERVICE_NAME || '',
    railwayRegion: process.env.RAILWAY_REGION || '',
    playitSecretFromEnv: process.env.PLAYIT_SECRET_KEY || '',
    adminUsernameFromEnv: process.env.ADMIN_USERNAME || '',
    adminPasswordFromEnv: process.env.ADMIN_PASSWORD || '',
    sessionSecretFromEnv: process.env.SESSION_SECRET || ''
  }
};

function ensureDirs() {
  for (const dir of [DATA_DIR, MTA_DIR, DEATHMATCH_DIR, RESOURCES_DIR, LOGS_DIR, BACKUPS_DIR, PANEL_DIR, TOOLS_DIR]) {
    fs.mkdirSync(dir, { recursive: true });
  }
}

module.exports = { config, ensureDirs };
