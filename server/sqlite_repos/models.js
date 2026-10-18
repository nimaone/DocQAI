const path = require('path');
const { run, get, all, generateId } = require('../db/sqlite');

/** Windows paths are case-insensitive: dedupe on a normalised key. */
function pathKeyOf(p) {
  try {
    return path.resolve(String(p || '')).toLowerCase();
  } catch {
    return String(p || '').toLowerCase();
  }
}

function hydrate(row) {
  if (!row) return null;
  const supportsThinking = row.supportsThinking === null || row.supportsThinking === undefined
    ? null
    : !!row.supportsThinking;
  return {
    id: row.id,
    path: row.path,
    displayName: row.displayName,
    fileName: row.fileName,
    sizeBytes: Number(row.size) || 0,
    architecture: row.architecture || null,
    quantization: row.quantization || null,
    contextLength: row.contextLength ? Number(row.contextLength) : null,
    parameterLabel: row.parameterLabel || null,
    kind: row.kind || 'chat',
    supportsThinking,
    source: row.source || 'manual',
    addedAt: row.addedAt,
    lastSeenAt: row.lastSeenAt || null,
  };
}

class ModelRepo {
  static async list() {
    const rows = await all('SELECT * FROM models ORDER BY addedAt ASC');
    return rows.map(hydrate);
  }

  static async count() {
    const row = await get('SELECT COUNT(*) AS n FROM models');
    return Number(row && row.n) || 0;
  }

  static async getById(id) {
    return hydrate(await get('SELECT * FROM models WHERE id = ?', [id]));
  }

  static async getByPath(filePath) {
    return hydrate(await get('SELECT * FROM models WHERE pathKey = ?', [pathKeyOf(filePath)]));
  }

  /** Insert, or refresh the metadata of an already-known file. */
  static async upsert(info, { source = 'manual' } = {}) {
    const now = new Date().toISOString();
    const key = pathKeyOf(info.path);
    const existing = await get('SELECT id FROM models WHERE pathKey = ?', [key]);
    const thinking = info.supportsThinking === null || info.supportsThinking === undefined
      ? null
      : (info.supportsThinking ? 1 : 0);
    const values = [
      info.path,
      key,
      info.displayName || info.fileName,
      info.fileName,
      info.sizeBytes || 0,
      info.architecture || null,
      info.quantization || null,
      info.contextLength || null,
      info.parameterLabel || null,
      info.kind || 'chat',
      thinking,
      now,
    ];
    if (existing) {
      await run(
        `UPDATE models SET path = ?, pathKey = ?, displayName = ?, fileName = ?, size = ?,
           architecture = ?, quantization = ?, contextLength = ?, parameterLabel = ?, kind = ?, supportsThinking = ?, lastSeenAt = ?
         WHERE id = ?`,
        [...values, existing.id]
      );
      return this.getById(existing.id);
    }
    const id = generateId('mdl_');
    values.push(source, now);
    await run(
      `INSERT INTO models (id, path, pathKey, displayName, fileName, size, architecture, quantization,
         contextLength, parameterLabel, kind, supportsThinking, lastSeenAt, source, addedAt)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      [id, ...values]
    );
    return this.getById(id);
  }

  static async remove(id) {
    const row = await this.getById(id);
    if (!row) return null;
    await run('DELETE FROM models WHERE id = ?', [id]);
    return row;
  }
}

module.exports = { ModelRepo, pathKeyOf };
