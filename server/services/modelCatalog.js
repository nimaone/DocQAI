/**
 * The model library shown in Settings → AI Models.
 *
 * Models are added explicitly, one folder at a time: point the app at the
 * folder that holds a .gguf file, it reads the GGUF header to find out what
 * the model actually is, and stores just that model. No more "scan half the
 * disk and list everything you find".
 */
const fs = require('fs');
const path = require('path');
const { ModelRepo } = require('../sqlite_repos/models');
const { inspectGguf, inferThinkingSupport } = require('./ggufMetadata');
const { log } = require('../middleware/security');

const MAX_CANDIDATES = 60;
const MAX_SUBDIR_DEPTH = 1;
const PROJECTOR_RE = /(?:^|[-_.])(?:mmproj|proj)(?:[-_.]|$)/i;
const SKIP_DIRS = new Set(['node_modules', '$recycle.bin', 'system volume information', '.git', 'blobs', 'refs']);

function formatBytes(bytes) {
  const n = Number(bytes) || 0;
  if (n <= 0) return 'unknown';
  const k = 1024;
  const sizes = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.min(sizes.length - 1, Math.floor(Math.log(n) / Math.log(k)));
  return `${parseFloat((n / Math.pow(k, i)).toFixed(1))} ${sizes[i]}`;
}

function isGgufFile(name) {
  return /\.gguf$/i.test(name) && !PROJECTOR_RE.test(name);
}

function listGgufFiles(dir) {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  return entries
    .filter((e) => e.isFile() && isGgufFile(e.name))
    .map((e) => path.join(dir, e.name))
    .sort((a, b) => a.localeCompare(b));
}

function subdirs(dir) {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  return entries
    .filter((e) => e.isDirectory() && !e.name.startsWith('.') && !SKIP_DIRS.has(e.name.toLowerCase()))
    .map((e) => path.join(dir, e.name))
    .sort((a, b) => a.localeCompare(b));
}

/** Shape used by both the discover list and the saved library. */
function toModel(info, extra = {}) {
  const supportsThinking = info.supportsThinking !== undefined && info.supportsThinking !== null
    ? info.supportsThinking
    : inferThinkingSupport({ name: info.displayName || info.fileName, fileName: info.fileName, displayName: info.displayName, kind: info.kind });
  return {
    path: info.path,
    fileName: info.fileName,
    displayName: info.displayName || info.fileName,
    sizeBytes: info.sizeBytes || 0,
    size: formatBytes(info.sizeBytes),
    architecture: info.architecture || null,
    quantization: info.quantization || null,
    contextLength: info.contextLength || null,
    parameterLabel: info.parameterLabel || null,
    kind: info.kind || 'chat',
    supportsThinking,
    ...extra,
  };
}

function inspect(filePath) {
  const info = inspectGguf(filePath);
  if (info.error) log.warn({ err: info.error, file: filePath }, 'Could not read GGUF metadata');
  return info;
}

/**
 * Find the model(s) inside a folder the user picked.
 * Direct .gguf files win; only when there are none do we look one level down
 * (models/<name>/<name>.gguf is a very common layout).
 */
async function discover(rawFolder) {
  const folder = path.resolve(String(rawFolder || '').trim());
  if (!folder) return { ok: false, code: 'EMPTY', message: 'No folder given' };
  let stat;
  try {
    stat = fs.statSync(folder);
  } catch {
    return { ok: false, code: 'NOT_FOUND', message: 'Folder does not exist' };
  }
  if (!stat.isDirectory()) return { ok: false, code: 'NOT_DIRECTORY', message: 'That path is a file, not a folder' };
  if (/^[a-zA-Z]:[\\/]?$/.test(folder) || folder === path.parse(folder).root) {
    return { ok: false, code: 'DRIVE_ROOT', message: 'Pick the folder that contains the model, not the whole drive' };
  }

  let files = listGgufFiles(folder);
  let depth = 0;
  if (files.length === 0) {
    const subfolders = subdirs(folder);
    for (const sub of subfolders) {
      files.push(...listGgufFiles(sub));
      if (files.length >= MAX_CANDIDATES) break;
    }
    depth = MAX_SUBDIR_DEPTH;
  }
  files = [...new Set(files)].slice(0, MAX_CANDIDATES);

  const candidates = [];
  for (const file of files) {
    const existing = await ModelRepo.getByPath(file);
    const info = inspect(file);
    candidates.push(toModel(info, {
      id: existing && existing.id,
      alreadyAdded: !!existing,
      error: info.error || null,
    }));
  }
  return { ok: true, folder, depth, candidates };
}

/** Add one exact file to the library (adding again just refreshes metadata). */
async function addModel(rawPath, { source = 'manual' } = {}) {
  const file = path.resolve(String(rawPath || '').trim());
  if (!file) return { ok: false, code: 'EMPTY', message: 'No model path given' };
  let stat;
  try {
    stat = fs.statSync(file);
  } catch {
    return { ok: false, code: 'NOT_FOUND', message: 'Model file does not exist' };
  }
  if (!stat.isFile()) return { ok: false, code: 'NOT_FILE', message: 'That path is a folder, not a GGUF file' };
  if (!/\.gguf$/i.test(file)) return { ok: false, code: 'NOT_GGUF', message: 'Only .gguf files can be added' };
  const info = inspect(file);
  const row = await ModelRepo.upsert(info, { source });
  return { ok: true, model: toModel(row, { id: row.id, exists: true, source: row.source }) };
}

/** Library contents (disk state included, so removed files are visible). */
async function listModels() {
  const rows = await ModelRepo.list();
  return rows.map((row) => {
    let exists = false;
    try { exists = fs.statSync(row.path).isFile(); } catch { exists = false; }
    return toModel(row, {
      id: row.id,
      source: row.source,
      addedAt: row.addedAt,
      exists,
      status: exists ? 'available' : 'missing',
    });
  });
}

async function removeModel(id) {
  const row = await ModelRepo.remove(id);
  if (!row) return { ok: false, code: 'NOT_FOUND', message: 'Model not in the library' };
  return { ok: true, model: row };
}

/**
 * First run: put the models already configured in .env into the library so the
 * list is not empty on an existing installation.
 */
async function seedDefaults() {
  try {
    if (await ModelRepo.count()) return;
    const seeds = [];
    if (process.env.LOCAL_MODEL_CHAT_PATH) seeds.push({ path: process.env.LOCAL_MODEL_CHAT_PATH, source: 'env' });
    if (process.env.LOCAL_MODEL_EMBED_PATH) seeds.push({ path: process.env.LOCAL_MODEL_EMBED_PATH, source: 'env' });
    try {
      const { getSettings } = require('../routes/settingsRoutes');
      const current = getSettings && getSettings();
      const name = current && current.modelName;
      if (name && /\.gguf$/i.test(name)) seeds.push({ path: name, source: 'env' });
    } catch { /* settings not ready yet */ }
    for (const seed of seeds) {
      const result = await addModel(seed.path, { source: seed.source });
      if (!result.ok) log.warn({ path: seed.path, code: result.code }, 'Skipped seeding model');
    }
  } catch (e) {
    log.warn({ err: e.message }, 'Could not seed the model library');
  }
}

module.exports = {
  discover,
  addModel,
  listModels,
  removeModel,
  seedDefaults,
  formatBytes,
};
