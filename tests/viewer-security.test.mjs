import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { createMonitorServer, createViewerServer } from '../server.mjs';
import {
  VIEWER_SECURITY_HEADERS,
  sanitizeSnapshotForViewer,
  createRateLimiter,
  timingSafeTokenEqual,
} from '../viewer-security.mjs';

const require = createRequire(import.meta.url);
const NL = require('../network-logic.js');

test('sanitizeSnapshotForViewer strips all private IPs, MACs, personal hostnames, and notes', () => {
  const topo = NL.createDefaultTopology();
  const { topology: withPhone } = NL.addWirelessDeviceToRouter(topo, 'router-1', {
    name: 'Phone-Alpha',
    ip: '192.168.100.4',
    mac: '02:aa:bb:cc:dd:01',
    type: 'phone',
    icon: 'phone',
    notes: 'Secret admin note http://192.168.100.1/',
  });

  const merged = NL.mergeRouter1SyncedDevices(withPhone, [
    {
      name: 'Phone-Beta',
      ip: '192.168.100.5',
      mac: '02:aa:bb:cc:dd:02',
      port: 'SSID5',
      portType: 'WIFI',
      wifiMode: '11ac',
      online: true,
    },
    {
      name: 'WIN-WORKSTATION',
      ip: '192.168.100.8',
      mac: '02:aa:bb:cc:dd:03',
      port: 'SSID5',
      portType: 'WIFI',
      wifiMode: '',
      online: false,
    },
  ]);

  merged.iconOverrides = {
    'mac:02:aa:bb:cc:dd:01': 'phone',
    'ip:192.168.100.5': 'phone',
  };

  const telemetryByNodeId = {
    internet: { host: '1.1.1.1', alive: true, latencyMs: 6.2, ttl: 57, checkedAt: '2026-12-03T00:00:00Z', method: 'icmp' },
    'router-1': { host: '192.168.100.1', alive: true, latencyMs: 0.5, ttl: 64, checkedAt: '2026-12-03T00:00:00Z' },
  };

  const sanitized = sanitizeSnapshotForViewer({
    topology: merged,
    telemetryByNodeId,
    syncedDevices: [
      { name: 'Phone-Alpha', ip: '192.168.100.4', mac: '02:aa:bb:cc:dd:01', port: 'SSID1', portType: 'WIFI', wifiMode: '11ax', online: true },
      { name: 'Phone-Beta', ip: '192.168.100.5', mac: '02:aa:bb:cc:dd:02', port: 'SSID5', portType: 'WIFI', wifiMode: '11ac', online: true },
      { name: 'WIN-WORKSTATION', ip: '192.168.100.8', mac: '02:aa:bb:cc:dd:03', port: 'SSID5', portType: 'WIFI', online: false },
    ],
  });

  const serialized = JSON.stringify(sanitized);
  for (const forbidden of [
    '192.168.',
    '1.1.1.1',
    '02:aa:bb',
    '02:11:22',
    'Phone-Alpha',
    'Phone-Beta',
    'WIN-WORKSTATION',
    'Secret admin note',
    'SSID1',
    'SSID5',
    'test-admin',
  ]) {
    assert.equal(serialized.includes(forbidden), false, `Sanitized payload leaked forbidden string: ${forbidden}`);
  }

  assert.equal(sanitized.mode, 'viewer-readonly');
  assert.deepEqual(sanitized.topology.iconOverrides, {});
  assert.equal(sanitized.telemetry['router-1'].latencyMs, 0.5);
  assert.equal('host' in sanitized.telemetry['router-1'], false);
  assert.equal(sanitized.syncedClients.length, 2, 'Only online clients shown, anonymized');
  assert.equal(sanitized.syncedClients[0].ip, 'Protected');
  assert.equal(sanitized.syncedClients[0].mac, 'Hidden');
});

test('Public Read-Only Viewer server enforces stealth token auth, anti-write blocks, security headers, caching, and token revocation', async (t) => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'homenet-viewer-test-'));
  const configPath = path.join(tmpDir, 'network-config.json');
  const router1SyncConfigPath = path.join(tmpDir, 'router1-sync.json');
  const viewerConfigPath = path.join(tmpDir, 'viewer-config.json');

  await fs.writeFile(
    router1SyncConfigPath,
    JSON.stringify({ host: '192.168.100.1', username: 'test-admin', password: 'test-password', autoSync: true }),
    'utf8'
  );

  let pingCalls = 0;
  let syncCalls = 0;
  const mockPing = async (host) => {
    pingCalls += 1;
    return { host, alive: true, latencyMs: 3.1, ttl: 64, checkedAt: new Date().toISOString() };
  };
  const mockSync = async () => {
    syncCalls += 1;
    return {
      ok: true,
      host: '192.168.100.1',
      syncedAt: '2026-12-03T00:00:00.000Z',
      devices: [
        { name: 'Phone-Alpha', ip: '192.168.100.4', mac: '02:aa:bb:cc:dd:01', port: 'SSID1', portType: 'WIFI', wifiMode: '11ax', online: true },
      ],
    };
  };

  const adminServer = createMonitorServer({
    configPath,
    router1SyncConfigPath,
    viewerConfigPath,
    viewerPort: 3001,
    pingFn: mockPing,
    fetchRouter1DevicesFn: mockSync,
  });

  const viewerServer = createViewerServer({
    configPath,
    router1SyncConfigPath,
    viewerConfigPath,
    pingFn: mockPing,
    fetchRouter1DevicesFn: mockSync,
    snapshotTtlMs: 10000,
    rateLimitMax: 20,
    rateLimitWindowMs: 60000,
  });

  await new Promise((resolve) => adminServer.listen(0, '127.0.0.1', resolve));
  await new Promise((resolve) => viewerServer.listen(0, '127.0.0.1', resolve));

  const adminBase = `http://127.0.0.1:${adminServer.address().port}`;
  const viewerBase = `http://127.0.0.1:${viewerServer.address().port}`;

  t.after(async () => {
    await Promise.all([
      new Promise((resolve) => adminServer.close(resolve)),
      new Promise((resolve) => viewerServer.close(resolve)),
    ]);
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  // 1. Fetch initial token from Admin API
  const infoRes = await fetch(`${adminBase}/api/viewer/info`);
  assert.equal(infoRes.status, 200);
  const info = await infoRes.json();
  assert.match(info.sharePath, /^\/v\/[A-Za-z0-9_-]{20,}$/);

  // 2. Unauthenticated requests return 404 (stealth) with full security headers
  for (const probePath of ['/', '/api/health', '/api/viewer/snapshot', '/v/invalid-token-attempt', '/viewer-config.json', '/router1-sync.json', '/server.mjs']) {
    const r = await fetch(`${viewerBase}${probePath}`, { redirect: 'manual' });
    assert.equal(r.status, 404, `Expected 404 for unauthenticated ${probePath}`);
    assert.equal(r.headers.get('x-frame-options'), 'DENY');
    assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(r.headers.get('x-robots-tag'), VIEWER_SECURITY_HEADERS['X-Robots-Tag']);
    assert.ok(r.headers.get('content-security-policy')?.includes("script-src 'self'"));
  }

  // 3. Write methods blocked (405 Method Not Allowed)
  for (const method of ['POST', 'PUT', 'DELETE', 'PATCH']) {
    const r = await fetch(`${viewerBase}/api/config`, { method });
    assert.equal(r.status, 405, `Expected 405 for ${method}`);
  }

  // 4. Oversized URI blocked (414)
  const longRes = await fetch(`${viewerBase}/${'a'.repeat(600)}`);
  assert.equal(longRes.status, 414);

  // 5. Exchange valid /v/<token> for HttpOnly session cookie
  const authRes = await fetch(`${viewerBase}${info.sharePath}`, { redirect: 'manual' });
  assert.equal(authRes.status, 302);
  assert.equal(authRes.headers.get('location'), '/');
  const setCookie = authRes.headers.get('set-cookie') || '';
  assert.match(setCookie, /viewer_session=[^;]+/);
  assert.match(setCookie, /HttpOnly/i);
  assert.match(setCookie, /SameSite=Lax/i);
  const cookiePair = setCookie.split(';')[0];

  // 6. Authenticated snapshot & assets work, admin APIs still 404, zero private IP/MAC leaks
  const healthRes = await fetch(`${viewerBase}/api/health`, { headers: { Cookie: cookiePair } });
  assert.equal(healthRes.status, 200);
  assert.deepEqual(await healthRes.json(), { ok: true, mode: 'viewer-readonly' });

  const idxRes = await fetch(`${viewerBase}/`, { headers: { Cookie: cookiePair } });
  assert.equal(idxRes.status, 200);

  for (const forbiddenEndpoint of ['/api/config', '/api/ping?host=127.0.0.1', '/api/network-info', '/api/router1-sync/devices', '/api/viewer/info', '/viewer-config.json']) {
    const r = await fetch(`${viewerBase}${forbiddenEndpoint}`, { headers: { Cookie: cookiePair } });
    assert.equal(r.status, 404, `Viewer must block ${forbiddenEndpoint}`);
  }

  const [snapRes1, snapRes2] = await Promise.all([
    fetch(`${viewerBase}/api/viewer/snapshot`, { headers: { Cookie: cookiePair } }),
    fetch(`${viewerBase}/api/viewer/snapshot`, { headers: { Cookie: cookiePair } }),
  ]);
  assert.equal(snapRes1.status, 200);
  assert.equal(snapRes2.status, 200);
  assert.equal(syncCalls, 1, 'Snapshot cache/in-flight deduplication must prevent router flooding');
  const pingCountFirstCall = pingCalls;
  assert.ok(pingCountFirstCall > 0);

  const snapText = await snapRes1.text();
  assert.equal(snapText.includes('192.168.'), false);
  assert.equal(snapText.includes('02:aa:bb'), false);
  assert.equal(snapText.includes('Phone-Alpha'), false);
  assert.equal(snapText.includes('test-admin'), false);

  // 7. Revoking/rotating token invalidates both the old link AND the old session cookie immediately
  const rotateRes = await fetch(`${adminBase}/api/viewer/rotate-token`, { method: 'POST' });
  assert.equal(rotateRes.status, 200);
  const rotated = await rotateRes.json();
  assert.notEqual(rotated.sharePath, info.sharePath);

  const oldCookieRes = await fetch(`${viewerBase}/api/viewer/snapshot`, { headers: { Cookie: cookiePair } });
  assert.equal(oldCookieRes.status, 404, 'Old session cookie must fail immediately after token rotation');

  const oldLinkRes = await fetch(`${viewerBase}${info.sharePath}`, { redirect: 'manual' });
  assert.equal(oldLinkRes.status, 404, 'Old share URL must fail immediately after token rotation');
});

test('createRateLimiter & timingSafeTokenEqual protect against floods and timing side-channels', () => {
  assert.equal(timingSafeTokenEqual('abc123', 'abc123'), true);
  assert.equal(timingSafeTokenEqual('abc123', 'abc124'), false);
  assert.equal(timingSafeTokenEqual('abc', 'abcd'), false);
  assert.equal(timingSafeTokenEqual('', ''), false);

  const limiter = createRateLimiter({ windowMs: 10000, maxRequests: 3, maxTrackedIps: 5 });
  assert.equal(limiter.check('1.2.3.4', 1000).allowed, true);
  assert.equal(limiter.check('1.2.3.4', 2000).allowed, true);
  assert.equal(limiter.check('1.2.3.4', 3000).allowed, true);
  const blocked = limiter.check('1.2.3.4', 4000);
  assert.equal(blocked.allowed, false);
  assert.ok(blocked.retryAfterSec >= 1);
  // Resets after window expires
  assert.equal(limiter.check('1.2.3.4', 12000).allowed, true);
});

test('sanitizeSnapshotForViewer labels Router 3 as Wired AP when apMode is active with WDS off', () => {
  const wiredTopo = NL.createWiredApTopology();
  const sanitized = sanitizeSnapshotForViewer({
    topology: wiredTopo,
    telemetryByNodeId: {
      'router-1': { alive: true, latencyMs: 1 },
      'router-2': { alive: true, latencyMs: 1 },
      'router-3': { alive: true, latencyMs: 2 },
    },
    syncedDevices: [],
  });
  const r3 = sanitized.topology.nodes.find((n) => n.id === 'router-3');
  assert.equal(r3?.publicSubtitle, 'Wired AP');
  const serialized = JSON.stringify(sanitized);
  assert.equal(serialized.includes('192.168.'), false);
  assert.equal(serialized.includes('02:11:22'), false);
});

test('sanitizeSnapshotForViewer classifies phones roamed to Router 3 accurately with zero private leaks', () => {
  const baseTopo = NL.createWiredApTopology();
  const syncedDevices = [
    {
      name: 'Phone-Alpha',
      hostName: 'Phone-Alpha',
      devType: 'android-dhcp-15',
      ip: '192.168.100.4',
      mac: '02:aa:bb:cc:dd:01',
      portType: 'ETH',
      port: 'LAN1',
      online: true,
    },
  ];
  const mergedTopo = NL.mergeRouter1SyncedDevices(baseTopo, syncedDevices, { includeOffline: false });
  const sanitized = sanitizeSnapshotForViewer({
    topology: mergedTopo,
    telemetryByNodeId: {
      'router-1': { alive: true, latencyMs: 1 },
      'router-2': { alive: true, latencyMs: 1 },
      'router-3': { alive: true, latencyMs: 1 },
    },
    syncedDevices,
  });

  const phoneNode = sanitized.topology.nodes.find((n) => n.roamedToRouter3);
  assert.ok(phoneNode, 'Expected roamed phone node in sanitized topology');
  assert.equal(phoneNode.parentRouterId, 'router-3');
  assert.equal(phoneNode.publicSubtitle, 'Router 3 Wi-Fi (Roamed)');

  const phoneLink = sanitized.topology.links.find((l) => l.to === phoneNode.id);
  assert.equal(phoneLink?.from, 'router-3');
  assert.equal(phoneLink?.kind, 'wifi');
  assert.equal(phoneLink?.label, 'R3 Wi-Fi · Roamed');

  assert.equal(sanitized.syncedClients.length, 1);
  assert.equal(sanitized.syncedClients[0].portType, 'WIFI');
  assert.equal(sanitized.syncedClients[0].port, 'Router 3 Wi-Fi (Roamed)');
  assert.equal(sanitized.syncedClients[0].roamedToRouter3, true);
  assert.equal(sanitized.summary.wifiOnline, 1);
  assert.equal(sanitized.summary.wiredOnline, 0);

  const serialized = JSON.stringify(sanitized);
  assert.equal(serialized.includes('192.168.'), false);
  assert.equal(serialized.includes('02:aa:bb'), false);
  assert.equal(serialized.includes('Phone-Alpha'), false);
});
