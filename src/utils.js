const fs = require('fs');
const path = require('path');
const AdmZip = require('adm-zip');

function httpError(status, message) {
  const err = new Error(message);
  err.status = status;
  return err;
}

function normalizeRelPath(relPath) {
  if (relPath === undefined || relPath === null) return '';
  const str = String(relPath);
  if (str.includes('\0')) {
    throw httpError(400, 'Invalid path (null byte detected).');
  }
  return str.replace(/\\/g, '/').replace(/^\/+/, '').trim();
}

function resolveSafePath(rootDir, relPath = '') {
  const rootResolved = path.resolve(rootDir);
  const cleaned = normalizeRelPath(relPath);
  const target = path.resolve(rootResolved, cleaned);

  if (target !== rootResolved && !target.startsWith(rootResolved + path.sep)) {
    throw httpError(403, 'Access denied: path escapes workspace root.');
  }

  // Guard against symlink escapes for existing paths
  if (fs.existsSync(target) && fs.existsSync(rootResolved)) {
    try {
      const realRoot = fs.realpathSync(rootResolved);
      const realTarget = fs.realpathSync(target);
      if (realTarget !== realRoot && !realTarget.startsWith(realRoot + path.sep)) {
        throw httpError(403, 'Access denied: symlink escapes workspace root.');
      }
    } catch (err) {
      if (err.status) throw err;
    }
  }

  return target;
}

function validateZipEntryName(entryName) {
  const normalized = String(entryName || '').replace(/\\/g, '/');
  if (!normalized || normalized.includes('\0')) return null;
  if (normalized.startsWith('/') || /^[a-zA-Z]:/.test(normalized)) {
    throw httpError(400, `Unsafe zip entry path: ${entryName}`);
  }
  const parts = normalized.split('/').filter((p) => p && p !== '.');
  if (parts.some((p) => p === '..')) {
    throw httpError(400, `Zip-Slip attempt blocked: ${entryName}`);
  }
  return parts.join('/') + (normalized.endsWith('/') ? '/' : '');
}

function extractZipSafe(zipInput, destDir, options = {}) {
  const { stripSingleWrapper = false, overwrite = true, ignoreTopBracket = false } = options;
  const zip = new AdmZip(zipInput);
  const entries = zip.getEntries();
  const validated = [];

  for (const entry of entries) {
    const cleanName = validateZipEntryName(entry.entryName);
    if (!cleanName) continue;
    validated.push({ entry, cleanName });
  }

  // Detect if zip wraps all files inside a single top-level directory
  let prefixToStrip = '';
  if (stripSingleWrapper && validated.length > 0) {
    const topNames = new Set();
    let hasTopMeta = false;
    for (const { cleanName } of validated) {
      const seg = cleanName.split('/')[0];
      if (seg) topNames.add(seg);
      if (cleanName.toLowerCase().endsWith('/meta.xml') && cleanName.split('/').length === 2) {
        hasTopMeta = true;
      }
    }
    if (topNames.size === 1) {
      const only = Array.from(topNames)[0];
      const isBracket = only.startsWith('[') && only.endsWith(']');
      if (!hasTopMeta && (!ignoreTopBracket || !isBracket)) {
        const onlyIsDir = validated.every(({ cleanName }) => cleanName === `${only}/` || cleanName.startsWith(`${only}/`));
        if (onlyIsDir) {
          prefixToStrip = `${only}/`;
        }
      }
    }
  }

  const destRoot = path.resolve(destDir);
  fs.mkdirSync(destRoot, { recursive: true });
  let extractedCount = 0;

  for (const { entry, cleanName } of validated) {
    let rel = cleanName;
    if (prefixToStrip && rel.startsWith(prefixToStrip)) {
      rel = rel.slice(prefixToStrip.length);
    }
    if (!rel || rel === '/') continue;

    const outPath = resolveSafePath(destRoot, rel);
    if (entry.isDirectory || rel.endsWith('/')) {
      fs.mkdirSync(outPath, { recursive: true });
    } else {
      if (!overwrite && fs.existsSync(outPath)) continue;
      fs.mkdirSync(path.dirname(outPath), { recursive: true });
      fs.writeFileSync(outPath, entry.getData());
      extractedCount++;
    }
  }

  return { extractedCount, strippedPrefix: prefixToStrip };
}

function atomicWriteJson(filePath, data) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tmp, filePath);
}

function readJsonSafe(filePath, fallback) {
  try {
    if (!fs.existsSync(filePath)) return fallback;
    const raw = fs.readFileSync(filePath, 'utf8');
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

function stripAnsi(str) {
  return String(str || '').replace(/\x1B\[[0-9;?]*[a-zA-Z]/g, '').replace(/\r/g, '');
}

function formatBytes(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1024) return `${n} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let val = n / 1024;
  let idx = 0;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx++;
  }
  return `${val.toFixed(val >= 100 ? 0 : val >= 10 ? 1 : 2)} ${units[idx]}`;
}

function getDirStats(dirPath, maxFiles = 5000) {
  let size = 0;
  let files = 0;
  const stack = [dirPath];
  while (stack.length > 0 && files < maxFiles) {
    const cur = stack.pop();
    let entries;
    try {
      entries = fs.readdirSync(cur, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const ent of entries) {
      const full = path.join(cur, ent.name);
      if (ent.isDirectory()) {
        stack.push(full);
      } else if (ent.isFile()) {
        try {
          size += fs.statSync(full).size;
          files++;
        } catch {
          // ignore vanished file
        }
      }
    }
  }
  return { size, files };
}

function sanitizeName(name, allowBrackets = false) {
  const pattern = allowBrackets ? /[^a-zA-Z0-9._\-\[\] ]+/g : /[^a-zA-Z0-9._\-]+/g;
  const cleaned = String(name || '').trim().replace(pattern, '');
  if (!cleaned || cleaned === '.' || cleaned === '..') {
    throw httpError(400, 'Invalid name.');
  }
  return cleaned;
}

const TEXT_EXTENSIONS = new Set([
  '.lua', '.xml', '.conf', '.cfg', '.ini', '.json', '.txt', '.log', '.map', '.meta',
  '.js', '.mjs', '.cjs', '.ts', '.html', '.htm', '.css', '.scss', '.md', '.yml', '.yaml',
  '.sh', '.bat', '.sql', '.csv', '.env', '.example', '.gitignore', '.properties'
]);

function isTextFile(filename) {
  const base = path.basename(filename).toLowerCase();
  if (['readme', 'license', 'dockerfile', 'makefile'].includes(base)) return true;
  return TEXT_EXTENSIONS.has(path.extname(base));
}

function escapeXml(val) {
  return String(val ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

module.exports = {
  httpError,
  normalizeRelPath,
  resolveSafePath,
  validateZipEntryName,
  extractZipSafe,
  atomicWriteJson,
  readJsonSafe,
  stripAnsi,
  formatBytes,
  getDirStats,
  sanitizeName,
  isTextFile,
  escapeXml
};
