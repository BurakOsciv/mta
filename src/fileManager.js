const fs = require('fs');
const path = require('path');
const AdmZip = require('adm-zip');
const { config } = require('./config');
const { resolveSafePath, extractZipSafe, isTextFile, httpError } = require('./utils');

const MAX_EDIT_BYTES = 4 * 1024 * 1024; // 4 MB

function listDir(relPath = '') {
  const target = resolveSafePath(config.mtaDir, relPath);
  if (!fs.existsSync(target)) throw httpError(404, 'Directory not found.');
  const stat = fs.statSync(target);
  if (!stat.isDirectory()) throw httpError(400, 'Path is not a directory.');

  const entries = fs.readdirSync(target, { withFileTypes: true }).map((ent) => {
    const full = path.join(target, ent.name);
    const rel = path.relative(config.mtaDir, full).replace(/\\/g, '/');
    let s = { size: 0, mtime: new Date(0) };
    try { s = fs.statSync(full); } catch {}
    return {
      name: ent.name,
      relPath: rel,
      isDir: ent.isDirectory(),
      size: ent.isDirectory() ? 0 : s.size,
      modifiedAt: s.mtime.toISOString(),
      editable: !ent.isDirectory() && isTextFile(ent.name) && s.size <= MAX_EDIT_BYTES,
      isZip: !ent.isDirectory() && ent.name.toLowerCase().endsWith('.zip')
    };
  });

  entries.sort((a, b) => {
    if (a.isDir !== b.isDir) return a.isDir ? -1 : 1;
    return a.name.toLowerCase().localeCompare(b.name.toLowerCase());
  });

  return {
    currentPath: path.relative(config.mtaDir, target).replace(/\\/g, '/'),
    entries
  };
}

function readTextFile(relPath) {
  const target = resolveSafePath(config.mtaDir, relPath);
  if (!fs.existsSync(target)) throw httpError(404, 'File not found.');
  const stat = fs.statSync(target);
  if (!stat.isFile()) throw httpError(400, 'Path is not a file.');
  if (stat.size > MAX_EDIT_BYTES) throw httpError(413, 'File is too large for the browser editor (max 4 MB). Download it instead.');
  return {
    relPath: path.relative(config.mtaDir, target).replace(/\\/g, '/'),
    name: path.basename(target),
    size: stat.size,
    modifiedAt: stat.mtime.toISOString(),
    content: fs.readFileSync(target, 'utf8')
  };
}

function writeTextFile(relPath, content) {
  if (!relPath) throw httpError(400, 'File path is required.');
  const target = resolveSafePath(config.mtaDir, relPath);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, String(content ?? ''), 'utf8');
  const stat = fs.statSync(target);
  return {
    relPath: path.relative(config.mtaDir, target).replace(/\\/g, '/'),
    size: stat.size,
    modifiedAt: stat.mtime.toISOString()
  };
}

function createFolder(relPath) {
  if (!relPath) throw httpError(400, 'Folder path is required.');
  const target = resolveSafePath(config.mtaDir, relPath);
  fs.mkdirSync(target, { recursive: true });
  return { relPath: path.relative(config.mtaDir, target).replace(/\\/g, '/') };
}

function renameItem(oldRel, newRel) {
  if (!oldRel || !newRel) throw httpError(400, 'Source and destination are required.');
  const src = resolveSafePath(config.mtaDir, oldRel);
  const dst = resolveSafePath(config.mtaDir, newRel);
  if (src === path.resolve(config.mtaDir)) throw httpError(403, 'Cannot rename root directory.');
  if (!fs.existsSync(src)) throw httpError(404, 'Source item not found.');
  if (fs.existsSync(dst)) throw httpError(409, 'Destination already exists.');
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  fs.renameSync(src, dst);
  return { relPath: path.relative(config.mtaDir, dst).replace(/\\/g, '/') };
}

function deleteItem(relPath) {
  if (!relPath) throw httpError(403, 'Cannot delete root directory.');
  const target = resolveSafePath(config.mtaDir, relPath);
  if (target === path.resolve(config.mtaDir)) throw httpError(403, 'Cannot delete root directory.');
  if (!fs.existsSync(target)) throw httpError(404, 'Item not found.');
  fs.rmSync(target, { recursive: true, force: true });
  return true;
}

function getDownloadPath(relPath) {
  const target = resolveSafePath(config.mtaDir, relPath);
  if (!fs.existsSync(target)) throw httpError(404, 'File not found.');
  const stat = fs.statSync(target);
  if (!stat.isFile()) throw httpError(400, 'Cannot directly download a folder. Compress it to ZIP first.');
  return target;
}

function compressItem(relPath) {
  if (!relPath) throw httpError(400, 'Path is required.');
  const target = resolveSafePath(config.mtaDir, relPath);
  if (!fs.existsSync(target)) throw httpError(404, 'Item not found.');
  const outName = `${path.basename(target)}.zip`;
  const outPath = resolveSafePath(config.mtaDir, path.relative(config.mtaDir, path.join(path.dirname(target), outName)));
  const zip = new AdmZip();
  if (fs.statSync(target).isDirectory()) {
    zip.addLocalFolder(target, path.basename(target));
  } else {
    zip.addLocalFile(target);
  }
  zip.writeZip(outPath);
  return { relPath: path.relative(config.mtaDir, outPath).replace(/\\/g, '/'), size: fs.statSync(outPath).size };
}

function extractZipItem(relPath, destRel = '') {
  const zipPath = resolveSafePath(config.mtaDir, relPath);
  if (!fs.existsSync(zipPath)) throw httpError(404, 'Archive not found.');
  const dest = destRel ? resolveSafePath(config.mtaDir, destRel) : path.dirname(zipPath);
  return extractZipSafe(zipPath, dest, { overwrite: true });
}

function saveUploadedFile(dirRel, filename, buffer) {
  const safeBase = path.basename(String(filename || 'upload.bin')).replace(/[\r\n\0]/g, '');
  if (!safeBase || safeBase === '.' || safeBase === '..') throw httpError(400, 'Invalid filename.');
  const target = resolveSafePath(config.mtaDir, path.posix.join(dirRel.replace(/\\/g, '/'), safeBase));
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, buffer);
  return { relPath: path.relative(config.mtaDir, target).replace(/\\/g, '/'), size: buffer.length };
}

module.exports = {
  listDir,
  readTextFile,
  writeTextFile,
  createFolder,
  renameItem,
  deleteItem,
  getDownloadPath,
  compressItem,
  extractZipItem,
  saveUploadedFile
};
