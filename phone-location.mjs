import http from 'node:http';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createDecipheriv, randomBytes } from 'node:crypto';
import { spawn } from 'node:child_process';
import { dirname, join } from 'node:path';
import location from './location-fix.js';

const local = '127.0.0.1';
const require = createRequire(import.meta.url);
const files = new Map([
  ['/', 'phone-location.html'],
  ['/phone-location.js', 'phone-location.js'],
  ['/location-fix.js', 'location-fix.js'],
]);

// Encode the URL locally. Its fragment is the one-time encryption key.
export function qrImage(url) {
  const QR = require(join(dirname(process.execPath), 'node_modules/npm/node_modules/qrcode-terminal/vendor/QRCode'));
  const qr = new QR(-1, 0);
  qr.addData(url);
  qr.make();
  let pixels = '';
  qr.modules.forEach((row, y) => row.forEach((black, x) => {
    if (black) pixels += 'M' + (x + 4) + ' ' + (y + 4) + 'h1v1h-1z';
  }));
  const width = qr.modules.length + 8;
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + width + ' ' + width +
    '" shape-rendering="crispEdges"><rect width="100%" height="100%" fill="white"/><path d="' + pixels + '"/></svg>';
  return 'data:image/svg+xml;base64,' + Buffer.from(svg).toString('base64');
}

function openTunnel(port, onExit) {
  const child = spawn('cloudflared', [
    'tunnel', '--no-autoupdate', '--url', 'http://' + local + ':' + port,
  ], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  const ready = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Connection timed out')), 40000);
    const ended = () => {
      clearTimeout(timer);
      reject(new Error('Tunnel closed'));
      onExit();
    };
    child.once('error', ended);
    child.once('exit', ended);
    let log = '';
    function read(chunk) {
      log = (log + chunk).slice(-16384);
      const url = log.match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com\b/)?.[0];
      if (url && /Registered tunnel connection/i.test(log)) {
        clearTimeout(timer);
        resolve(url);
      }
    }
    child.stdout.on('data', read);
    child.stderr.on('data', read);
  });
  return { ready, stop: () => child.kill() };
}

function decodeFix(bytes, key) {
  // Web Crypto appends the 16-byte authentication tag after the ciphertext.
  const decipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(0, 12));
  decipher.setAuthTag(bytes.subarray(-16));
  const text = Buffer.concat([decipher.update(bytes.subarray(12, -16)), decipher.final()]);
  const { lat, lng, accuracy, sentAt } = JSON.parse(text.toString());
  if (!Number.isFinite(sentAt) || Math.abs(Date.now() - sentAt) > 30000) return null;
  const fix = { lat, lng, accuracy };
  return location.pinFromDevice(fix, 5) ? fix : null;
}

// Only this single-use receiver can be reached through the temporary link.
// No admin APIs, configuration, saved locations or router data are served.
function receiver(session) {
  const server = http.createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy', "default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'");
    const end = code => { res.writeHead(code); res.end(); };
    if (session.closed || session.fix || Date.now() >= session.expiresAt) return end(410);
    if (req.method === 'GET' && files.has(req.url)) {
      res.setHeader('Content-Type', req.url === '/' ? 'text/html; charset=utf-8' : 'text/javascript; charset=utf-8');
      return res.end(session.assets.get(req.url));
    }
    if (req.method !== 'POST' || req.url !== '/fix') return end(404);
    if (req.headers['content-type'] !== 'application/octet-stream') return end(400);
    try {
      const chunks = [];
      let size = 0;
      for await (const chunk of req) {
        size += chunk.length;
        if (size > 512) return end(413);
        chunks.push(chunk);
      }
      if (size < 30) return end(400);
      const fix = decodeFix(Buffer.concat(chunks, size), session.key);
      if (!fix) return end(422);
      if (session.closed || session.fix || Date.now() >= session.expiresAt) return end(410);
      session.fix = fix;
      session.receivedAt = Date.now();
      end(204);
    } catch {
      if (!res.headersSent) end(400);
    }
  });
  server.headersTimeout = 5000;
  server.requestTimeout = 8000;
  server.maxConnections = 12;
  return server;
}

export function createPhonePairing({ tunnel = openTunnel, encode = qrImage, lifetime = 180000 } = {}) {
  let active;
  function close() {
    const old = active;
    if (!old) return;
    active = null;
    old.closed = true;
    clearTimeout(old.timer);
    old.key.fill(0);
    old.tunnel?.stop();
    old.server.close();
    old.server.closeAllConnections();
  }
  function start(id) {
    if (active) return { error: 'A phone link is already open. Close it first or wait three minutes.' };
    const session = {
      id, key: randomBytes(32), expiresAt: Date.now() + lifetime,
      assets: new Map([...files].map(([url, file]) => [url, readFileSync(new URL(file, import.meta.url))])),
    };
    active = session;
    const fail = () => {
      if (active === session && !session.fix) close();
    };
    session.timer = setTimeout(close, lifetime);
    session.server = receiver(session);
    session.server.on('error', fail);
    session.server.listen(0, local, async () => {
      if (active !== session) return;
      try {
        session.tunnel = tunnel(session.server.address().port, fail);
        const base = await session.tunnel.ready;
        if (active === session) session.qr = encode(base + '/#' + session.key.toString('hex'));
      } catch { fail(); }
    });
    return { state: 'connecting' };
  }
  function control({ id, action } = {}) {
    if (typeof id !== 'string' || !/^[a-f0-9]{32}$/.test(id)) return { error: 'Invalid session.' };
    if (action === 'start') return start(id);
    if (!active || id !== active.id) return { error: 'Phone link closed. Retry with cloudflared and npm installed.' };
    if (action === 'cancel') {
      close();
      return { state: 'closed' };
    }
    if (action !== 'poll') return { error: 'Unknown action.' };
    if (active.fix) {
      const { fix, receivedAt } = active;
      close();
      if (Date.now() - receivedAt > 15000) return { error: 'Reading expired. Try again.' };
      return { state: 'received', fix };
    }
    if (!active.qr) return { state: 'connecting' };
    const qr = active.qr;
    active.qr = true;
    return { state: 'waiting', qr: typeof qr === 'string' ? qr : undefined, expiresAt: active.expiresAt };
  }
  return { control, close };
}

export function localPhoneRequest(req) {
  const host = req.headers.host;
  return ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress) &&
    /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(host) &&
    req.headers.origin === 'http://' + host && req.headers['content-type'] === 'application/json';
}
