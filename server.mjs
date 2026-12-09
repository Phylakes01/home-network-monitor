import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { execFile } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import {
  isValidHost,
  validateTopology,
  buildPingArgs,
  parsePingOutput,
  parseWindowsRouteTable,
  parseWindowsIpconfig,
  parseArpTable,
  selectPrimaryPcInterface,
  safeResolveStaticPath,
} from './server-utils.mjs';
import { fetchRouter1Devices } from './router1-sync.mjs';
import {
  VIEWER_COOKIE_NAME,
  VIEWER_SECURITY_HEADERS,
  generateShareToken,
  deriveSessionCookieValue,
  timingSafeTokenEqual,
  isViewerRequestAuthorized,
  getClientIp,
  createRateLimiter,
  sanitizeSnapshotForViewer,
} from './viewer-security.mjs';

const require = createRequire(import.meta.url);
const { createWiredApTopology, mergeRouter1SyncedDevices } = require('./network-logic.js');

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
};

const MAX_BODY_BYTES = 256 * 1024;
const MAX_BATCH_HOSTS = 25;

function execFileAsync(cmd, args, options = {}) {
  return new Promise((resolve) => {
    execFile(cmd, args, { windowsHide: true, ...options }, (error, stdout, stderr) => {
      const exitCode = error ? (typeof error.code === 'number' ? error.code : 1) : 0;
      resolve({
        stdout: String(stdout || ''),
        stderr: String(stderr || ''),
        exitCode,
        error,
      });
    });
  });
}

export async function pingHost(host, timeoutMs = 1500) {
  if (!isValidHost(host)) {
    throw new Error(`Invalid host: "${host}"`);
  }
  const cleanHost = host.trim();
  const args = buildPingArgs(cleanHost, process.platform, timeoutMs);
  const startedAt = Date.now();
  const { stdout, stderr, exitCode } = await execFileAsync('ping', args, {
    timeout: Math.max(2500, timeoutMs + 1500),
  });
  const parsed = parsePingOutput(stdout, stderr, exitCode, process.platform);
  return {
    host: cleanHost,
    alive: parsed.alive,
    latencyMs: parsed.latencyMs,
    ttl: parsed.ttl,
    reason: parsed.reason,
    checkedAt: new Date().toISOString(),
    durationMs: Date.now() - startedAt,
    method: 'icmp',
  };
}

export async function detectLocalNetworkInfo() {
  const ifaces = os.networkInterfaces();
  const ipv4Interfaces = [];

  for (const [name, list] of Object.entries(ifaces)) {
    if (!Array.isArray(list)) continue;
    for (const addr of list) {
      if (addr.family === 'IPv4' && !addr.internal) {
        ipv4Interfaces.push({
          name,
          address: addr.address,
          netmask: addr.netmask,
          mac: addr.mac,
        });
      }
    }
  }

  let gatewayIp = null;
  let routeInterfaceIp = null;
  let neighbors = [];

  if (process.platform === 'win32') {
    const [ipconfigRes, routeRes, arpRes] = await Promise.all([
      execFileAsync('ipconfig', [], { timeout: 2500 }),
      execFileAsync('route', ['PRINT', '0.0.0.0'], { timeout: 2500 }),
      execFileAsync('arp', ['-a'], { timeout: 2500 }),
    ]);

    const ipconfigInfo = parseWindowsIpconfig(ipconfigRes.stdout);
    const bestRoute = parseWindowsRouteTable(routeRes.stdout);

    gatewayIp = ipconfigInfo?.gatewayIp || bestRoute?.gatewayIp || null;
    routeInterfaceIp = bestRoute?.interfaceIp || null;
    neighbors = parseArpTable(arpRes.stdout);
  } else {
    // Best-effort Linux/macOS default gateway and ARP neighbors
    const cmd = process.platform === 'darwin' ? 'route' : 'ip';
    const args = process.platform === 'darwin' ? ['-n', 'get', 'default'] : ['route', 'show', 'default'];
    const [routeRes, arpRes] = await Promise.all([
      execFileAsync(cmd, args, { timeout: 2500 }),
      execFileAsync('arp', ['-a'], { timeout: 2500 }),
    ]);
    const match = /(?:gateway:|default via)\s+(\d{1,3}(?:\.\d{1,3}){3})/i.exec(routeRes.stdout);
    if (match && isValidHost(match[1])) {
      gatewayIp = match[1];
    }
    neighbors = parseArpTable(arpRes.stdout);
  }

  const { pcIp, secondaryPcIps, adapterName } = selectPrimaryPcInterface(
    ipv4Interfaces,
    gatewayIp,
    routeInterfaceIp
  );

  return {
    hostname: os.hostname(),
    platform: process.platform,
    pcIp,
    secondaryPcIps,
    adapterName,
    gatewayIp,
    interfaces: ipv4Interfaces,
    neighbors,
  };
}

function sendJson(res, statusCode, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(body),
  });
  res.end(body);
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let totalBytes = 0;
    let rejected = false;

    req.on('data', (chunk) => {
      if (rejected) return;
      totalBytes += chunk.length;
      if (totalBytes > MAX_BODY_BYTES) {
        rejected = true;
        const err = new Error('Request payload too large');
        err.statusCode = 413;
        reject(err);
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });

    req.on('end', () => {
      if (rejected) return;
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (!raw) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(raw));
      } catch {
        const err = new Error('Invalid JSON body');
        err.statusCode = 400;
        reject(err);
      }
    });

    req.on('error', (err) => {
      if (!rejected) reject(err);
    });
  });
}

async function writeJsonAtomic(filePath, payload, mode = 0o600) {
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  await fs.writeFile(tmpPath, JSON.stringify(payload, null, 2), { encoding: 'utf8', mode });
  await fs.chmod(tmpPath, mode).catch(() => {});
  await fs.rename(tmpPath, filePath);
}

async function ensureViewerConfig(viewerConfigPath) {
  try {
    const raw = await fs.readFile(viewerConfigPath, 'utf8');
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed.shareToken === 'string' && parsed.shareToken.length >= 16) {
      return {
        shareToken: parsed.shareToken,
        enabled: parsed.enabled !== false,
        rotatedAt: parsed.rotatedAt || null,
      };
    }
  } catch (err) {
    if (!err || err.code !== 'ENOENT') {
      throw err;
    }
  }

  const nextCfg = {
    shareToken: generateShareToken(),
    enabled: true,
    rotatedAt: new Date().toISOString(),
  };
  await writeJsonAtomic(viewerConfigPath, nextCfg, 0o600);
  return nextCfg;
}

async function rotateViewerToken(viewerConfigPath) {
  const nextCfg = {
    shareToken: generateShareToken(),
    enabled: true,
    rotatedAt: new Date().toISOString(),
  };
  await writeJsonAtomic(viewerConfigPath, nextCfg, 0o600);
  return nextCfg;
}

async function readRouter1SyncCredentials(router1SyncConfigPath) {
  let fileCfg = null;
  try {
    const raw = await fs.readFile(router1SyncConfigPath, 'utf8');
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object') {
      fileCfg = parsed;
    }
  } catch (err) {
    if (!err || err.code !== 'ENOENT') {
      throw err;
    }
  }

  const host = String(fileCfg?.host || process.env.ROUTER1_HOST || '192.168.100.1').trim();
  const username = String(fileCfg?.username || process.env.ROUTER1_USER || '').trim();
  const password = String(fileCfg?.password ?? process.env.ROUTER1_PASS ?? '');
  const autoSync = fileCfg?.autoSync !== undefined ? Boolean(fileCfg.autoSync) : true;

  return {
    configured: Boolean(host && username && password),
    host,
    username,
    password,
    autoSync,
  };
}

export function createMonitorServer(options = {}) {
  const rootDir = options.rootDir || __dirname;
  const configPath = options.configPath || path.join(rootDir, 'network-config.json');
  const router1SyncConfigPath = options.router1SyncConfigPath || path.join(rootDir, 'router1-sync.json');
  const viewerConfigPath = options.viewerConfigPath || path.join(rootDir, 'viewer-config.json');
  const viewerHost = options.viewerHost || process.env.VIEWER_HOST || '127.0.0.1';
  const viewerPort = Number(options.viewerPort || process.env.VIEWER_PORT) || 3001;
  const pingFn = options.pingFn || pingHost;
  const networkInfoFn = options.networkInfoFn || detectLocalNetworkInfo;
  const fetchRouter1DevicesFn = options.fetchRouter1DevicesFn || fetchRouter1Devices;

  let syncCache = null; // { expiresAt, payload }
  let syncInFlight = null;
  let lastSyncAt = null;
  let lastSyncError = null;

  async function readRouter1SyncConfig() {
    return readRouter1SyncCredentials(router1SyncConfigPath);
  }

  async function runRouter1Sync(creds, force = false) {
    const now = Date.now();
    if (!force && syncCache && syncCache.expiresAt > now) {
      return syncCache.payload;
    }
    if (!force && syncInFlight) {
      return syncInFlight;
    }

    syncInFlight = (async () => {
      try {
        const payload = await fetchRouter1DevicesFn({
          host: creds.host,
          username: creds.username,
          password: creds.password,
        });
        lastSyncAt = payload.syncedAt || new Date().toISOString();
        lastSyncError = null;
        syncCache = { expiresAt: Date.now() + 4000, payload };
        return payload;
      } catch (err) {
        lastSyncError = err?.message || 'Router 1 sync failed';
        throw err;
      } finally {
        syncInFlight = null;
      }
    })();

    return syncInFlight;
  }

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
      const pathname = url.pathname;
      const method = (req.method || 'GET').toUpperCase();

      // Health endpoint
      if (pathname === '/api/health') {
        if (method !== 'GET') return sendJson(res, 405, { error: 'Method not allowed' });
        return sendJson(res, 200, {
          ok: true,
          mode: 'live-agent',
          platform: process.platform,
          hostname: os.hostname(),
          uptimeSec: Math.round(process.uptime()),
        });
      }

      // Public read-only viewer link management (Admin-only)
      if (pathname === '/api/viewer/info') {
        if (method !== 'GET') return sendJson(res, 405, { error: 'Method not allowed' });
        const vCfg = await ensureViewerConfig(viewerConfigPath);
        const sharePath = `/v/${vCfg.shareToken}`;
        const displayViewerHost = viewerHost === '0.0.0.0' ? '127.0.0.1' : viewerHost;
        return sendJson(res, 200, {
          enabled: vCfg.enabled,
          viewerHost,
          viewerPort,
          sharePath,
          localUrl: `http://${displayViewerHost}:${viewerPort}${sharePath}`,
          rotatedAt: vCfg.rotatedAt,
        });
      }

      if (pathname === '/api/viewer/rotate-token') {
        if (method !== 'POST') return sendJson(res, 405, { error: 'Method not allowed' });
        const vCfg = await rotateViewerToken(viewerConfigPath);
        const sharePath = `/v/${vCfg.shareToken}`;
        const displayViewerHost = viewerHost === '0.0.0.0' ? '127.0.0.1' : viewerHost;
        return sendJson(res, 200, {
          ok: true,
          enabled: vCfg.enabled,
          viewerHost,
          viewerPort,
          sharePath,
          localUrl: `http://${displayViewerHost}:${viewerPort}${sharePath}`,
          rotatedAt: vCfg.rotatedAt,
        });
      }

      // Local network info endpoint
      if (pathname === '/api/network-info') {
        if (method !== 'GET') return sendJson(res, 405, { error: 'Method not allowed' });
        const info = await networkInfoFn();
        return sendJson(res, 200, info);
      }

      // Single host ping endpoint
      if (pathname === '/api/ping') {
        if (method !== 'GET') return sendJson(res, 405, { error: 'Method not allowed' });
        const host = (url.searchParams.get('host') || '').trim();
        if (!host || !isValidHost(host)) {
          return sendJson(res, 400, { error: 'Invalid or missing host query parameter.' });
        }
        const result = await pingFn(host);
        return sendJson(res, 200, result);
      }

      // Batch ping endpoint
      if (pathname === '/api/ping-batch') {
        if (method !== 'POST') return sendJson(res, 405, { error: 'Method not allowed' });
        const body = await readJsonBody(req);
        if (!Array.isArray(body.hosts)) {
          return sendJson(res, 400, { error: 'Body must contain a "hosts" array.' });
        }
        const uniqueHosts = [...new Set(body.hosts.map((h) => String(h || '').trim()).filter(Boolean))];
        if (uniqueHosts.length > MAX_BATCH_HOSTS) {
          return sendJson(res, 400, { error: `Maximum ${MAX_BATCH_HOSTS} hosts allowed per batch.` });
        }
        const invalidHost = uniqueHosts.find((h) => !isValidHost(h));
        if (invalidHost) {
          return sendJson(res, 400, { error: `Invalid host in batch: "${invalidHost}"` });
        }

        const resultsList = await Promise.all(uniqueHosts.map((h) => pingFn(h)));
        const results = {};
        for (const item of resultsList) {
          results[item.host] = item;
        }
        return sendJson(res, 200, {
          checkedAt: new Date().toISOString(),
          results,
        });
      }

      // Router 1 live sync status
      if (pathname === '/api/router1-sync/status') {
        if (method !== 'GET') return sendJson(res, 405, { error: 'Method not allowed' });
        const cfg = await readRouter1SyncConfig();
        return sendJson(res, 200, {
          configured: cfg.configured,
          host: cfg.host,
          username: cfg.username,
          autoSync: cfg.autoSync,
          lastSyncAt,
          lastError: lastSyncError,
        });
      }

      // Router 1 live sync credentials config
      if (pathname === '/api/router1-sync/config') {
        if (method !== 'POST') return sendJson(res, 405, { error: 'Method not allowed' });
        const body = await readJsonBody(req);
        const existing = await readRouter1SyncConfig();
        const host = String(body.host || existing.host || '192.168.100.1').trim();
        const username = String(body.username ?? existing.username ?? '').trim();
        const password =
          body.password !== undefined && String(body.password) !== ''
            ? String(body.password)
            : existing.password;
        const autoSync = body.autoSync !== undefined ? Boolean(body.autoSync) : existing.autoSync;

        if (!host || !isValidHost(host)) {
          return sendJson(res, 400, { error: `Invalid Router 1 host: "${host}"` });
        }
        if (!username || !password) {
          return sendJson(res, 400, { error: 'Username and password are required.' });
        }

        const nextCfg = { host, username, password, autoSync };
        const tmpPath = `${router1SyncConfigPath}.${process.pid}.${Date.now()}.tmp`;
        await fs.writeFile(tmpPath, JSON.stringify(nextCfg, null, 2), 'utf8');
        await fs.rename(tmpPath, router1SyncConfigPath);
        syncCache = null;

        let syncResult = null;
        if (body.testNow !== false) {
          try {
            syncResult = await runRouter1Sync(nextCfg, true);
          } catch (err) {
            return sendJson(res, 502, {
              error: err?.message || 'Saved credentials, but Router 1 sync failed.',
              status: {
                configured: true,
                host,
                username,
                autoSync,
                lastSyncAt,
                lastError: lastSyncError,
              },
            });
          }
        }

        return sendJson(res, 200, {
          ok: true,
          status: {
            configured: true,
            host,
            username,
            autoSync,
            lastSyncAt,
            lastError: lastSyncError,
          },
          syncResult,
        });
      }

      // Router 1 live wired & wireless client sync
      if (pathname === '/api/router1-sync/devices') {
        if (method !== 'GET') return sendJson(res, 405, { error: 'Method not allowed' });
        const cfg = await readRouter1SyncConfig();
        if (!cfg.configured) {
          return sendJson(res, 400, {
            error: 'Router 1 sync is not configured yet. Open Router 1 Sync settings to enter credentials.',
          });
        }
        const force = url.searchParams.get('force') === '1';
        try {
          const payload = await runRouter1Sync(cfg, force);
          return sendJson(res, 200, payload);
        } catch (err) {
          return sendJson(res, 502, {
            error: err?.message || 'Unable to sync devices from Router 1.',
          });
        }
      }

      // Config persistence endpoints
      if (pathname === '/api/config') {
        if (method === 'GET') {
          try {
            const raw = await fs.readFile(configPath, 'utf8');
            const parsed = JSON.parse(raw);
            return sendJson(res, 200, { config: parsed });
          } catch (err) {
            if (err && err.code === 'ENOENT') {
              return sendJson(res, 200, { config: null });
            }
            throw err;
          }
        }
        if (method === 'POST') {
          const body = await readJsonBody(req);
          const candidate = body.config ?? body;
          const validation = validateTopology(candidate);
          if (!validation.valid) {
            return sendJson(res, 400, { error: 'Invalid topology configuration.', details: validation.errors });
          }
          const tmpPath = `${configPath}.${process.pid}.${Date.now()}.tmp`;
          await fs.writeFile(tmpPath, JSON.stringify(candidate, null, 2), 'utf8');
          await fs.rename(tmpPath, configPath);
          return sendJson(res, 200, { ok: true });
        }
        if (method === 'DELETE') {
          try {
            await fs.unlink(configPath);
          } catch (err) {
            if (!err || err.code !== 'ENOENT') throw err;
          }
          return sendJson(res, 200, { ok: true });
        }
        return sendJson(res, 405, { error: 'Method not allowed' });
      }

      // Static dashboard files
      if (method !== 'GET' && method !== 'HEAD') {
        return sendJson(res, 405, { error: 'Method not allowed' });
      }

      const filePath = safeResolveStaticPath(rootDir, pathname);
      if (!filePath) {
        return sendJson(res, 404, { error: 'Not found' });
      }

      const content = await fs.readFile(filePath);
      const ext = path.extname(filePath).toLowerCase();
      res.writeHead(200, {
        'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
        'Cache-Control': 'no-store',
        'Content-Length': content.length,
      });
      if (method === 'HEAD') {
        res.end();
      } else {
        res.end(content);
      }
    } catch (err) {
      const status = err?.statusCode || 500;
      if (!res.headersSent) {
        sendJson(res, status, { error: err?.message || 'Internal server error' });
      }
    }
  });

  return server;
}

/**
 * Security-hardened, strictly read-only HTTP server intended to be exposed via a public
 * tunnel (e.g. Cloudflare Tunnel). Blocks all mutations, admin routes, host probing, and
 * internal IP/MAC/hostname leaks.
 */
export function createViewerServer(options = {}) {
  const rootDir = options.rootDir || __dirname;
  const configPath = options.configPath || path.join(rootDir, 'network-config.json');
  const router1SyncConfigPath = options.router1SyncConfigPath || path.join(rootDir, 'router1-sync.json');
  const viewerConfigPath = options.viewerConfigPath || path.join(rootDir, 'viewer-config.json');
  const pingFn = options.pingFn || pingHost;
  const fetchRouter1DevicesFn = options.fetchRouter1DevicesFn || fetchRouter1Devices;
  const snapshotTtlMs = Math.max(2000, Number(options.snapshotTtlMs) || 10000);
  const rateLimiter = createRateLimiter({
    windowMs: Number(options.rateLimitWindowMs) || 60000,
    maxRequests: Number(options.rateLimitMax) || 60,
    maxTrackedIps: 5000,
  });

  let snapshotCache = null; // { expiresAt, payload }
  let snapshotInFlight = null;

  function sendViewerJson(res, statusCode, payload, extraHeaders = {}) {
    const body = JSON.stringify(payload);
    res.writeHead(statusCode, {
      ...VIEWER_SECURITY_HEADERS,
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'Content-Length': Buffer.byteLength(body),
      ...extraHeaders,
    });
    res.end(body);
  }

  async function buildSanitizedSnapshot() {
    let topology = null;
    try {
      const raw = await fs.readFile(configPath, 'utf8');
      const parsed = JSON.parse(raw);
      if (validateTopology(parsed).valid) {
        topology = parsed;
      }
    } catch (err) {
      if (!err || err.code !== 'ENOENT') {
        // Fallback safely to default topology if config is unreadable
      }
    }
    if (!topology) {
      topology = createWiredApTopology();
    }

    let syncedDevices = [];
    let syncedAt = null;
    try {
      const creds = await readRouter1SyncCredentials(router1SyncConfigPath);
      if (creds.configured && creds.autoSync !== false) {
        const syncPayload = await fetchRouter1DevicesFn({
          host: creds.host,
          username: creds.username,
          password: creds.password,
        });
        syncedDevices = Array.isArray(syncPayload?.devices) ? syncPayload.devices : [];
        syncedAt = syncPayload?.syncedAt || new Date().toISOString();
      }
    } catch {
      // Continue with base topology even if Router 1 sync is temporarily unreachable
    }

    const mergedTopology = mergeRouter1SyncedDevices(topology, syncedDevices, {
      includeOffline: false,
      iconOverrides: topology.iconOverrides || {},
    });

    const hostsToPing = [
      ...new Set(
        (mergedTopology.nodes || [])
          .map((n) => (n.ip || '').trim())
          .filter((ip) => ip && isValidHost(ip))
      ),
    ].slice(0, MAX_BATCH_HOSTS);

    const pingResultsList = await Promise.all(
      hostsToPing.map((host) =>
        pingFn(host).catch(() => ({
          host,
          alive: false,
          latencyMs: null,
          checkedAt: new Date().toISOString(),
        }))
      )
    );
    const pingByHost = new Map(pingResultsList.map((r) => [r.host, r]));
    const telemetryByNodeId = {};
    for (const node of mergedTopology.nodes || []) {
      const ip = (node.ip || '').trim();
      if (!ip) continue;
      const result = pingByHost.get(ip);
      if (result) {
        telemetryByNodeId[node.id] = result;
      }
    }

    return sanitizeSnapshotForViewer({
      topology: mergedTopology,
      telemetryByNodeId,
      syncedDevices,
      syncedAt,
      scannedAt: new Date().toISOString(),
    });
  }

  async function getCachedSnapshot() {
    const now = Date.now();
    if (snapshotCache && snapshotCache.expiresAt > now) {
      return snapshotCache.payload;
    }
    if (snapshotInFlight) {
      return snapshotInFlight;
    }

    snapshotInFlight = (async () => {
      try {
        const payload = await buildSanitizedSnapshot();
        snapshotCache = { expiresAt: Date.now() + snapshotTtlMs, payload };
        return payload;
      } finally {
        snapshotInFlight = null;
      }
    })();

    return snapshotInFlight;
  }

  const server = http.createServer(async (req, res) => {
    try {
      const rawUrl = req.url || '/';
      if (rawUrl.length > 512) {
        return sendViewerJson(res, 414, { error: 'URI too long' });
      }

      const method = (req.method || 'GET').toUpperCase();
      if (method !== 'GET' && method !== 'HEAD') {
        return sendViewerJson(
          res,
          405,
          { error: 'Read-only viewer: write methods are disabled' },
          { Allow: 'GET, HEAD' }
        );
      }

      const clientIp = getClientIp(req);
      const rate = rateLimiter.check(clientIp);
      if (!rate.allowed) {
        return sendViewerJson(
          res,
          429,
          { error: 'Too many requests' },
          { 'Retry-After': String(rate.retryAfterSec) }
        );
      }

      const url = new URL(rawUrl, 'http://localhost');
      const pathname = url.pathname;
      const vCfg = await ensureViewerConfig(viewerConfigPath);

      if (!vCfg.enabled || !vCfg.shareToken) {
        return sendViewerJson(res, 404, { error: 'Not found' });
      }

      // Secret tokenized entry URL: /v/<shareToken> -> validates & sets HttpOnly session cookie
      if (pathname.startsWith('/v/')) {
        const candidateToken = pathname.slice(3).replace(/\/+$/, '');
        if (!timingSafeTokenEqual(candidateToken, vCfg.shareToken)) {
          return sendViewerJson(res, 404, { error: 'Not found' });
        }

        const sessionVal = deriveSessionCookieValue(vCfg.shareToken);
        const forwardedProto = String(req.headers['x-forwarded-proto'] || '').toLowerCase();
        const isHttps = forwardedProto === 'https';
        const cookieParts = [
          `${VIEWER_COOKIE_NAME}=${sessionVal}`,
          'HttpOnly',
          'SameSite=Lax',
          'Path=/',
          ...(isHttps ? ['Secure'] : []),
        ];

        res.writeHead(302, {
          ...VIEWER_SECURITY_HEADERS,
          'Set-Cookie': cookieParts.join('; '),
          Location: '/',
          'Cache-Control': 'no-store',
        });
        return res.end();
      }

      // Every other endpoint & static asset requires a valid HttpOnly viewer session cookie
      if (!isViewerRequestAuthorized(req, vCfg.shareToken)) {
        return sendViewerJson(res, 404, { error: 'Not found' });
      }

      if (pathname === '/api/health') {
        return sendViewerJson(res, 200, {
          ok: true,
          mode: 'viewer-readonly',
        });
      }

      if (pathname === '/api/viewer/snapshot') {
        const payload = await getCachedSnapshot();
        return sendViewerJson(res, 200, payload);
      }

      // Block every other API path (/api/config, /api/ping, /api/network-info, /api/router1-sync/*, /api/viewer/info, etc.)
      if (pathname.startsWith('/api/')) {
        return sendViewerJson(res, 404, { error: 'Not found' });
      }

      const filePath = safeResolveStaticPath(rootDir, pathname);
      if (!filePath) {
        return sendViewerJson(res, 404, { error: 'Not found' });
      }

      const content = await fs.readFile(filePath);
      const ext = path.extname(filePath).toLowerCase();
      res.writeHead(200, {
        ...VIEWER_SECURITY_HEADERS,
        'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
        'Cache-Control': 'no-store',
        'Content-Length': content.length,
      });
      if (method === 'HEAD') {
        res.end();
      } else {
        res.end(content);
      }
    } catch {
      if (!res.headersSent) {
        sendViewerJson(res, 500, { error: 'Viewer service error' });
      }
    }
  });

  // Anti-Slowloris / connection exhaustion socket timeouts
  server.headersTimeout = 10000;
  server.requestTimeout = 15000;
  server.keepAliveTimeout = 5000;

  return server;
}

function openDashboardUrl(url) {
  if (process.platform === 'win32') {
    execFile('cmd', ['/c', 'start', '', url], { windowsHide: true }, () => {});
  } else if (process.platform === 'darwin') {
    execFile('open', [url], () => {});
  } else {
    execFile('xdg-open', [url], () => {});
  }
}

// Run directly when executed as main entry point
if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(__filename)) {
  const port = Number(process.env.PORT) || 3000;
  const host = process.env.HOST || '127.0.0.1';
  const viewerPort = Number(process.env.VIEWER_PORT) || 3001;
  const viewerHost = process.env.VIEWER_HOST || '127.0.0.1';
  const viewerDisabled = process.env.DISABLE_VIEWER === '1';

  const server = createMonitorServer({ viewerHost, viewerPort });

  server.on('error', (err) => {
    if (err && err.code === 'EADDRINUSE') {
      console.error(`Error: Port ${port} is already in use. Try running with PORT=3002 (e.g., set PORT=3002 && node server.mjs).`);
    } else {
      console.error(`Server error: ${err?.message || err}`);
    }
    process.exit(1);
  });

  server.listen(port, host, async () => {
    const displayHost = host === '0.0.0.0' ? 'localhost' : host;
    const dashboardUrl = `http://${displayHost}:${port}`;
    console.log('');
    console.log('========================================================');
    console.log('  HomeNet Monitor - Live ICMP Ping Agent Running');
    console.log(`  Admin URL     : ${dashboardUrl}`);
    if (!viewerDisabled) {
      try {
        const vCfg = await ensureViewerConfig(path.join(__dirname, 'viewer-config.json'));
        const viewerServer = createViewerServer({ rootDir: __dirname });
        viewerServer.on('error', (vErr) => {
          console.error(`  Viewer Server Error: ${vErr?.message || vErr}`);
        });
        viewerServer.listen(viewerPort, viewerHost, () => {
          const displayViewerHost = viewerHost === '0.0.0.0' ? 'localhost' : viewerHost;
          console.log(`  Read-Only Link: http://${displayViewerHost}:${viewerPort}/v/${vCfg.shareToken}`);
          console.log('  Press Ctrl+C to stop');
          console.log('========================================================');
          console.log('');
        });
      } catch (vErr) {
        console.error(`  Failed to start Read-Only Viewer: ${vErr?.message || vErr}`);
        console.log('========================================================');
      }
    } else {
      console.log('  Press Ctrl+C to stop');
      console.log('========================================================');
      console.log('');
    }
    if (process.argv.includes('--open') || process.env.OPEN_BROWSER === '1') {
      openDashboardUrl(dashboardUrl);
    }
  });
}
