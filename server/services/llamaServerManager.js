const { spawn, exec } = require('child_process');
const path = require('path');
const fs = require('fs');
// Explicit path so the settings load no matter which directory the server was launched from.
require('dotenv').config({ path: path.join(__dirname, '..', '.env') });
const { log } = require('../middleware/security');
const axios = require('axios');

const SERVER_DIR = path.join(__dirname, '..', '..', 'llama-server');
const DEFAULT_EXE = path.join(SERVER_DIR, 'llama-server.exe');
const DATA_DIR = path.join(__dirname, '..', 'data');
const DEFAULT_PRESET = path.join(DATA_DIR, 'llama-models.ini');

const cfg = {
  exe: process.env.LLAMA_SERVER_EXE || DEFAULT_EXE,
  host: process.env.LLAMA_SERVER_HOST || '127.0.0.1',
  port: parseInt(process.env.LLAMA_SERVER_PORT || '8080', 10),
  model: (process.env.LLAMA_SERVER_MODEL || '').trim(),
  ctx: (process.env.LLAMA_SERVER_CTX || '4096').trim(),
  ngl: (process.env.LLAMA_SERVER_NGL ?? '0').trim(),
  readyTimeoutMs: parseInt(process.env.LLAMA_SERVER_READY_TIMEOUT || '300000', 10),
  autostart: process.env.LLAMA_SERVER_AUTOSTART !== 'false',
  // Router mode: the server serves every model of the library and loads them
  // on demand. modelsMax = 1 keeps a single model in memory at a time, so
  // switching models frees the RAM of the previous one.
  modelsMax: parseInt(process.env.LLAMA_SERVER_MODELS_MAX || '1', 10),
  presetPath: (process.env.LLAMA_SERVER_MODELS_PRESET || DEFAULT_PRESET).trim(),
};

let child = null;
let startingPromise = null;
let reusedExternal = false;
let stopRequested = false;
let restartAttempts = 0;
const MAX_RESTART_ATTEMPTS = 3;
const RESTART_DELAY_MS = 3000;
const recentLogLines = [];

function baseUrl() {
  return `http://${cfg.host}:${cfg.port}`;
}

function isRunning() {
  return !!child && child.exitCode === null && child.pid != null;
}

/**
 * Router-mode model id: the GGUF file name without its extension.
 * It is also the name of the preset section, so the same string identifies
 * the model for the server (GET /models) and for the app.
 */
function presetId(modelPath) {
  const base = path.basename(String(modelPath || '')).replace(/\.gguf$/i, '');
  return base.replace(/[\]\r\n]/g, '_').trim();
}

/** Build the llama.cpp router preset (INI) from a list of model paths. */
function buildPreset(models) {
  const lines = [];
  for (const model of models || []) {
    const modelPath = typeof model === 'string' ? model : model.path;
    if (!modelPath) continue;
    const id = presetId(modelPath);
    if (!id) continue;
    lines.push(`[${id}]`);
    lines.push(`model = ${modelPath}`);
    if (cfg.ctx) lines.push(`ctx-size = ${cfg.ctx}`);
    if (cfg.ngl) lines.push(`n-gpu-layers = ${cfg.ngl}`);
    lines.push('');
  }
  return lines.join('\n');
}

/** Write the preset file; returns the ids that were written. */
function writePreset(models) {
  const content = buildPreset(models);
  try {
    fs.mkdirSync(path.dirname(cfg.presetPath), { recursive: true });
    fs.writeFileSync(cfg.presetPath, content, 'utf8');
  } catch (err) {
    log.error({ err: err.message, path: cfg.presetPath }, 'Could not write the llama.cpp models preset');
    return [];
  }
  return (models || [])
    .map((m) => presetId(typeof m === 'string' ? m : m.path))
    .filter(Boolean);
}

/** Models the bundled server can serve (the chat models of the library). */
async function libraryModels() {
  try {
    const modelCatalog = require('./modelCatalog');
    const models = await modelCatalog.listModels();
    return models.filter((m) => m.kind !== 'embed' && m.exists);
  } catch (err) {
    log.warn({ err: err.message }, 'Could not read the model library for the llama.cpp preset');
    return [];
  }
}

/** True when the preset file holds at least one model (router mode). */
function routerMode() {
  try {
    return fs.readFileSync(cfg.presetPath, 'utf8').trim().length > 0;
  } catch {
    return false;
  }
}

/**
 * Rewrite the preset from the model library and let a running server re-read
 * it, so models added in the UI become available without a restart.
 */
async function refreshPreset() {
  const models = await libraryModels();
  const ids = writePreset(models);
  if (isRunning() && routerMode()) {
    try {
      // llama.cpp re-reads the preset on GET /models?reload=1
      await axios.get(`${baseUrl()}/models?reload=1`, { timeout: 10000, validateStatus: () => true });
      log.info({ count: ids.length }, 'llama.cpp models preset reloaded');
    } catch (err) {
      log.warn({ err: err.message }, 'Could not reload the llama.cpp models preset');
    }
  }
  return ids;
}

function pushLogLine(line, stream) {
  const trimmed = line.trim();
  if (!trimmed) return;
  recentLogLines.push(`[${stream}] ${trimmed}`);
  if (recentLogLines.length > 100) recentLogLines.shift();
}

function pipeStream(stream, streamName) {
  let buf = '';
  stream.on('data', (chunk) => {
    buf += chunk.toString();
    const lines = buf.split(/\r?\n/);
    buf = lines.pop() || '';
    lines.forEach((l) => pushLogLine(l, streamName));
  });
  stream.on('end', () => pushLogLine(buf, streamName));
}

function spawnArgs() {
  const args = ['--host', cfg.host, '--port', String(cfg.port)];
  if (routerMode()) {
    // Router mode: every model of the preset is listed by the server and
    // loaded on demand — switching models no longer needs a restart.
    args.push('--models-preset', cfg.presetPath);
    args.push('--models-max', String(cfg.modelsMax));
  } else {
    args.push('-m', cfg.model);
  }
  if (cfg.ctx) args.push('-c', cfg.ctx);
  if (cfg.ngl) args.push('-ngl', cfg.ngl);
  return args;
}

/** Probe the port: returns { listening: boolean, ready: boolean }. 200 => ready (model loaded); 503 => loading. */
async function probe() {
  try {
    const res = await axios.get(`${baseUrl()}/health`, { timeout: 3000, validateStatus: () => true });
    return { listening: true, ready: res.status === 200, status: res.status };
  } catch (err) {
    return { listening: false, ready: false, err };
  }
}

function killTree(pid) {
  if (process.platform === 'win32') {
    exec(`taskkill /PID ${pid} /T /F`, { windowsHide: true }, () => {});
  } else {
    try { process.kill(pid, 'SIGTERM'); } catch { }
  }
}

function waitForReady(timeoutMs) {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const timer = setInterval(async () => {
      const p = await probe();
      if (p.ready || (p.listening && p.status === 200)) {
        clearInterval(timer);
        resolve();
        return;
      }
      if (child && child.exitCode !== null) {
        clearInterval(timer);
        reject(new Error(`llama-server exited with code ${child.exitCode}. Recent log:\n${recentLogLines.slice(-15).join('\n')}`));
        return;
      }
      if (Date.now() - started > timeoutMs) {
        clearInterval(timer);
        killTree(child.pid);
        reject(new Error(`llama-server did not become ready within ${timeoutMs}ms. Recent log:\n${recentLogLines.slice(-15).join('\n')}`));
      }
    }, 500);
  });
}

/** If the bundled server dies on its own, bring it back up (up to MAX_RESTART_ATTEMPTS in a row). */
function scheduleAutoRestart() {
  if (stopRequested || reusedExternal) return;
  if (restartAttempts >= MAX_RESTART_ATTEMPTS) {
    log.error({ attempts: restartAttempts }, 'llama-server kept exiting — giving up auto-restart');
    return;
  }
  restartAttempts += 1;
  log.info({ attempt: restartAttempts, inMs: RESTART_DELAY_MS }, 'Scheduling llama-server auto-restart');
  setTimeout(() => {
    if (stopRequested) return;
    start().catch((err) => {
      log.error({ err: err.message }, 'llama-server auto-restart failed');
    });
  }, RESTART_DELAY_MS);
}

/**
 * Start the bundled llama.cpp HTTP server in the background and wait until
 * the model is fully loaded (/health === 200). If something is already
 * listening on the configured port, it is reused instead of spawning.
 */
async function start() {
  if (isRunning()) return { started: false, reused: false, base: baseUrl() };
  if (startingPromise) return startingPromise;

  stopRequested = false;
  startingPromise = (async () => {
    const p = await probe();
    if (p.listening) {
      reusedExternal = true;
      log.info({ base: baseUrl(), status: p.status }, 'llama.cpp server already listening, reusing it');
      if (p.ready || p.status === 200) return { started: false, reused: true, base: baseUrl() };
      await waitForReady(cfg.readyTimeoutMs);
      return { started: false, reused: true, base: baseUrl() };
    }

    if (!fs.existsSync(cfg.exe)) {
      log.error({ exe: cfg.exe }, 'llama-server executable not found');
      throw new Error(`llama-server executable not found: ${cfg.exe}`);
    }
    const router = routerMode();
    if (!router && !cfg.model) {
      log.warn('LLAMA_SERVER_MODEL is not set — skipping bundled llama.cpp server startup');
      throw new Error('LLAMA_SERVER_MODEL is not set');
    }

    log.info(
      { exe: cfg.exe, model: router ? 'library' : cfg.model, url: baseUrl(), mode: router ? 'router' : 'single' },
      'Starting bundled llama.cpp server'
    );
    child = spawn(cfg.exe, spawnArgs(), {
      cwd: path.dirname(cfg.exe),
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });

    pipeStream(child.stdout, 'out');
    pipeStream(child.stderr, 'out');
    child.on('error', (err) => {
      log.error({ err: err.message }, 'llama-server spawn error');
    });
    child.on('exit', (code) => {
      log.warn({ code }, 'llama-server process exited');
      scheduleAutoRestart();
    });

    registerCleanup();

    await waitForReady(cfg.readyTimeoutMs);
    restartAttempts = 0;
    log.info(
      { url: baseUrl(), model: router ? 'library (loaded on demand)' : path.basename(cfg.model) },
      'llama.cpp server is ready'
    );
    return { started: true, reused: false, base: baseUrl(), mode: router ? 'router' : 'single' };
  })();

  try {
    const result = await startingPromise;
    startingPromise = null;
    return result;
  } catch (err) {
    startingPromise = null;
    throw err;
  }
}

function registerCleanup() {
  const killNow = () => {
    if (!child || child.exitCode !== null) return;
    try { child.kill(); } catch { }
  };
  process.on('exit', killNow);
  process.once('SIGINT', () => { killNow(); process.exit(0); });
  process.once('SIGTERM', () => { killNow(); process.exit(0); });
}

/** Stop the bundled server (does not touch an externally-started one). */
function stop() {
  stopRequested = true;
  if (reusedExternal) {
    log.info('External llama.cpp server was reused; not stopping it');
    return true;
  }
  if (isRunning()) {
    killTree(child.pid);
    child = null;
    return true;
  }
  return false;
}

/** Update the model path in memory and persist to .env for next restart. */
function updateEnvModel(modelPath) {
  cfg.model = modelPath;
  const envPath = path.join(__dirname, '..', '.env');
  let envContent = '';
  try {
    envContent = fs.readFileSync(envPath, 'utf8');
  } catch {
    // .env might not exist yet
  }
  const lines = envContent.split(/\r?\n/);
  const key = 'LLAMA_SERVER_MODEL=';
  let found = false;
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].startsWith(key)) {
      lines[i] = `${key}${modelPath}`;
      found = true;
      break;
    }
  }
  if (!found) {
    lines.push(`${key}${modelPath}`);
  }
  fs.writeFileSync(envPath, lines.join('\n'), 'utf8');
}

/**
 * Switch the bundled llama.cpp server to a different model.
 * In router mode the server serves the whole library, so the model is loaded
 * on demand — no restart, and the previous model leaves the memory.
 */
async function switchModel(modelPath) {
  if (reusedExternal) {
    throw new Error('Cannot switch model: currently using an external llama.cpp server');
  }
  if (!fs.existsSync(modelPath)) {
    throw new Error(`Model file not found: ${modelPath}`);
  }

  if (routerMode()) {
    const id = presetId(modelPath);
    log.info({ model: id }, 'Loading model on the bundled llama.cpp server');
    const response = await axios.post(
      `${baseUrl()}/models/load`,
      { model: id },
      { timeout: 120000, validateStatus: () => true }
    );
    if (response.status !== 200) {
      throw new Error(`Could not load the model (HTTP ${response.status})`);
    }
    return { started: false, reused: false, base: baseUrl(), mode: 'router', model: id };
  }

  log.info({ newModel: modelPath }, 'Switching bundled llama.cpp model');
  stop(); // stops current, sets stopRequested = true

  // Reset stopRequested so the new start can proceed
  stopRequested = false;
  cfg.model = modelPath;
  updateEnvModel(modelPath);

  return start();
}

function status() {
  return {
    running: isRunning(),
    reusedExternal,
    model: path.basename(cfg.model || ''),
    url: baseUrl(),
    exe: cfg.exe,
    mode: routerMode() ? 'router' : 'single',
    modelsMax: cfg.modelsMax,
    presetPath: cfg.presetPath,
  };
}

/** Called from server.js: starts the server unless disabled or in tests. */
function maybeStart() {
  if (!cfg.autostart || process.env.NODE_ENV === 'test') {
    log.info({ autostart: cfg.autostart }, 'Bundled llama.cpp autostart disabled');
    return Promise.resolve({ started: false, disabled: true });
  }
  return start().catch((err) => {
    log.error({ err: err.message }, 'Failed to start bundled llama.cpp server (chat provider "llamacpp" will be unavailable)');
    return { started: false, error: err.message };
  });
}

module.exports = {
  start, stop, status, maybeStart, baseUrl, isRunning, switchModel, updateEnvModel,
  refreshPreset, writePreset, buildPreset, presetId, libraryModels, routerMode,
};
