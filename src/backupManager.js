const fs = require('fs');
const path = require('path');
const AdmZip = require('adm-zip');
const { config } = require('./config');
const { resolveSafePath, extractZipSafe, sanitizeName, httpError } = require('./utils');

const SKIP_DIRS = new Set(['resource-cache', 'backups']);

function addDirFiltered(zip, srcDir, zipPrefix, includeLogs) {
  if (!fs.existsSync(srcDir)) return;
  const entries = fs.readdirSync(srcDir, { withFileTypes: true });
  for (const ent of entries) {
    if (SKIP_DIRS.has(ent.name)) continue;
    if (!includeLogs && ent.name === 'logs') continue;
    const full = path.join(srcDir, ent.name);
    const entryPath = zipPrefix ? `${zipPrefix}/${ent.name}` : ent.name;
    if (ent.isDirectory()) {
      addDirFiltered(zip, full, entryPath, includeLogs);
    } else if (ent.isFile()) {
      try {
        zip.addFile(entryPath, fs.readFileSync(full));
      } catch {
        // skip unreadable/locked file
      }
    }
  }
}

function createBackup({ scope = 'deathmatch', label = '', includeLogs = false } = {}) {
  fs.mkdirSync(config.backupsDir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const cleanLabel = label ? `-${sanitizeName(label).slice(0, 32)}` : '';
  const validScope = ['deathmatch', 'resources', 'config'].includes(scope) ? scope : 'deathmatch';
  const filename = `mta-${validScope}-${stamp}${cleanLabel}.zip`;
  const outPath = path.join(config.backupsDir, filename);

  const zip = new AdmZip();
  if (validScope === 'resources') {
    addDirFiltered(zip, config.resourcesDir, 'mods/deathmatch/resources', false);
  } else if (validScope === 'config') {
    for (const file of ['mtaserver.conf', 'acl.xml', 'banlist.xml', 'settings.xml', 'vehiclecolors.conf', 'local.conf', 'internal.db', 'registry.db']) {
      const full = path.join(config.deathmatchDir, file);
      if (fs.existsSync(full) && fs.statSync(full).isFile()) {
        zip.addFile(`mods/deathmatch/${file}`, fs.readFileSync(full));
      }
    }
  } else {
    addDirFiltered(zip, config.deathmatchDir, 'mods/deathmatch', Boolean(includeLogs));
  }

  zip.writeZip(outPath);
  const stat = fs.statSync(outPath);
  return {
    name: filename,
    scope: validScope,
    size: stat.size,
    createdAt: stat.mtime.toISOString()
  };
}

function listBackups() {
  fs.mkdirSync(config.backupsDir, { recursive: true });
  return fs.readdirSync(config.backupsDir, { withFileTypes: true })
    .filter((e) => e.isFile() && e.name.toLowerCase().endsWith('.zip'))
    .map((e) => {
      const full = path.join(config.backupsDir, e.name);
      const stat = fs.statSync(full);
      const match = e.name.match(/^mta-(deathmatch|resources|config)-/);
      return {
        name: e.name,
        scope: match ? match[1] : 'custom',
        size: stat.size,
        createdAt: stat.mtime.toISOString()
      };
    })
    .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
}

function getBackupPath(name) {
  const full = resolveSafePath(config.backupsDir, path.basename(String(name || '')));
  if (!fs.existsSync(full)) throw httpError(404, 'Backup not found.');
  return full;
}

function restoreBackup(name) {
  const full = getBackupPath(name);
  return extractZipSafe(full, config.mtaDir, { overwrite: true });
}

function deleteBackup(name) {
  const full = getBackupPath(name);
  fs.unlinkSync(full);
  return true;
}

module.exports = {
  createBackup,
  listBackups,
  getBackupPath,
  restoreBackup,
  deleteBackup
};
