const { spawn, exec } = require('child_process');
const path = require('path');
const fs = require('fs');
// Explicit path so the settings load no matter which directory the server was launched from.
require('dotenv').config({ path: path.join(__dirname, '..', '.env') });
const { log } = require('../middleware/security');
const axios = require('axios');

const SERVER_DIR = path.join(__dirname, '..', '..', 'llama-server');
const DEFAULT_EXE = path.join(SERVER_DIR, 'llama-server.exe');

const cfg = {
  exe: process.env.LLAMA_SERVER_EXE || DEFAULT_EXE,
  host: process.env.LLAMA_SERVER_HOST || '127.0.0.1',
  port: parseInt(process.env.LLAMA_SERVER_PORT || '8080', 10),
  model: (process.env.LLAMA_SERVER_MODEL || '').trim(),
  ctx: (process.env.LLAMA_SERVER_CTX || '4096').trim(),
  ngl: (process.env.LLAMA_SERVER_NGL ?? '0').trim(),
  readyTimeoutMs: parseInt(process.env.LLAMA_SERVER_READY_TIMEOUT || '300000', 10),
  autostart: process.env.LLAMA_SERVER_AUTOSTART !== 'false',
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
  const args = [
    '-m', cfg.model,
    '--host', cfg.host,
    '--port', String(cfg.port),
  ];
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
    if (!cfg.model) {
      log.warn('LLAMA_SERVER_MODEL is not set — skipping bundled llama.cpp server startup');
      throw new Error('LLAMA_SERVER_MODEL is not set');
    }

    log.info({ exe: cfg.exe, model: cfg.model, url: baseUrl() }, 'Starting bundled llama.cpp server');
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
    log.info({ url: baseUrl(), model: path.basename(cfg.model) }, 'llama.cpp server is ready');
    return { started: true, reused: false, base: baseUrl() };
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

/** Switch the bundled llama.cpp server to a different model at runtime. */
async function switchModel(modelPath) {
  if (reusedExternal) {
    throw new Error('Cannot switch model: currently using an external llama.cpp server');
  }
  if (!fs.existsSync(modelPath)) {
    throw new Error(`Model file not found: ${modelPath}`);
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

module.exports = { start, stop, status, maybeStart, baseUrl, isRunning, switchModel, updateEnvModel };
