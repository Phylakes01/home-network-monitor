import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs/promises';
import { createRequire } from 'node:module';
import {
  buildPingArgs,
  parsePingOutput,
  parseWindowsRouteTable,
  parseWindowsIpconfig,
  parseArpTable,
  isSameIpv4Subnet,
  selectPrimaryPcInterface,
  safeResolveStaticPath,
} from '../server-utils.mjs';
import { createMonitorServer, detectLocalNetworkInfo, pingHost } from '../server.mjs';
import { parseHuaweiLanUserDevInfo, parseHuaweiAssociatedDevices } from '../router1-sync.mjs';

const require = createRequire(import.meta.url);
const NL = require('../network-logic.js');

test('parsePingOutput handles Windows, Linux/macOS, unreachable, and general failure outputs', () => {
  // Windows normal reply
  const winOk = parsePingOutput(
    'Pinging 192.168.1.1 with 32 bytes of data:\r\nReply from 192.168.1.1: bytes=32 time=3ms TTL=64\r\n',
    '',
    0,
    'win32'
  );
  assert.equal(winOk.alive, true);
  assert.equal(winOk.latencyMs, 3);
  assert.equal(winOk.ttl, 64);

  // Windows sub-1ms reply
  const winFast = parsePingOutput('Reply from 127.0.0.1: bytes=32 time<1ms TTL=128', '', 0, 'win32');
  assert.equal(winFast.alive, true);
  assert.equal(winFast.latencyMs, 0.5);
  assert.equal(winFast.ttl, 128);

  // Windows Destination host unreachable (notoriously exits with code 0!)
  const winUnreach = parsePingOutput(
    'Reply from 192.168.1.50: Destination host unreachable.\r\nPackets: Sent = 1, Received = 1, Lost = 0 (0% loss)',
    '',
    0,
    'win32'
  );
  assert.equal(winUnreach.alive, false);
  assert.match(winUnreach.reason, /Destination host unreachable/i);

  // Windows General failure (sandboxes / disabled IP driver)
  const winGenFail = parsePingOutput('Unable to contact IP driver. General failure.', '', 0, 'win32');
  assert.equal(winGenFail.alive, false);
  assert.match(winGenFail.reason, /General failure/i);

  // Windows timeout
  const winTimeout = parsePingOutput('Request timed out.', '', 1, 'win32');
  assert.equal(winTimeout.alive, false);

  // Linux/macOS success
  const unixOk = parsePingOutput(
    '64 bytes from 1.1.1.1: icmp_seq=1 ttl=57 time=14.6 ms\n1 packets transmitted, 1 received, 0% packet loss',
    '',
    0,
    'linux'
  );
  assert.equal(unixOk.alive, true);
  assert.equal(unixOk.latencyMs, 14.6);
  assert.equal(unixOk.ttl, 57);

  // Non-English localized reply (e.g., German Windows)
  const deOk = parsePingOutput('Antwort von 192.168.1.1: Bytes=32 Zeit=4ms TTL=64', '', 0, 'win32');
  assert.equal(deOk.alive, true);
  assert.equal(deOk.latencyMs, 4);
  assert.equal(deOk.ttl, 64);

  const deFast = parsePingOutput('Antwort von 127.0.0.1: Bytes=32 Zeit<1ms TTL=128', '', 0, 'win32');
  assert.equal(deFast.alive, true);
  assert.equal(deFast.latencyMs, 0.5);
  assert.equal(deFast.ttl, 128);

  // Unknown host
  const notFound = parsePingOutput('Ping request could not find host nonexistent.invalid.', '', 1, 'win32');
  assert.equal(notFound.alive, false);
  assert.match(notFound.reason, /resolved/i);
});

test('buildPingArgs builds safe platform args and rejects injection', () => {
  assert.deepEqual(buildPingArgs('192.168.1.1', 'win32', 1200), ['-n', '1', '-w', '1200', '192.168.1.1']);
  assert.deepEqual(buildPingArgs('192.168.1.1', 'linux', 1500), ['-c', '1', '-W', '2', '192.168.1.1']);
  assert.deepEqual(buildPingArgs('192.168.1.1', 'darwin', 1500), ['-c', '1', '-W', '1500', '192.168.1.1']);
  assert.throws(() => buildPingArgs('192.168.1.1 & calc', 'win32'), /Invalid host/i);
});

test('parseWindowsRouteTable selects lowest-metric active default gateway', () => {
  const sample = `
IPv4 Route Table
===========================================================================
Active Routes:
Network Destination        Netmask          Gateway       Interface  Metric
          0.0.0.0          0.0.0.0    192.168.100.1     192.168.1.50     50
          0.0.0.0          0.0.0.0      192.168.1.1     192.168.1.25     20
===========================================================================
Persistent Routes:
  Network Address          Netmask  Gateway Address  Metric
          0.0.0.0          0.0.0.0       10.0.0.1        1
`;
  const best = parseWindowsRouteTable(sample);
  assert.deepEqual(best, {
    gatewayIp: '192.168.1.1',
    interfaceIp: '192.168.1.25',
    metric: 20,
  });

  assert.equal(parseWindowsRouteTable(''), null);
});

test('isSameIpv4Subnet and selectPrimaryPcInterface handle multi-IP NICs and ignore virtual adapters', () => {
  assert.equal(isSameIpv4Subnet('192.168.100.80', '192.168.100.1', '255.255.255.0'), true);
  assert.equal(isSameIpv4Subnet('192.168.1.50', '192.168.100.1', '255.255.255.0'), false);
  assert.equal(isSameIpv4Subnet('bad-ip', '192.168.100.1'), false);

  const selected = selectPrimaryPcInterface(
    [
      { name: 'Ethernet 3', address: '192.168.56.1', netmask: '255.255.255.0' },
      { name: 'Ethernet', address: '192.168.1.50', netmask: '255.255.255.0' },
      { name: 'Ethernet', address: '192.168.100.80', netmask: '255.255.255.0' },
    ],
    '192.168.100.1',
    '192.168.1.50'
  );
  assert.equal(selected.pcIp, '192.168.100.80');
  assert.equal(selected.adapterName, 'Ethernet');
  assert.deepEqual(selected.secondaryPcIps, ['192.168.1.50']);
});

test('parseWindowsIpconfig and parseArpTable extract gateway and unicast neighbors', () => {
  const ipconfigSample = `
Windows IP Configuration

Ethernet adapter Ethernet:

   Connection-specific DNS Suffix  . :
   IPv4 Address. . . . . . . . . . . : 192.168.1.50(Preferred)
   Subnet Mask . . . . . . . . . . . : 255.255.255.0
   IPv4 Address. . . . . . . . . . . : 192.168.100.80(Preferred)
   Subnet Mask . . . . . . . . . . . : 255.255.255.0
   Default Gateway . . . . . . . . . : 192.168.100.1

Ethernet adapter Ethernet 3:

   IPv4 Address. . . . . . . . . . . : 192.168.56.1(Preferred)
   Default Gateway . . . . . . . . . :
`;
  const parsedCfg = parseWindowsIpconfig(ipconfigSample);
  assert.ok(parsedCfg);
  assert.equal(parsedCfg.gatewayIp, '192.168.100.1');
  assert.deepEqual(parsedCfg.ipv4Addresses, ['192.168.1.50', '192.168.100.80']);

  const arpSample = `
Interface: 192.168.1.50 --- 0x6
  Internet Address      Physical Address      Type
  192.168.1.1           02-11-22-33-44-07     dynamic
  192.168.1.255         ff-ff-ff-ff-ff-ff     static
  192.168.100.1         02-11-22-33-44-01     dynamic
  192.168.100.100       02-11-22-33-44-02     dynamic
  224.0.0.22            01-00-5e-00-00-16     static
`;
  const neighbors = parseArpTable(arpSample);
  assert.deepEqual(
    neighbors.map((n) => n.ip),
    ['192.168.1.1', '192.168.100.1', '192.168.100.100']
  );
});

test('safeResolveStaticPath allows only whitelisted frontend files and blocks traversal', () => {
  const root = path.resolve('/fake/app');
  assert.equal(safeResolveStaticPath(root, '/'), path.join(root, 'index.html'));
  assert.equal(safeResolveStaticPath(root, '/styles.css'), path.join(root, 'styles.css'));
  assert.equal(safeResolveStaticPath(root, '/app.js'), path.join(root, 'app.js'));
  assert.equal(safeResolveStaticPath(root, '/server.mjs'), null);
  assert.equal(safeResolveStaticPath(root, '/network-config.json'), null);
  assert.equal(safeResolveStaticPath(root, '/router1-sync.json'), null);
  assert.equal(safeResolveStaticPath(root, '/viewer-config.json'), null);
  assert.equal(safeResolveStaticPath(root, '/../secret.txt'), null);
  assert.equal(safeResolveStaticPath(root, '/%2e%2e/etc/passwd'), null);
  assert.equal(safeResolveStaticPath(root, '/%E0%A4%A'), null);
});

test('HTTP server serves dashboard assets and handles API endpoints safely', async (t) => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'homenet-test-'));
  const configPath = path.join(tmpDir, 'network-config.json');

  const server = createMonitorServer({
    configPath,
    pingFn: async (host) => ({
      host,
      alive: host !== '192.168.1.99',
      latencyMs: host !== '192.168.1.99' ? 2.5 : null,
      ttl: host !== '192.168.1.99' ? 64 : null,
      reason: host !== '192.168.1.99' ? null : 'Request timed out',
      checkedAt: new Date().toISOString(),
      method: 'icmp',
    }),
    networkInfoFn: async () => ({
      hostname: 'TEST-PC',
      platform: 'win32',
      pcIp: '192.168.1.50',
      gatewayIp: '192.168.1.1',
      interfaces: [{ name: 'Ethernet', address: '192.168.1.50', netmask: '255.255.255.0' }],
    }),
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  // A private home pin stays separate from static assets and topology exports.
  const home = { lat: 14.58, lng: 120.98 };
  await fs.writeFile(path.join(tmpDir, 'home-location.json'), JSON.stringify(home));
  assert.equal((await fetch(baseUrl + '/home-location.json')).status, 404);
  assert.equal((await fetch(baseUrl + '/api/home-location')).status, 403);
  const pinResponse = await fetch(baseUrl + '/api/home-location', {
    method: 'POST', headers: { origin: baseUrl, 'content-type': 'application/json' }, body: '{}',
  });
  assert.deepEqual(await pinResponse.json(), { pin: home });

  // Static files
  const idxRes = await fetch(`${baseUrl}/`);
  assert.equal(idxRes.status, 200);
  assert.match(idxRes.headers.get('content-type'), /text\/html/);
  const html = await idxRes.text();
  assert.match(html, /HomeNet Monitor/);

  const cssRes = await fetch(`${baseUrl}/styles.css`);
  assert.equal(cssRes.status, 200);

  for (const asset of ['coverage.js', 'coverage.css', 'location-fix.js', 'vendor/leaflet/leaflet.js', 'vendor/leaflet/leaflet.css']) {
    assert.ok(html.includes('./' + asset));
    const res = await fetch(`${baseUrl}/${asset}`);
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type'), asset.endsWith('.css') ? /css/ : /javascript/);
    await res.arrayBuffer();
  }
  assert.equal((await fetch(`${baseUrl}/vendor/leaflet/other.js`)).status, 404);

  // Blocked server source file
  const secretRes = await fetch(`${baseUrl}/server.mjs`);
  assert.equal(secretRes.status, 404);

  // Health
  const healthRes = await fetch(`${baseUrl}/api/health`);
  assert.equal(healthRes.status, 200);
  const health = await healthRes.json();
  assert.equal(health.ok, true);
  assert.equal(health.mode, 'live-agent');

  // Network info
  const infoRes = await fetch(`${baseUrl}/api/network-info`);
  assert.equal(infoRes.status, 200);
  const info = await infoRes.json();
  assert.equal(info.pcIp, '192.168.1.50');
  assert.equal(info.gatewayIp, '192.168.1.1');

  // Single ping valid & invalid
  const pingOk = await fetch(`${baseUrl}/api/ping?host=192.168.1.1`);
  assert.equal(pingOk.status, 200);
  assert.equal((await pingOk.json()).alive, true);

  const pingBad = await fetch(`${baseUrl}/api/ping?host=${encodeURIComponent('192.168.1.1;whoami')}`);
  assert.equal(pingBad.status, 400);

  // Batch ping valid & invalid
  const batchOk = await fetch(`${baseUrl}/api/ping-batch`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ hosts: ['192.168.1.1', '192.168.1.99'] }),
  });
  assert.equal(batchOk.status, 200);
  const batchData = await batchOk.json();
  assert.equal(batchData.results['192.168.1.1'].alive, true);
  assert.equal(batchData.results['192.168.1.99'].alive, false);

  const batchBadHost = await fetch(`${baseUrl}/api/ping-batch`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ hosts: ['192.168.1.1', 'bad host!'] }),
  });
  assert.equal(batchBadHost.status, 400);

  const batchTooMany = await fetch(`${baseUrl}/api/ping-batch`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ hosts: Array.from({ length: 30 }, (_, i) => `192.168.1.${i + 1}`) }),
  });
  assert.equal(batchTooMany.status, 400);

  // Config persistence lifecycle
  const cfgInit = await (await fetch(`${baseUrl}/api/config`)).json();
  assert.equal(cfgInit.config, null);

  const customTopo = NL.createDefaultTopology();
  customTopo.nodes.find((n) => n.id === 'router-3').ip = '192.168.0.1';

  const saveRes = await fetch(`${baseUrl}/api/config`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ config: customTopo }),
  });
  assert.equal(saveRes.status, 200);

  const cfgSaved = await (await fetch(`${baseUrl}/api/config`)).json();
  assert.equal(cfgSaved.config.nodes.find((n) => n.id === 'router-3').ip, '192.168.0.1');

  const saveBad = await fetch(`${baseUrl}/api/config`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ config: { nodes: [], links: [] } }),
  });
  assert.equal(saveBad.status, 400);

  const delRes = await fetch(`${baseUrl}/api/config`, { method: 'DELETE' });
  assert.equal(delRes.status, 200);

  const cfgAfterDel = await (await fetch(`${baseUrl}/api/config`)).json();
  assert.equal(cfgAfterDel.config, null);
});

test('parseHuaweiLanUserDevInfo decodes escapes, deduplicates if/else entries, and attaches wifiMode', () => {
  const sample = `
function USERDevice(Domain,IpAddr,MacAddr,Port,IpType,DevType,DevStatus,PortType,time,HostName,IPv4Enable,IPv6Enable,DeviceFlag,UserDevAlias,UserDevName,LeaseTime)
{
  this.Domain = Domain;
}
var UserDevices = [
  new USERDevice("Dev1","192\\x2e168\\x2e100\\x2e4","02\\x3aaa\\x3abb\\x3acc\\x3add\\x3a01","SSID1","DHCP","phone","Online","WIFI","1920","Phone\\x2dAlpha","1","0","0","","","86400"),
  new USERDevice("Dev2","192\\x2e168\\x2e100\\x2e80","02\\x3a11\\x3a22\\x3a33\\x3a44\\x3a04","LAN3","DHCP","pc","Online","ETH","3600","PC","1","0","0","","","86400"),
  null
];
if (true) {
  UserDevices = new Array(
    new USERDevice("Dev1","192\\x2e168\\x2e100\\x2e4","02\\x3aaa\\x3abb\\x3acc\\x3add\\x3a01","SSID1","DHCP","phone","Online","WIFI","1920","Phone\\x2dAlpha","1","0","0","","","86400"),
    new USERDevice("Dev2","192\\x2e168\\x2e100\\x2e80","02\\x3a11\\x3a22\\x3a33\\x3a44\\x3a04","LAN3","DHCP","pc","Online","ETH","3600","PC","1","0","0","","","86400"),
    new USERDevice("Dev3","192\\x2e168\\x2e100\\x2e8","02\\x3a11\\x3a22\\x3a33\\x3a44\\x3a05","SSID5","DHCP","laptop","Offline","WIFI","0","WIN\\x2dWORKSTATION","1","0","0","","","86400"),
    null
  );
} else {
  UserDevices = new Array(
    new USERDevice("Dev1","192\\x2e168\\x2e100\\x2e4","02\\x3aaa\\x3abb\\x3acc\\x3add\\x3a01","SSID1","DHCP","phone","Online","WIFI","1920","Phone\\x2dAlpha","1","0","0","","","86400"),
    null
  );
}
function stWifiWorkingMode(Domain,WorkingMode,IPAddress,MacAddress) {
  this.Domain = Domain;
}
var WifiWorkingModeList = new Array(
  new stWifiWorkingMode("WiFiDev1","11ax","192\\x2e168\\x2e100\\x2e4","02\\x3aaa\\x3abb\\x3acc\\x3add\\x3a01"),
  null
);
`;

  const devices = parseHuaweiLanUserDevInfo(sample);
  assert.equal(Array.isArray(devices), true);
  assert.equal(devices.length, 3);

  const phone = devices.find((d) => d.mac === '02:aa:bb:cc:dd:01');
  assert.ok(phone);
  assert.equal(phone.ip, '192.168.100.4');
  assert.equal(phone.portType, 'WIFI');
  assert.equal(phone.wifiMode, '11ax');
  assert.equal(phone.online, true);

  const pc = devices.find((d) => d.mac === '02:11:22:33:44:04');
  assert.ok(pc);
  assert.equal(pc.portType, 'ETH');
  assert.equal(pc.wifiMode, '');

  const offlineLaptop = devices.find((d) => d.mac === '02:11:22:33:44:05');
  assert.ok(offlineLaptop);
  assert.equal(offlineLaptop.name, 'WIN-WORKSTATION');
  assert.equal(offlineLaptop.online, false);
});

test('parseHuaweiAssociatedDevices decodes negative RSSI, Rx/Tx Mbps, SNR, and MAC normalization', () => {
  const assocSample = `
function() {
  return new Array(
    new stAssociatedDevice("InternetGatewayDevice\\x2eLANDevice\\x2e1\\x2eWLANConfiguration\\x2e1\\x2eAssociatedDevice\\x2e1","02\\x3aAA\\x3aBB\\x3aCC\\x3aDD\\x3a01","2750","154","131","\\x2d48","\\x2d96","48","46","11ax","0","1","0","192\\x2e168\\x2e100\\x2e4","Phone\\x2dAlpha","2\\x2a2","1","1","1","0","0"),
    new stAssociatedDevice("InternetGatewayDevice\\x2eLANDevice\\x2e1\\x2eWLANConfiguration\\x2e5\\x2eAssociatedDevice\\x2e1","02\\x3aAA\\x3aBB\\x3aCC\\x3aDD\\x3a02","13273","6","175","\\x2d85","\\x2d89","4","9","11ac","0","1","0","192\\x2e168\\x2e100\\x2e5","Phone\\x2dBeta","1\\x2a1","1","1","1","1","0"),
    null
  );
}
`;
  const map = parseHuaweiAssociatedDevices(assocSample);
  assert.equal(map.size, 2);

  const phoneAlpha = map.get('02:aa:bb:cc:dd:01');
  assert.deepEqual(phoneAlpha, {
    rssi: -48,
    rxRate: 154,
    txRate: 131,
    snr: 48,
    workingMode: '11ax',
  });

  const phoneBeta = map.get('02:aa:bb:cc:dd:02');
  assert.deepEqual(phoneBeta, {
    rssi: -85,
    rxRate: 6,
    txRate: 175,
    snr: 4,
    workingMode: '11ac',
  });
});

test('HTTP server exposes /api/router1-sync/status and /devices with server-only configuration', async (t) => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'homenet-r1sync-test-'));
  const configPath = path.join(tmpDir, 'network-config.json');
  const router1SyncConfigPath = path.join(tmpDir, 'router1-sync.json');

  let fetchCount = 0;
  const server = createMonitorServer({
    configPath,
    router1SyncConfigPath,
    fetchRouter1DevicesFn: async (cfg) => {
      fetchCount += 1;
      return {
        ok: true,
        host: cfg.host,
        syncedAt: '2026-12-03T00:00:00.000Z',
        summary: { total: 1, online: 1, wifiTotal: 1, wifiOnline: 1, wiredTotal: 0, wiredOnline: 0 },
        devices: [
          {
            name: 'Phone-Alpha',
            ip: '192.168.100.4',
            mac: '02:aa:bb:cc:dd:01',
            port: 'SSID1',
            portType: 'WIFI',
            online: true,
            status: 'Online',
            wifiMode: '11ax',
          },
        ],
      };
    },
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  await fs.writeFile(router1SyncConfigPath, JSON.stringify({
    host: '192.168.100.1', username: 'test-admin', password: 'secret', autoSync: true
  }));
  const config = await fetch(baseUrl + '/api/router1-sync/config', { method: 'POST' });
  assert.equal(config.status, 405);

  const statusPayload = await (await fetch(`${baseUrl}/api/router1-sync/status`)).json();
  assert.equal(statusPayload.configured, true);
  assert.equal(statusPayload.host, '192.168.100.1');
  assert.equal('username' in statusPayload, false);
  assert.equal('password' in statusPayload, false, 'Password must never be returned by /status');

  const devRes = await fetch(`${baseUrl}/api/router1-sync/devices`);
  assert.equal(devRes.status, 200);
  const devPayload = await devRes.json();
  assert.equal(devPayload.host, '192.168.100.1');
  assert.equal(devPayload.devices.length, 1);
  assert.equal(devPayload.devices[0].name, 'Phone-Alpha');
  assert.equal(fetchCount, 1);
});

test('real detectLocalNetworkInfo and pingHost return structured results without throwing', async () => {
  const info = await detectLocalNetworkInfo();
  assert.equal(typeof info.hostname, 'string');
  assert.equal(typeof info.platform, 'string');
  assert.ok(Array.isArray(info.interfaces));
  if (info.gatewayIp !== null) {
    assert.equal(NL.isValidHost(info.gatewayIp), true);
  }

  // Real ping call to loopback: even if sandbox restricts ICMP driver, must return structured object cleanly
  const res = await pingHost('127.0.0.1', 1000);
  assert.equal(res.host, '127.0.0.1');
  assert.equal(typeof res.alive, 'boolean');
  assert.equal(res.method, 'icmp');
  assert.equal(typeof res.checkedAt, 'string');

  // Invalid host still rejects before spawning process
  await assert.rejects(() => pingHost('127.0.0.1; echo hacked'), /Invalid host/i);
});

test('Router 1 failures preserve only the last successful timestamp and data across restarts', async t => {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'monitor-stale-'));
  const file = path.join(folder, 'router1-sync.json');
  const saveConfig = host => fs.writeFile(file, JSON.stringify({ host, username: 'test-account', password: 'example-test-only' }));
  await saveConfig('192.0.2.1');
  let online = true;
  const servers = [];
  const stamp = '2026-05-01T08:00:00Z';
  async function launch() {
    const server = createMonitorServer({ router1SyncConfigPath: file, fetchRouter1DevicesFn: async () => {
      if (!online) throw new Error('example-test-only');
      return { syncedAt: stamp, devices: [{ online: true, name: 'Sample device', ip: '192.0.2.12' }] };
    } });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    servers.push(server);
    const origin = 'http://127.0.0.1:' + server.address().port;
    return (url = '/api/router1-sync/devices?force=1') => fetch(origin + url);
  }
  t.after(async () => {
    for (const server of servers) await new Promise(resolve => server.close(resolve));
    await fs.rm(folder, { recursive: true, force: true });
  });
  const first = await launch();
  const live = await (await first()).json();
  assert.ok(live.ok);
  online = false;
  for (const request of [first, await launch()]) {
    const stale = await (await request()).json();
    assert.equal(stale.stale, true);
    assert.equal(stale.syncedAt, stamp);
    assert.deepEqual(stale.devices, live.devices);
    assert.doesNotMatch(JSON.stringify(stale), /example-test-only|test-account/);
    assert.doesNotMatch(await (await request('/api/router1-sync/status')).text(), /example-test-only|test-account/);
    assert.equal((await request('/router1-snapshot.json')).status, 404);
  }
  await saveConfig('192.0.2.2');
  assert.equal((await first()).status, 502);
  online = true;
  assert.ok((await (await first()).json()).ok);
});
