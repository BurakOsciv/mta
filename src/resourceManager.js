const fs = require('fs');
const path = require('path');
const AdmZip = require('adm-zip');
const { config } = require('./config');
const { resolveSafePath, extractZipSafe, getDirStats, sanitizeName, httpError } = require('./utils');
const { parseMetaXml, parseMtaConfig, setAutoStartResource } = require('./xmlHelpers');
const { mtaManager } = require('./mtaManager');

const metaZipCache = new Map(); // fullPath -> { mtimeMs, info }

function readMetaFromZip(zipPath) {
  try {
    const stat = fs.statSync(zipPath);
    const cached = metaZipCache.get(zipPath);
    if (cached && cached.mtimeMs === stat.mtimeMs) return cached.info;
    const zip = new AdmZip(zipPath);
    const entry = zip.getEntries().find((e) => e.entryName.toLowerCase() === 'meta.xml' || e.entryName.toLowerCase().endsWith('/meta.xml') && e.entryName.split('/').length === 2);
    const info = entry ? parseMetaXml(entry.getData().toString('utf8')) : parseMetaXml('');
    metaZipCache.set(zipPath, { mtimeMs: stat.mtimeMs, info });
    return info;
  } catch {
    return parseMetaXml('');
  }
}

function getAutoStartMap() {
  try {
    if (!fs.existsSync(config.mtaConfigPath)) return new Map();
    const cfg = parseMtaConfig(fs.readFileSync(config.mtaConfigPath, 'utf8'));
    const map = new Map();
    for (const r of cfg.resources) {
      map.set(r.src, { startup: r.startup, protected: r.protected });
    }
    return map;
  } catch {
    return new Map();
  }
}

function scanResources() {
  fs.mkdirSync(config.resourcesDir, { recursive: true });
  const autoMap = getAutoStartMap();
  const results = [];
  const categories = new Set();

  const walk = (dir, catParts = []) => {
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const ent of entries) {
      if (ent.name.startsWith('.')) continue;
      const full = path.join(dir, ent.name);
      const rel = path.relative(config.resourcesDir, full).replace(/\\/g, '/');

      if (ent.isDirectory()) {
        const metaPath = path.join(full, 'meta.xml');
        if (fs.existsSync(metaPath)) {
          let meta;
          try {
            meta = parseMetaXml(fs.readFileSync(metaPath, 'utf8'));
          } catch {
            meta = parseMetaXml('');
          }
          const stats = getDirStats(full, 1500);
          const live = mtaManager.resourceStates.get(ent.name);
          const auto = autoMap.get(ent.name) || { startup: false, protected: false };
          const category = catParts.join('/') || 'root';
          categories.add(category);
          results.push({
            name: ent.name,
            relPath: rel,
            mtaRelPath: path.relative(config.mtaDir, full).replace(/\\/g, '/'),
            format: 'folder',
            category,
            size: stats.size,
            fileCount: stats.files,
            state: mtaManager.process ? (live ? live.state : 'stopped') : 'offline',
            autoStart: auto.startup,
            protected: auto.protected,
            meta
          });
        } else if (ent.name.startsWith('[') && ent.name.endsWith(']')) {
          walk(full, [...catParts, ent.name]);
        } else {
          // Recurse into non-bracket organizing folders just in case
          walk(full, [...catParts, ent.name]);
        }
      } else if (ent.isFile() && ent.name.toLowerCase().endsWith('.zip')) {
        const resName = ent.name.slice(0, -4);
        let statSize = 0;
        try { statSize = fs.statSync(full).size; } catch {}
        const meta = readMetaFromZip(full);
        const live = mtaManager.resourceStates.get(resName);
        const auto = autoMap.get(resName) || { startup: false, protected: false };
        const category = catParts.join('/') || 'root';
        categories.add(category);
        results.push({
          name: resName,
          relPath: rel,
          mtaRelPath: path.relative(config.mtaDir, full).replace(/\\/g, '/'),
          format: 'zip',
          category,
          size: statSize,
          fileCount: 1,
          state: mtaManager.process ? (live ? live.state : 'stopped') : 'offline',
          autoStart: auto.startup,
          protected: auto.protected,
          meta
        });
      }
    }
  };

  walk(config.resourcesDir, []);
  results.sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase()));

  return {
    resources: results,
    categories: Array.from(categories).sort(),
    counts: {
      total: results.length,
      running: results.filter((r) => r.state === 'running').length,
      autoStart: results.filter((r) => r.autoStart).length
    }
  };
}

function toggleAutoStart(resourceName, enabled, isProtected = false) {
  const clean = String(resourceName || '').trim();
  if (!clean) throw httpError(400, 'Resource name is required.');
  const raw = fs.existsSync(config.mtaConfigPath) ? fs.readFileSync(config.mtaConfigPath, 'utf8') : '';
  const next = setAutoStartResource(raw, clean, Boolean(enabled), Boolean(isProtected));
  fs.writeFileSync(config.mtaConfigPath, next, 'utf8');
  return { name: clean, autoStart: Boolean(enabled), protected: Boolean(isProtected) };
}

function createResource({ name, category = '', type = 'script', author = 'Admin', version = '1.0.0', description = '', includeClient = true, includeShared = false }) {
  const safeName = sanitizeName(name, false);
  const safeType = ['script', 'gamemode', 'map', 'misc'].includes(type) ? type : 'script';
  let targetParent = config.resourcesDir;
  if (category && category !== 'root') {
    const cleanedCat = category.split('/').filter(Boolean).map((c) => sanitizeName(c, true)).join('/');
    targetParent = resolveSafePath(config.resourcesDir, cleanedCat);
  }
  const resDir = resolveSafePath(config.resourcesDir, path.relative(config.resourcesDir, path.join(targetParent, safeName)));
  if (fs.existsSync(resDir)) {
    throw httpError(409, `Resource "${safeName}" already exists.`);
  }
  fs.mkdirSync(resDir, { recursive: true });

  const metaLines = [
    '<meta>',
    `    <info author="${String(author).replace(/"/g, '&quot;')}" type="${safeType}" name="${safeName}" version="${String(version).replace(/"/g, '&quot;')}" description="${String(description).replace(/"/g, '&quot;')}" />`
  ];
  if (includeShared) metaLines.push('    <script src="shared.lua" type="shared" />');
  metaLines.push('    <script src="server.lua" type="server" />');
  if (includeClient) metaLines.push('    <script src="client.lua" type="client" />');
  metaLines.push('</meta>');

  fs.writeFileSync(path.join(resDir, 'meta.xml'), metaLines.join('\n') + '\n', 'utf8');
  fs.writeFileSync(
    path.join(resDir, 'server.lua'),
    `-- ${safeName} (server-side)\naddEventHandler("onResourceStart", resourceRoot, function()\n    outputServerLog("[${safeName}] Resource started!")\nend)\n`,
    'utf8'
  );
  if (includeClient) {
    fs.writeFileSync(
      path.join(resDir, 'client.lua'),
      `-- ${safeName} (client-side)\naddEventHandler("onClientResourceStart", resourceRoot, function()\n    outputChatBox("[${safeName}] loaded!", 56, 189, 248)\nend)\n`,
      'utf8'
    );
  }
  if (includeShared) {
    fs.writeFileSync(
      path.join(resDir, 'shared.lua'),
      `-- ${safeName} (shared)\nResourceConfig = {\n    name = "${safeName}",\n    version = "${String(version).replace(/"/g, '')}"\n}\n`,
      'utf8'
    );
  }

  return {
    name: safeName,
    relPath: path.relative(config.resourcesDir, resDir).replace(/\\/g, '/'),
    mtaRelPath: path.relative(config.mtaDir, resDir).replace(/\\/g, '/')
  };
}

function uploadResourceZip(buffer, originalName, { category = '', extract = true } = {}) {
  if (!originalName.toLowerCase().endsWith('.zip')) {
    throw httpError(400, 'Please upload a .zip resource archive.');
  }
  const baseName = sanitizeName(path.basename(originalName, '.zip'), false);
  let targetParent = config.resourcesDir;
  if (category && category !== 'root') {
    const cleanedCat = category.split('/').filter(Boolean).map((c) => sanitizeName(c, true)).join('/');
    targetParent = resolveSafePath(config.resourcesDir, cleanedCat);
  }
  fs.mkdirSync(targetParent, { recursive: true });

  if (!extract) {
    const destZip = resolveSafePath(config.resourcesDir, path.relative(config.resourcesDir, path.join(targetParent, `${baseName}.zip`)));
    fs.writeFileSync(destZip, buffer);
    return { name: baseName, mode: 'zip', relPath: path.relative(config.resourcesDir, destZip).replace(/\\/g, '/') };
  }

  // Inspect zip to see if it already contains multiple resources or a single resource
  const zip = new AdmZip(buffer);
  const entries = zip.getEntries();
  const hasRootMeta = entries.some((e) => e.entryName.replace(/\\/g, '/').toLowerCase() === 'meta.xml');

  if (hasRootMeta) {
    const resDir = resolveSafePath(config.resourcesDir, path.relative(config.resourcesDir, path.join(targetParent, baseName)));
    const res = extractZipSafe(buffer, resDir, { stripSingleWrapper: false, overwrite: true });
    return { name: baseName, mode: 'extracted', extractedCount: res.extractedCount, relPath: path.relative(config.resourcesDir, resDir).replace(/\\/g, '/') };
  }

  // Otherwise extract into target parent (preserves folder name inside zip, or creates baseName if multiple top files)
  const topDirs = new Set();
  let looseFiles = false;
  for (const e of entries) {
    const norm = e.entryName.replace(/\\/g, '/').replace(/^\/+/, '');
    if (!norm) continue;
    if (norm.includes('/')) topDirs.add(norm.split('/')[0]);
    else looseFiles = true;
  }

  if (topDirs.size === 1 && !looseFiles) {
    const onlyTop = Array.from(topDirs)[0];
    const res = extractZipSafe(buffer, targetParent, { stripSingleWrapper: false, overwrite: true });
    return { name: onlyTop, mode: 'extracted', extractedCount: res.extractedCount, relPath: path.relative(config.resourcesDir, path.join(targetParent, onlyTop)).replace(/\\/g, '/') };
  }

  const resDir = resolveSafePath(config.resourcesDir, path.relative(config.resourcesDir, path.join(targetParent, baseName)));
  const res = extractZipSafe(buffer, resDir, { stripSingleWrapper: false, overwrite: true });
  return { name: baseName, mode: 'extracted', extractedCount: res.extractedCount, relPath: path.relative(config.resourcesDir, resDir).replace(/\\/g, '/') };
}

function buildResourceZipBuffer(relPath) {
  const full = resolveSafePath(config.resourcesDir, relPath);
  if (!fs.existsSync(full)) throw httpError(404, 'Resource not found.');
  const stat = fs.statSync(full);
  if (stat.isFile() && full.toLowerCase().endsWith('.zip')) {
    return { filename: path.basename(full), buffer: fs.readFileSync(full) };
  }
  const zip = new AdmZip();
  zip.addLocalFolder(full, path.basename(full));
  return { filename: `${path.basename(full)}.zip`, buffer: zip.toBuffer() };
}

function deleteResource(relPath) {
  const full = resolveSafePath(config.resourcesDir, relPath);
  if (full === path.resolve(config.resourcesDir)) {
    throw httpError(403, 'Cannot delete root resources directory.');
  }
  if (!fs.existsSync(full)) throw httpError(404, 'Resource not found.');
  fs.rmSync(full, { recursive: true, force: true });
  return true;
}

module.exports = {
  scanResources,
  toggleAutoStart,
  createResource,
  uploadResourceZip,
  buildResourceZipBuffer,
  deleteResource
};
