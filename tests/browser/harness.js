// Shared plumbing for tests/browser/*.e2e.js: a throwaway static server for the app and
// headless Chrome (fresh profile, phone width) driven over the DevTools protocol.
// No npm: uses Node's built-in http, fetch and WebSocket. Set CHROME=/path/to/chrome
// if Chrome isn't in a default install location.
'use strict';
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..', '..');
const WIDTH = 360;

const CHROME_PATHS = [
  process.env.CHROME,
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
].filter(Boolean);

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.mp4': 'video/mp4' };

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** The security headers netlify.toml sends on "/*", so every test runs under the production CSP. */
function securityHeaders() {
  const toml = fs.readFileSync(path.join(ROOT, 'netlify.toml'), 'utf8');
  const block = /for = "\/\*"\s*\[headers\.values\]([\s\S]*?)(?:\n\s*\n|\[\[)/.exec(toml);
  if (!block) throw new Error('netlify.toml has no [[headers]] block for "/*"');
  const out = {};
  for (const m of block[1].matchAll(/^\s*([\w-]+)\s*=\s*"(.*)"\s*$/gm)) out[m[1]] = m[2];
  if (!out['Content-Security-Policy']) throw new Error('netlify.toml "/*" block has no Content-Security-Policy');
  return out;
}
const SECURITY_HEADERS = securityHeaders();

/**
 * Serve the app. server.swVersion, when set, replaces CACHE_VERSION in sw.js,
 * which is how a test simulates deploying an update. server.root (default: this repo) is the folder
 * served; rebrand.e2e.js points it at an older version of the app, then back, on the same origin.
 */
function serve(root = ROOT) {
  const server = http.createServer((req, res) => {
    const base = path.resolve(server.root);
    let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    if (p.endsWith('/')) p += 'index.html';
    if (p === '/install') p = '/install.html'; // same as the netlify.toml rewrite
    const file = path.join(base, p);
    if (!file.startsWith(base) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
      res.writeHead(404).end();
      return;
    }
    const headers = { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' };
    // Dev-only pages under tests/ (inline scripts; Netlify returns 404 for them) run without the CSP.
    if (!p.startsWith('/tests/')) Object.assign(headers, SECURITY_HEADERS);
    // server.rewrite = { '/js/app.js': (src) => newSrc }: serve a changed copy of a file (e.g. the next release's message).
    if (server.rewrite && server.rewrite[p]) {
      res.writeHead(200, headers).end(server.rewrite[p](fs.readFileSync(file, 'utf8')));
      return;
    }
    if (p === '/sw.js' && server.swVersion) {
      const src = fs.readFileSync(file, 'utf8').replace(/const CACHE_VERSION = '[^']*'/, `const CACHE_VERSION = '${server.swVersion}'`);
      res.writeHead(200, headers).end(src);
      return;
    }
    res.writeHead(200, headers);
    fs.createReadStream(file).pipe(res);
  });
  server.root = root;
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)));
}

async function launchChrome() {
  const exe = CHROME_PATHS.find((p) => fs.existsSync(p));
  if (!exe) throw new Error('Chrome not found; set CHROME=/path/to/chrome');
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'resibobz-e2e-'));
  const proc = spawn(exe, ['--headless=new', '--remote-debugging-port=0', '--user-data-dir=' + profile,
    '--no-first-run', '--no-default-browser-check', `--window-size=${WIDTH},800`, 'about:blank'], { stdio: 'ignore' });
  try {
    // Chrome writes its debugging port to this file. Reading it while Chrome is still writing can
    // fail on Windows (EBUSY) or return it half-written, so retry until it holds a port number.
    const portFile = path.join(profile, 'DevToolsActivePort');
    let port = '';
    for (let i = 0; i < 150 && !port; i++) {
      try { port = (/^\d+/.exec(fs.readFileSync(portFile, 'utf8')) || [''])[0]; } catch {}
      if (!port) await sleep(100);
    }
    if (!port) throw new Error('Chrome did not report its debugging port within 15s');
    const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
    const page = targets.find((t) => t.type === 'page');
    return { proc, profile, wsUrl: page.webSocketDebuggerUrl };
  } catch (err) {
    // Don't leave Chrome running: a live child process keeps `node --test` waiting forever.
    proc.kill();
    throw err;
  }
}

/** Minimal Chrome DevTools Protocol client. */
async function connect(wsUrl) {
  const ws = new WebSocket(wsUrl);
  await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
  let id = 0;
  const pending = new Map();
  const waiters = [];
  ws.onmessage = (e) => {
    const msg = JSON.parse(e.data);
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      msg.error ? reject(new Error(msg.error.message)) : resolve(msg.result);
    } else if (msg.method) {
      for (const w of waiters.filter((w) => w.method === msg.method)) {
        waiters.splice(waiters.indexOf(w), 1);
        w.resolve(msg.params);
      }
    }
  };
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    pending.set(++id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params }));
  });
  const once = (method) => new Promise((resolve) => waiters.push({ method, resolve }));
  return { send, once, close: () => ws.close() };
}

/**
 * Start server + Chrome and open the app at `hash`. Returns page helpers and close().
 * { welcome: true } keeps the first-run welcome (a fresh install then shows #/welcome whatever `hash` is).
 */
async function open(hash = '#/new', { root, gst = true, welcome = false } = {}) {
  const server = await serve(root);
  const base = `http://localhost:${server.address().port}/`;
  let chrome;
  try {
    chrome = await launchChrome();
  } catch (err) {
    server.close();
    throw err;
  }
  let cdp;
  /** Emulate a phone screen `width` CSS px wide (default 360). */
  const setWidth = (width) => cdp.send('Emulation.setDeviceMetricsOverride', { width, height: 800, deviceScaleFactor: 2, mobile: true });

  async function evaluate(expression) {
    const r = await cdp.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
    return r.result.value;
  }

  /** Poll until `expression` is truthy. Errors (e.g. mid-reload) count as "not yet". */
  async function waitFor(expression, what, timeoutMs = 5000) {
    const end = Date.now() + timeoutMs;
    while (Date.now() < end) {
      try { if (await evaluate(expression)) return; } catch {}
      await sleep(50);
    }
    throw new Error('Timed out waiting for ' + what);
  }

  async function goto(url) {
    const loaded = cdp.once('Page.loadEventFired');
    await cdp.send('Page.navigate', { url });
    await loaded;
  }

  /** Change only the hash, then do a real reload (hash changes alone fire no load event). */
  async function reloadAt(h) {
    await evaluate(`location.hash = ${JSON.stringify(h)}`);
    const loaded = cdp.once('Page.loadEventFired');
    await cdp.send('Page.reload', { ignoreCache: true });
    await loaded;
  }

  async function close() {
    try { cdp.close(); } catch {}
    server.close();
    // Wait for Chrome to exit so its profile files are unlocked (Windows), then delete them.
    const exited = new Promise((r) => chrome.proc.once('exit', r));
    chrome.proc.kill();
    await exited;
    fs.rmSync(chrome.profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }

  try {
    cdp = await connect(chrome.wsUrl);
    await cdp.send('Page.enable');
    await setWidth(WIDTH);
    await goto(base + hash);
    await waitFor('typeof db === "object" && !!document.querySelector("#view > div")', 'app to start');
    // Tests written before Settings > Charge GST expect GST on new documents, so GST is turned on for them (as a GST
    // shop has it). { gst: false } keeps the new-install default (off). An older version (root) is left as it is.
    // A fresh install opens on the first-run welcome (views/welcome.js); tests written before it skip it the way
    // "Skip setup" does (setupDone), unless { welcome: true }.
    if (!root && (gst || !welcome)) {
      const values = { ...(gst ? { gstEnabled: true } : {}), ...(welcome ? {} : { setupDone: true }) };
      await evaluate(`db.setSettings(${JSON.stringify(values)}).then(() => true)`);
      await reloadAt(hash);
      await waitFor('typeof db === "object" && !!document.querySelector("#view > div")', 'app to restart with test settings');
    }
  } catch (err) {
    // Setup failed, so the test's after() has nothing to close: clean up here, or Chrome keeps
    // `node --test` waiting forever.
    await close().catch(() => {});
    throw err;
  }
  return { server, base, cdp, evaluate, waitFor, goto, reloadAt, setWidth, close, sleep, WIDTH };
}

/**
 * A snapshot ({ rows: { settings: [...] }, local: {...} }) without what updating to this version adds on purpose:
 * the Charge GST settings row, gstEnabled (db.ensureDefaults; check it with gstSetting()), and localStorage
 * resibobz.lastReleaseShown (the release message, set when an update popup shows a release's line). Update tests
 * compare everything else row for row.
 */
const RELEASE_KEY = 'resibobz.lastReleaseShown';
function withoutAdded(snap) {
  const out = { ...snap, rows: { ...snap.rows, settings: snap.rows.settings.filter((r) => r.key !== 'gstEnabled') } };
  if (snap.local) {
    out.local = { ...snap.local };
    delete out.local[RELEASE_KEY];
  }
  return out;
}
/** The stored gstEnabled value in a snapshot (undefined when there is no row). */
function gstSetting(snap) {
  const row = snap.rows.settings.find((r) => r.key === 'gstEnabled');
  return row ? row.value : undefined;
}

module.exports = { open, WIDTH, sleep, withoutAdded, gstSetting };
