import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const require = createRequire(import.meta.url);
const NL = require('../network-logic.js');

test('default topology matches exact 3-router user wiring', () => {
  const topo = NL.createDefaultTopology();
  const validation = NL.validateTopology(topo);
  assert.equal(validation.valid, true, `Validation errors: ${validation.errors.join(', ')}`);

  const r1 = topo.nodes.find((n) => n.id === 'router-1');
  const r2 = topo.nodes.find((n) => n.id === 'router-2');
  const r3 = topo.nodes.find((n) => n.id === 'router-3');
  const tvPlus = topo.nodes.find((n) => n.id === 'tv-plus');
  const pc = topo.nodes.find((n) => n.id === 'pc');

  assert.ok(r1 && r2 && r3 && tvPlus && pc);
  assert.equal(r1.ip, '192.168.100.1');
  assert.equal(tvPlus.ip, '192.168.100.2');
  assert.equal(r2.ip, '192.168.1.2');
  assert.equal(r3.ip, '192.168.1.1');
  assert.equal(pc.ip, '192.168.100.80');
  assert.deepEqual(pc.secondaryIps, ['192.168.1.50']);

  // Router 1: LAN 1 -> Router 2, LAN 2 -> TV Plus, LAN 3 & 4 -> Blank
  assert.equal(r1.ports.find((p) => p.id === 'lan1').connectedTo, 'router-2');
  assert.equal(r1.ports.find((p) => p.id === 'lan2').connectedTo, 'tv-plus');
  assert.equal(r1.ports.find((p) => p.id === 'lan3').connectedTo, null);
  assert.equal(r1.ports.find((p) => p.id === 'lan4').connectedTo, null);

  // Router 2: LAN 1 -> Router 1, LAN 2 -> PC, LAN 3 -> Router 3, LAN 4 -> Blank
  assert.equal(r2.ports.find((p) => p.id === 'lan1').connectedTo, 'router-1');
  assert.equal(r2.ports.find((p) => p.id === 'lan2').connectedTo, 'pc');
  assert.equal(r2.ports.find((p) => p.id === 'lan3').connectedTo, 'router-3');
  assert.equal(r2.ports.find((p) => p.id === 'lan4').connectedTo, null);

  // Router 3: LAN 1 (WAN combo) -> Router 2, LAN 2/3/4 -> Blank
  const r3Uplink = r3.ports.find((p) => p.id === 'lan1-wan');
  assert.equal(r3Uplink.connectedTo, 'router-2');
  assert.equal(r3Uplink.role, 'wan-combo');
  assert.equal(r3Uplink.sublabel, 'WAN');
  assert.equal(r3.ports.find((p) => p.id === 'lan2').connectedTo, null);
  assert.equal(r3.ports.find((p) => p.id === 'lan3').connectedTo, null);
  assert.equal(r3.ports.find((p) => p.id === 'lan4').connectedTo, null);

  // Port utilization: 12 total LAN ports, 6 used, 6 free
  const summary = NL.computePortSummary(topo);
  assert.equal(summary.totalLan, 12);
  assert.equal(summary.usedLan, 6);
  assert.equal(summary.freeLan, 6);
});

test('isValidHost accepts valid IPs/hostnames and rejects injection or malformed strings', () => {
  const valid = ['192.168.1.1', '1.1.1.1', '127.0.0.1', '0.0.0.0', '255.255.255.255', '::1', 'router.local', 'my-pc-01'];
  for (const h of valid) {
    assert.equal(NL.isValidHost(h), true, `Expected valid host: ${h}`);
  }

  const invalid = [
    '',
    '   ',
    null,
    123,
    '999.1.1.1',
    '192.168.01.1',
    '192.168.1',
    '127.0.0.1; calc.exe',
    '1.1.1.1 && whoami',
    '1.1.1.1 | dir',
    '$(id)',
    '-n 100 1.1.1.1',
    'host name',
    'bad_host_underscore',
    'a'.repeat(260),
  ];
  for (const h of invalid) {
    assert.equal(NL.isValidHost(h), false, `Expected invalid host: ${String(h)}`);
  }
});

test('computeDownstreamImpact accurately calculates cascade blast radius', () => {
  const topo = NL.createDefaultTopology();

  // Router 1 fails -> all local downstream nodes affected
  const r1Impact = NL.computeDownstreamImpact(topo, 'router-1');
  assert.equal(r1Impact.scope, 'cascade');
  assert.deepEqual([...r1Impact.affectedIds].sort(), ['pc', 'router-2', 'router-3', 'tv-plus']);
  assert.deepEqual(r1Impact.unaffectedIds, ['internet']);

  // Router 2 fails while Router 3 WDS Bridging to Router 1 is ON -> PC is impacted, Router 3 stays reachable via WDS
  const r2ImpactWithWds = NL.computeDownstreamImpact(topo, 'router-2');
  assert.equal(r2ImpactWithWds.scope, 'cascade');
  assert.deepEqual([...r2ImpactWithWds.affectedIds].sort(), ['pc']);
  assert.deepEqual([...r2ImpactWithWds.unaffectedIds].sort(), ['internet', 'router-1', 'router-3', 'tv-plus']);

  // Router 2 fails with WDS Bridging OFF -> both PC and Router 3 are impacted
  const noWdsTopo = NL.createDefaultTopology();
  noWdsTopo.nodes.find((n) => n.id === 'router-3').wdsBridging.enabled = false;
  const r2ImpactNoWds = NL.computeDownstreamImpact(noWdsTopo, 'router-2');
  assert.equal(r2ImpactNoWds.scope, 'cascade');
  assert.deepEqual([...r2ImpactNoWds.affectedIds].sort(), ['pc', 'router-3']);
  assert.deepEqual([...r2ImpactNoWds.unaffectedIds].sort(), ['internet', 'router-1', 'tv-plus']);

  // Router 3 fails -> no wired children initially
  const r3Impact = NL.computeDownstreamImpact(topo, 'router-3');
  assert.equal(r3Impact.scope, 'isolated');
  assert.deepEqual(r3Impact.affectedIds, []);

  // Internet fails -> wan-outage affecting all local devices
  const wanImpact = NL.computeDownstreamImpact(topo, 'internet');
  assert.equal(wanImpact.scope, 'wan-outage');
  assert.equal(wanImpact.affectedIds.length, 5);

  // Unknown node -> safe no-op
  const unknown = NL.computeDownstreamImpact(topo, 'does-not-exist');
  assert.equal(unknown.scope, 'none');
  assert.deepEqual(unknown.affectedIds, []);
});

test('adding and removing custom devices on blank ports updates topology, ports, and impact', () => {
  const topo = NL.createDefaultTopology();

  const { topology: updated, newNode } = NL.addDeviceToPort(topo, 'router-3', 'lan2', {
    name: 'Bedroom Smart TV',
    type: 'media',
    ip: '192.168.0.55',
    notes: 'Plugged into Router 3 LAN 2',
  });

  assert.equal(NL.validateTopology(updated).valid, true);
  assert.equal(NL.computePortSummary(updated).usedLan, 7);
  assert.equal(NL.computePortSummary(updated).freeLan, 5);

  // Now Router 3 failure impacts the newly wired device!
  const r3Impact = NL.computeDownstreamImpact(updated, 'router-3');
  assert.equal(r3Impact.scope, 'cascade');
  assert.deepEqual(r3Impact.affectedIds, [newNode.id]);

  // Cannot double-occupy the same port
  assert.throws(() => NL.addDeviceToPort(updated, 'router-3', 'lan2', { name: 'Another Device' }), /already occupied/i);

  // Rejects invalid IP or empty name
  assert.throws(() => NL.addDeviceToPort(updated, 'router-1', 'lan3', { name: '' }), /required/i);
  assert.throws(() => NL.addDeviceToPort(updated, 'router-1', 'lan3', { name: 'Cam', ip: '999.9.9.9' }), /Invalid IP/i);

  // Cannot unplug core wiring port
  assert.throws(() => NL.removeDeviceFromPort(updated, 'router-1', 'lan1'), /cannot be unplugged/i);

  // Unplugging custom device restores blank port cleanly
  const restored = NL.removeDeviceFromPort(updated, 'router-3', 'lan2');
  assert.equal(NL.computePortSummary(restored).usedLan, 6);
  assert.equal(restored.nodes.some((n) => n.id === newNode.id), false);
  assert.equal(restored.links.some((l) => l.to === newNode.id), false);
});

test('evaluateWiringDiagnostics detects Router 3 WAN-combo, LAN-to-LAN, and duplicate IPs', () => {
  const topo = NL.createDefaultTopology();
  const findings = NL.evaluateWiringDiagnostics(topo);

  assert.ok(findings.some((f) => f.id.includes('wan-combo-router-3') && f.severity === 'warning'));
  assert.ok(findings.some((f) => f.id.includes('lan-to-lan-link-r1-r2') && f.severity === 'info'));
  assert.ok(findings.some((f) => f.id === 'cross-subnet-link-r1-r2' && f.severity === 'info'));
  assert.equal(findings.some((f) => f.id === 'unconfigured-ips'), false);

  // Clear Router 2 IP => missing IP / active DHCP & unconfigured-ips trigger
  topo.nodes.find((n) => n.id === 'router-2').ip = '';
  const missingR2Findings = NL.evaluateWiringDiagnostics(topo);
  assert.ok(missingR2Findings.some((f) => f.id === 'router-2-missing-ip-dhcp' && f.severity === 'warning'));
  assert.ok(missingR2Findings.some((f) => f.id === 'unconfigured-ips'));

  // Force duplicate IP
  topo.nodes.find((n) => n.id === 'router-2').ip = '192.168.100.1';
  const dupFindings = NL.evaluateWiringDiagnostics(topo);
  assert.ok(dupFindings.some((f) => f.id === 'dup-ip-192.168.100.1' && f.severity === 'warning'));
});

test('calculateDeviceStats and classifyLatency handle edge cases', () => {
  assert.equal(NL.classifyLatency(null, null, false), 'unconfigured');
  assert.equal(NL.classifyLatency(null, null, true), 'unknown');
  assert.equal(NL.classifyLatency(null, false, true), 'offline');
  assert.equal(NL.classifyLatency(12, true, true, 50), 'online');
  assert.equal(NL.classifyLatency(75, true, true, 50), 'degraded');

  const empty = NL.calculateDeviceStats([]);
  assert.equal(empty.samples, 0);
  assert.equal(empty.avgMs, null);

  const mixed = NL.calculateDeviceStats([
    { alive: true, latencyMs: 10 },
    { alive: true, latencyMs: 20 },
    { alive: false, latencyMs: null },
    { alive: true, latencyMs: 15 },
  ]);
  assert.equal(mixed.samples, 4);
  assert.equal(mixed.onlineCount, 3);
  assert.equal(mixed.packetLossPct, 25);
  assert.equal(mixed.avgMs, 15);
  assert.equal(mixed.minMs, 10);
  assert.equal(mixed.maxMs, 20);
  assert.equal(mixed.jitterMs, 7.5);
});

test('validateTopology rejects broken configurations', () => {
  assert.equal(NL.validateTopology(null).valid, false);
  assert.equal(NL.validateTopology({ nodes: [], links: [] }).valid, false);

  const badLink = NL.createDefaultTopology();
  badLink.links.push({ id: 'bad', from: 'router-1', to: 'ghost-node' });
  assert.equal(NL.validateTopology(badLink).valid, false);

  const badIp = NL.createDefaultTopology();
  badIp.nodes[0].ip = '1.1.1.1; rm -rf /';
  assert.equal(NL.validateTopology(badIp).valid, false);
});

test('computeTopologyLayout keeps all nodes inside bounds with zero bounding-box overlap on both compact default and all-6-filled layouts', () => {
  const checkLayoutBounds = (targetTopo, label) => {
    const layout = NL.computeTopologyLayout(targetTopo);
    const boxes = targetTopo.nodes.map((n) => {
      const pos = layout.positions[n.id];
      assert.ok(pos, `[${label}] Missing layout position for ${n.id}`);
      const left = pos.x - layout.cardW / 2;
      const right = pos.x + layout.cardW / 2;
      const top = pos.y - layout.cardH / 2;
      const bottom = pos.y + layout.cardH / 2;
      assert.ok(left >= 0 && right <= layout.width, `[${label}] Node ${n.id} clipped horizontally: [${left}, ${right}] vs ${layout.width}`);
      assert.ok(top >= 0 && bottom <= layout.height, `[${label}] Node ${n.id} clipped vertically: [${top}, ${bottom}] vs ${layout.height}`);
      return { id: n.id, left, right, top, bottom };
    });

    for (let i = 0; i < boxes.length; i++) {
      for (let j = i + 1; j < boxes.length; j++) {
        const a = boxes[i];
        const b = boxes[j];
        const overlaps = !(a.right <= b.left || b.right <= a.left || a.bottom <= b.top || b.bottom <= a.top);
        assert.equal(overlaps, false, `[${label}] Layout overlap detected between ${a.id} and ${b.id}`);
      }
    }
    return layout;
  };

  let topo = NL.createDefaultTopology();
  const compact = checkLayoutBounds(topo, 'compact-default');
  assert.equal(compact.width, 940);
  assert.equal(compact.height, 700);

  const additions = [
    ['router-1', 'lan3', 'CCTV NVR'],
    ['router-1', 'lan4', 'NAS Server'],
    ['router-2', 'lan4', 'Work Laptop'],
    ['router-3', 'lan2', 'Smart TV'],
    ['router-3', 'lan3', 'PS5'],
    ['router-3', 'lan4', 'Printer'],
  ];

  for (const [routerId, portId, name] of additions) {
    topo = NL.addDeviceToPort(topo, routerId, portId, { name }).topology;
  }

  assert.equal(NL.computePortSummary(topo).freeLan, 0);
  checkLayoutBounds(topo, 'all-6-filled');
});

test('all DOM element IDs referenced in app.js and coverage.js exist in index.html', () => {
  const html = fs.readFileSync(path.join(rootDir, 'index.html'), 'utf8');
  const js = ['app.js', 'coverage.js'].map(file => fs.readFileSync(path.join(rootDir, file), 'utf8')).join('\n');

  const htmlIds = new Set([...html.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]));
  const jsRefs = [...new Set([...js.matchAll(/\$\('([^']+)'\)/g)].map((m) => m[1]))];

  assert.ok(jsRefs.length > 20, 'Expected the dashboard scripts to reference DOM IDs');
  const missing = jsRefs.filter((id) => !htmlIds.has(id));
  assert.deepEqual(missing, [], `Missing DOM IDs in index.html: ${missing.join(', ')}`);
});

test('evaluateWiringDiagnostics flags Router 3 WDS + wired WAN conflict and updates when WDS is toggled off or unplugged', () => {
  const topo = NL.createDefaultTopology();
  const r3 = topo.nodes.find((n) => n.id === 'router-3');
  assert.equal(r3.wdsBridging?.enabled, true);

  // Default state: WDS ON + wired LAN 3 -> WAN combo cable => warning for WDS wired conflict
  const defaultFindings = NL.evaluateWiringDiagnostics(topo);
  const wdsConflict = defaultFindings.find((f) => f.id === 'wds-wired-conflict-router-3');
  assert.ok(wdsConflict, 'Expected wds-wired-conflict-router-3 finding by default');
  assert.equal(wdsConflict.severity, 'warning');
  assert.match(wdsConflict.detail, /Layer-2/i);

  // Turn WDS OFF (clean wired AP mode) => WDS warning clears
  r3.wdsBridging.enabled = false;
  const apFindings = NL.evaluateWiringDiagnostics(topo);
  assert.equal(
    apFindings.some((f) => f.id.startsWith('wds-')),
    false,
    'WDS diagnostics should clear when WDS is turned off'
  );

  // Pure wireless WDS (cable unplugged) => info finding instead of loop warning
  r3.wdsBridging.enabled = true;
  r3.ports.find((p) => p.id === 'lan1-wan').connectedTo = null;
  const wirelessOnly = NL.evaluateWiringDiagnostics(topo);
  assert.equal(wirelessOnly.some((f) => f.id === 'wds-wired-conflict-router-3'), false);
  const wirelessInfo = wirelessOnly.find((f) => f.id === 'wds-wireless-only-router-3');
  assert.ok(wirelessInfo && wirelessInfo.severity === 'info');
});

test('classifyArpNeighbors and getRouter3ProbeCandidates map 192.168.100.2 to TV Plus and prioritize unmapped hosts', () => {
  const topo = NL.createDefaultTopology();
  const sampleArp = [
    { ip: '192.168.1.1', mac: '02-11-22-33-44-07', type: 'dynamic', interfaceIp: '192.168.1.50' },
    { ip: '192.168.100.1', mac: '02-11-22-33-44-01', type: 'dynamic', interfaceIp: '192.168.1.50' },
    { ip: '192.168.100.2', mac: '22-33-44-55-66-77', type: 'dynamic', interfaceIp: '192.168.100.80' },
    { ip: '192.168.100.100', mac: '02-11-22-33-44-02', type: 'dynamic', interfaceIp: '192.168.1.50' },
    { ip: '192.168.1.50', mac: 'aa-bb-cc-dd-ee-ff', type: 'static', interfaceIp: '192.168.1.50' },
    { ip: 'invalid-ip', mac: '00-00-00-00-00-00', type: 'dynamic' },
  ];

  const classified = NL.classifyArpNeighbors(topo, sampleArp);
  assert.equal(classified.length, 5);
  assert.equal(classified.find((c) => c.ip === '192.168.100.1').matchedNodeId, 'router-1');
  assert.equal(classified.find((c) => c.ip === '192.168.100.2').matchedNodeId, 'tv-plus');
  assert.equal(classified.find((c) => c.ip === '192.168.1.1').matchedNodeId, 'router-3');
  assert.equal(classified.find((c) => c.ip === '192.168.1.50').matchedNodeId, 'pc');
  const unknown = classified.find((c) => c.ip === '192.168.100.100');
  assert.equal(unknown.status, 'unmapped');
  assert.equal(unknown.matchedNodeId, null);

  // Empty/non-array inputs handled safely
  assert.deepEqual(NL.classifyArpNeighbors(topo, null), []);

  const candidates = NL.getRouter3ProbeCandidates(topo, sampleArp);
  assert.ok(candidates.length > 0 && candidates.length <= 12);
  // Unmapped ARP neighbor should be prioritized first
  assert.equal(candidates[0].ip, '192.168.100.100');
  assert.equal(candidates[0].source, 'ARP Neighbor');
  // Already assigned IPs must be excluded
  assert.equal(candidates.some((c) => c.ip === '192.168.100.1'), false);
  assert.equal(candidates.some((c) => c.ip === '192.168.100.2'), false);
  assert.equal(candidates.some((c) => c.ip === '192.168.1.2'), false);
  assert.equal(candidates.some((c) => c.ip === '192.168.1.1'), false);
  assert.equal(candidates.some((c) => c.ip === '192.168.100.80'), false);
  assert.equal(candidates.some((c) => c.ip === '192.168.1.50'), false);
  // Factory default subnet included
  assert.equal(candidates.some((c) => c.ip === '192.168.0.1'), true);
});

test('original themed topology, inspector and patch panel remain available alongside Wi-Fi Coverage', () => {
  const css = fs.readFileSync(path.join(rootDir, 'styles.css'), 'utf8');
  const html = fs.readFileSync(path.join(rootDir, 'index.html'), 'utf8');
  assert.match(css, /color-scheme: dark/);
  assert.match(css, /color-scheme: light/);
  assert.match(css, /\[data-theme="dark"\]/);
  for (const id of ['themeToggleBtn', 'topologySvg', 'tabPanelPatch', 'tabPanelR1Clients', 'deviceEditForm']) {
    assert.ok(html.includes('id="' + id + '"'), id);
  }
  const nav = html.match(/<nav[^>]*>([\s\S]*?)<\/nav>/)[1];
  assert.deepEqual([...nav.matchAll(/<a [^>]*>([^<]+)<\/a>/g)].map(m => m[1]), ['Network', 'Wi-Fi Coverage']);
  assert.match(html, /id="settingsPanel"[^>]+hidden/);
  assert.doesNotMatch(html, /type="password"/);
});

test('mergeRouter1SyncedDevices merges live wired/Wi-Fi clients without core duplicates or layout overlap', () => {
  const base = NL.createDefaultTopology();
  const syncedDevices = [
    {
      name: 'PC-Duplicate',
      ip: '192.168.100.80',
      mac: '02:11:22:33:44:04',
      portType: 'ETH',
      port: 'LAN3',
      online: true,
    },
    {
      name: 'TV-Duplicate',
      ip: '192.168.100.99',
      mac: '02:11:22:33:44:02',
      portType: 'ETH',
      port: 'LAN2',
      online: true,
    },
    {
      name: 'Router3-Duplicate',
      ip: '192.168.100.6',
      mac: '02:11:22:33:44:07',
      portType: 'WIFI',
      port: 'SSID1',
      online: true,
    },
    {
      name: 'Phone-Alpha',
      ip: '192.168.100.4',
      mac: '02:aa:bb:cc:dd:01',
      portType: 'WIFI',
      port: 'SSID1',
      wifiMode: '11ax',
      online: true,
    },
    {
      name: 'SmartBox-LAN',
      ip: '192.168.100.25',
      mac: 'aa:bb:cc:dd:ee:01',
      portType: 'ETH',
      port: 'LAN4',
      online: true,
    },
    {
      name: 'Offline-Phone',
      ip: '192.168.100.30',
      mac: 'aa:bb:cc:dd:ee:02',
      portType: 'WIFI',
      port: 'SSID5',
      online: false,
    },
  ];

  const mergedOnlineOnly = NL.mergeRouter1SyncedDevices(base, syncedDevices, { includeOffline: false });
  const syncedNodes = mergedOnlineOnly.nodes.filter((n) => n.syncedFromRouter1);
  assert.equal(syncedNodes.length, 2);
  assert.equal(syncedNodes.some((n) => n.ip === '192.168.100.4' && n.type === 'wifi-client'), true);
  assert.equal(syncedNodes.some((n) => n.ip === '192.168.100.25' && n.type === 'device'), true);
  assert.equal(syncedNodes.some((n) => n.ip === '192.168.100.30'), false);

  const wifiLink = mergedOnlineOnly.links.find((l) => l.to === syncedNodes.find((n) => n.ip === '192.168.100.4').id);
  const ethLink = mergedOnlineOnly.links.find((l) => l.to === syncedNodes.find((n) => n.ip === '192.168.100.25').id);
  assert.equal(wifiLink.kind, 'wifi');
  assert.equal(ethLink.kind, 'device');

  const mergedWithOffline = NL.mergeRouter1SyncedDevices(base, syncedDevices, { includeOffline: true });
  assert.equal(mergedWithOffline.nodes.filter((n) => n.syncedFromRouter1).length, 3);

  const layout = NL.computeTopologyLayout(mergedWithOffline);
  const boxes = mergedWithOffline.nodes.map((n) => {
    const pos = layout.positions[n.id];
    assert.ok(pos, `Missing layout position for ${n.id}`);
    const w = pos.cardW || layout.cardW;
    const h = pos.cardH || layout.cardH;
    const left = pos.x - w / 2;
    const right = pos.x + w / 2;
    const top = pos.y - h / 2;
    const bottom = pos.y + h / 2;
    assert.ok(left >= 0 && right <= layout.width, `Node ${n.id} clipped horizontally: [${left}, ${right}] vs ${layout.width}`);
    assert.ok(top >= 0 && bottom <= layout.height, `Node ${n.id} clipped vertically: [${top}, ${bottom}] vs ${layout.height}`);
    return { id: n.id, left, right, top, bottom };
  });
  for (let i = 0; i < boxes.length; i++) {
    for (let j = i + 1; j < boxes.length; j++) {
      const a = boxes[i];
      const b = boxes[j];
      const overlaps = a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
      assert.equal(overlaps, false, `Layout node bounding boxes overlap: ${a.id} vs ${b.id}`);
    }
  }
});

test('3D device icon catalog resolves defaults and legacy configs accurately (Router, PC, ABS-CBN TVplus, Phone, Switch, TV Box)', () => {
  const catalogIds = NL.DEVICE_ICON_CATALOG.map((c) => c.id);
  for (const required of ['router', 'pc', 'tv-plus', 'phone', 'switch', 'tv-box', 'internet']) {
    assert.ok(catalogIds.includes(required), `Expected icon "${required}" in DEVICE_ICON_CATALOG`);
    assert.equal(NL.isValidIconId(required), true);
  }
  assert.equal(NL.isValidIconId('not-a-real-icon'), false);
  assert.equal(NL.isValidIconId(null), false);

  const topo = NL.createDefaultTopology();
  assert.equal(NL.resolveNodeIcon(topo.nodes.find((n) => n.id === 'router-1')), 'router');
  assert.equal(NL.resolveNodeIcon(topo.nodes.find((n) => n.id === 'router-2')), 'router');
  assert.equal(NL.resolveNodeIcon(topo.nodes.find((n) => n.id === 'router-3')), 'router');
  assert.equal(NL.resolveNodeIcon(topo.nodes.find((n) => n.id === 'pc')), 'pc');
  assert.equal(NL.resolveNodeIcon(topo.nodes.find((n) => n.id === 'tv-plus')), 'tv-plus');
  assert.equal(NL.resolveNodeIcon(topo.nodes.find((n) => n.id === 'internet')), 'internet');

  // Legacy saved nodes without explicit `icon` property must still resolve properly
  assert.equal(NL.resolveNodeIcon({ id: 'tv-plus', name: 'TV Plus', type: 'media' }), 'tv-plus');
  assert.equal(NL.resolveNodeIcon({ id: 'custom-1', name: 'ABS-CBN TVplus Living Room', type: 'device' }), 'tv-plus');
  assert.equal(NL.resolveNodeIcon({ id: 'router-2', name: 'Router 2', type: 'router' }), 'router');
  assert.equal(NL.resolveNodeIcon({ id: 'pc', name: 'PC', type: 'pc' }), 'pc');
  assert.equal(NL.resolveNodeIcon({ id: 'wifi-1', name: 'Galaxy-S24', type: 'wifi-client' }), 'phone');
  assert.equal(NL.resolveNodeIcon({ id: 'lan-1', name: 'TP-Link Gigabit Switch', type: 'device' }), 'switch');
  assert.equal(NL.resolveNodeIcon({ id: 'lan-2', name: 'Mi Box Android TV', type: 'device' }), 'tv-box');
  assert.equal(NL.resolveNodeIcon({ id: 'lan-3', name: 'Samsung Smart TV', type: 'wifi-client' }), 'tv-box');
  assert.equal(NL.resolveNodeIcon({ id: 'lan-4', name: 'Nintendo Switch', type: 'wifi-client' }), 'console');
  assert.equal(NL.resolveNodeIcon(null), 'device');
});

test('setNodeIconInTopology switches icons live and preserves synced Router 1 client overrides across re-syncs', () => {
  let topo = NL.createDefaultTopology();

  // Switch Router 2 icon live to 'switch' without changing its router ports/type
  const swappedR2 = NL.setNodeIconInTopology(topo, 'router-2', 'switch');
  assert.equal(swappedR2.node.icon, 'switch');
  assert.equal(swappedR2.node.type, 'router');
  assert.equal(NL.resolveNodeIcon(swappedR2.node), 'switch');
  assert.equal(NL.computePortSummary(swappedR2.topology).totalLan, 12);

  // Switch TV Plus to tv-box and back to tv-plus
  const swappedTv = NL.setNodeIconInTopology(swappedR2.topology, 'tv-plus', 'tv-box');
  assert.equal(NL.resolveNodeIcon(swappedTv.node), 'tv-box');

  // Invalid icon or missing node throws cleanly
  assert.throws(() => NL.setNodeIconInTopology(topo, 'router-1', 'bad-icon'), /Invalid device icon/i);
  assert.throws(() => NL.setNodeIconInTopology(topo, 'missing-node', 'phone'), /not found/i);

  // Synced Router 1 client icon override persists across re-syncs
  const syncedDevices = [
    { name: 'LivingRoom-Device', ip: '192.168.100.44', mac: 'aa:11:22:33:44:55', portType: 'WIFI', port: 'SSID1', online: true },
  ];
  let merged = NL.mergeRouter1SyncedDevices(topo, syncedDevices, { includeOffline: false });
  const syncedNode = merged.nodes.find((n) => n.syncedFromRouter1);
  assert.ok(syncedNode);
  assert.equal(NL.resolveNodeIcon(syncedNode), 'phone');

  const changedSynced = NL.setNodeIconInTopology(merged, syncedNode.id, 'tv-box');
  assert.equal(changedSynced.node.icon, 'tv-box');
  assert.equal(changedSynced.topology.iconOverrides['mac:aa:11:22:33:44:55'], 'tv-box');

  // Simulate strip + re-sync from Router 1
  const stripped = {
    ...changedSynced.topology,
    nodes: changedSynced.topology.nodes.filter((n) => !n.syncedFromRouter1),
    links: changedSynced.topology.links.filter((l) => !l.syncedFromRouter1),
  };
  const resynced = NL.mergeRouter1SyncedDevices(stripped, syncedDevices, {
    includeOffline: false,
    iconOverrides: stripped.iconOverrides,
  });
  const resyncedNode = resynced.nodes.find((n) => n.syncedFromRouter1);
  assert.equal(resyncedNode.icon, 'tv-box', 'User icon override for synced Router 1 client must survive re-sync');
});

test('addDeviceToPort supports phone, router, switch, tv-box, tv-plus types & custom icons safely', () => {
  let topo = NL.createDefaultTopology();

  const res1 = NL.addDeviceToPort(topo, 'router-1', 'lan3', {
    name: 'Living Room Switch',
    type: 'switch',
    icon: 'switch',
    ip: '192.168.100.10',
  });
  assert.equal(res1.newNode.type, 'switch');
  assert.equal(res1.newNode.icon, 'switch');
  assert.equal(NL.validateTopology(res1.topology).valid, true);

  // Adding a sub-router leaf on a blank port must not break computePortSummary
  const res2 = NL.addDeviceToPort(res1.topology, 'router-1', 'lan4', {
    name: 'Guest Router',
    type: 'router',
    icon: 'router',
    ip: '192.168.100.11',
  });
  assert.equal(res2.newNode.icon, 'router');
  assert.equal(NL.computePortSummary(res2.topology).totalLan, 12);
  assert.equal(NL.computePortSummary(res2.topology).usedLan, 8);

  const res3 = NL.addDeviceToPort(res2.topology, 'router-2', 'lan4', {
    name: 'Bedroom Box',
    type: 'tv-box',
    icon: 'tv-plus',
  });
  assert.equal(res3.newNode.type, 'tv-box');
  assert.equal(res3.newNode.icon, 'tv-plus');
});

test('renderDeviceIconArtwork and renderDeviceIconSvg produce valid 3D animated SVG markup with isolated IDs', () => {
  for (const item of NL.DEVICE_ICON_CATALOG) {
    const svg = NL.renderDeviceIconSvg(item.id, { size: 40, status: 'online', uid: `test-${item.id}` });
    assert.ok(svg.startsWith('<svg ') && svg.endsWith('</svg>'), `Invalid SVG wrapper for ${item.id}`);
    assert.ok(svg.includes(`di-kind-${item.id}`), `Missing kind class for ${item.id}`);
    assert.ok(svg.includes('di-active'), `Missing active animation class for ${item.id}`);
  }

  // Router has animated Wi-Fi waves, blinking LEDs, and respects wifiOff / offline
  const routerOn = NL.renderDeviceIconArtwork('router', { status: 'online', uid: 'r1' });
  assert.ok(routerOn.includes('di-wifi-wave') && routerOn.includes('di-led'));
  const routerWifiOff = NL.renderDeviceIconArtwork('router', { status: 'online', wifiOff: true, uid: 'r2' });
  assert.ok(routerWifiOff.includes('di-wifi-off'));
  const phoneWithWifiOffFlag = NL.renderDeviceIconArtwork('phone', { status: 'online', wifiOff: true, uid: 'p2' });
  assert.equal(phoneWithWifiOffFlag.includes('di-wifi-off'), false);
  const routerOffline = NL.renderDeviceIconArtwork('router', { status: 'offline', uid: 'r3' });
  assert.ok(routerOffline.includes('di-offline') && routerOffline.includes('#ef4444'));

  // ABS-CBN TVplus has tricolor RGB rings, TV+ branding, glossy sheen, and broadcast waves
  const tvPlus = NL.renderDeviceIconArtwork('tv-plus', { status: 'online', uid: 'tvp' });
  assert.ok(tvPlus.includes('di-tvplus-emblem'));
  assert.ok(tvPlus.includes('#ef4444') && tvPlus.includes('#22c55e') && tvPlus.includes('#3b82f6'));
  assert.ok(tvPlus.includes('TV<tspan fill="#ef4444">+</tspan>'));
  assert.ok(tvPlus.includes('di-sheen') && tvPlus.includes('di-wifi-wave'));

  // PC has monitor scan animation + tower
  const pcArt = NL.renderDeviceIconArtwork('pc', { status: 'online', uid: 'pc1' });
  assert.ok(pcArt.includes('di-scan') && pcArt.includes('di-led'));

  // Switch has 5 RJ45 ports + animated LEDs
  const swArt = NL.renderDeviceIconArtwork('switch', { status: 'online', uid: 'sw1' });
  assert.ok(swArt.includes('di-led-1') && swArt.includes('di-led-4'));

  // Unsafe uid characters are stripped to prevent attribute injection
  const safeArt = NL.renderDeviceIconArtwork('phone', { uid: 'bad"><script>alert(1)</script>' });
  assert.equal(safeArt.includes('<script>'), false);

  // Unknown icon gracefully falls back to device artwork
  const fallbackArt = NL.renderDeviceIconArtwork('unknown-xyz', { uid: 'fb' });
  assert.ok(fallbackArt.includes('di-kind-device'));
});

test('addWirelessDeviceToRouter & removeWirelessDevice place Phones on Router 1 left wing without duplicates or overlap', () => {
  const base = NL.createDefaultTopology();
  const { topology: withPhone, newNode } = NL.addWirelessDeviceToRouter(base, 'router-1', {
    name: 'Phone-Alpha',
    ip: '192.168.100.4',
    mac: '02-aa-bb-cc-dd-01',
    type: 'phone',
    icon: 'phone',
  });

  assert.equal(newNode.type, 'phone');
  assert.equal(newNode.icon, 'phone');
  assert.equal(newNode.connectionMedium, 'wifi');
  assert.equal(newNode.parentRouterId, 'router-1');
  assert.equal(newNode.mac, '02:aa:bb:cc:dd:01');

  const phoneLink = withPhone.links.find((l) => l.to === newNode.id);
  assert.ok(phoneLink);
  assert.equal(phoneLink.from, 'router-1');
  assert.equal(phoneLink.kind, 'wifi');

  // ARP neighbor matching either IP or MAC is classified as mapped
  const arpClassified = NL.classifyArpNeighbors(withPhone, [
    { ip: '192.168.100.4', mac: 'aa-bb-cc-dd-ee-ff' },
    { ip: '192.168.100.99', mac: '02-aa-bb-cc-dd-01' },
  ]);
  assert.equal(arpClassified[0].status, 'mapped');
  assert.equal(arpClassified[0].matchedNodeId, newNode.id);
  assert.equal(arpClassified[1].status, 'mapped');
  assert.equal(arpClassified[1].matchedNodeId, newNode.id);

  // Sync merge skips duplicating the manually added Phone while still adding other synced Router 1 clients
  const merged = NL.mergeRouter1SyncedDevices(withPhone, [
    { name: 'Phone-Alpha', ip: '192.168.100.4', mac: '02:aa:bb:cc:dd:01', portType: 'WIFI', port: 'SSID1', online: true },
    { name: 'Phone-Beta', ip: '192.168.100.5', mac: '02:aa:bb:cc:dd:02', portType: 'WIFI', port: 'SSID5', online: true },
  ]);
  assert.equal(merged.nodes.filter((n) => n.ip === '192.168.100.4').length, 1);
  assert.equal(merged.nodes.some((n) => n.ip === '192.168.100.5' && n.syncedFromRouter1), true);

  // Layout keeps both manual Phone and synced client in bounds without overlapping any other node
  const layout = NL.computeTopologyLayout(merged);
  const boxes = merged.nodes.map((n) => {
    const pos = layout.positions[n.id];
    assert.ok(pos, `Missing position for ${n.id}`);
    const left = pos.x - layout.cardW / 2;
    const right = pos.x + layout.cardW / 2;
    const top = pos.y - layout.cardH / 2;
    const bottom = pos.y + layout.cardH / 2;
    assert.ok(left >= 0 && right <= layout.width);
    assert.ok(top >= 0 && bottom <= layout.height);
    return { id: n.id, left, right, top, bottom };
  });
  for (let i = 0; i < boxes.length; i++) {
    for (let j = i + 1; j < boxes.length; j++) {
      const a = boxes[i];
      const b = boxes[j];
      assert.equal(a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top, false);
    }
  }

  // Removal restores topology cleanly
  const removed = NL.removeWirelessDevice(withPhone, newNode.id);
  assert.equal(removed.nodes.some((n) => n.id === newNode.id), false);
  assert.equal(removed.links.some((l) => l.to === newNode.id), false);
});

test('icon precedence, Router 1 client hardware matching, and animation CSS regressions stay fixed', () => {
  // Explicit device type must override free-text name heuristics (e.g. choosing Phone/Switch while name mentions TV Plus)
  assert.equal(NL.resolveNodeIcon({ name: 'TV Plus Backup Switch', type: 'switch' }), 'switch');
  assert.equal(NL.resolveNodeIcon({ name: 'TV Plus Remote', type: 'phone' }), 'phone');
  assert.equal(NL.resolveNodeIcon({ name: 'TV Plus Router', type: 'router' }), 'router');
  assert.equal(NL.resolveNodeIcon({ name: 'ABS-CBN TVplus', type: 'media' }), 'tv-plus');

  // Common real-world LAN hostnames resolve to accurate 3D icons
  assert.equal(NL.resolveNodeIcon({ name: 'MW325R', type: 'device' }), 'router');
  assert.equal(NL.resolveNodeIcon({ name: 'WIN-WORKSTATION', type: 'wifi-client' }), 'pc');

  // findMatchingTopologyNode prioritizes KNOWN_CORE_MACS over stale IP collisions
  const topo = NL.createDefaultTopology();
  topo.nodes.find((n) => n.id === 'pc').ip = '192.168.100.8';
  assert.equal(
    NL.findMatchingTopologyNode(topo, { ip: '192.168.100.80', mac: '02:11:22:33:44:04' })?.id,
    'pc',
    'PC core MAC must match PC even when IP differs'
  );
  assert.equal(
    NL.findMatchingTopologyNode(topo, { ip: '192.168.100.8', mac: '02:11:22:33:44:07' })?.id,
    'router-3',
    'Router 3 core MAC must match router-3 instead of colliding with PC IP'
  );
  assert.equal(
    NL.findMatchingTopologyNode(topo, { ip: '192.168.100.99', mac: '02:11:22:33:44:02' })?.id,
    'tv-plus',
    'TV Plus core MAC must match tv-plus'
  );

  // Synced client without MAC persists override by both id and ip
  const syncedNoMac = NL.mergeRouter1SyncedDevices(
    topo,
    [{ name: 'GuestBox', ip: '192.168.100.77', mac: '', portType: 'ETH', port: 'LAN4', online: true }],
    { includeOffline: false }
  );
  const noMacNode = syncedNoMac.nodes.find((n) => n.syncedFromRouter1);
  const swappedNoMac = NL.setNodeIconInTopology(syncedNoMac, noMacNode.id, 'tv-box');
  assert.equal(swappedNoMac.topology.iconOverrides['ip:192.168.100.77'], 'tv-box');

  // SVG wrapper sets overflow="hidden" so sheen rects never bloat bounding boxes
  const tvSvg = NL.renderDeviceIconSvg('tv-plus', { size: 40, status: 'online', uid: 'ovf' });
  assert.ok(tvSvg.includes('overflow="hidden"'));

  // styles.css must not globally kill .di-icon animations under prefers-reduced-motion: reduce
  const css = fs.readFileSync(path.join(rootDir, 'styles.css'), 'utf8');
  assert.equal(
    /@media\s*\(\s*prefers-reduced-motion\s*:\s*reduce\s*\)[\s\S]*?\.di-icon/.test(css),
    false,
    '3D icon animations should not be forcibly stripped on Windows systems with prefers-reduced-motion enabled'
  );
});

test('evaluateStpState and applyStpLoopPrevention prevent Router 3 WDS Layer-2 loops and support automatic failover', () => {
  const defaultTopo = NL.createDefaultTopology();

  // Default state detects physical loop between Router 1 <-> Router 2 <-> Router 3 and Router 3 WDS -> Router 1
  const initialStp = NL.evaluateStpState(defaultTopo);
  assert.equal(initialStp.enabled, false);
  assert.equal(initialStp.hasPhysicalLoop, true);
  assert.equal(initialStp.activeLoopRisk, true);
  assert.equal(initialStp.loopPrevented, false);

  // Enable STP Loop Guard + Router 3 AP Mode
  const protectedTopo = NL.applyStpLoopPrevention(defaultTopo, {
    enabled: true,
    enableApModeOnR3: true,
  });
  const activeStp = NL.evaluateStpState(protectedTopo);
  assert.equal(activeStp.enabled, true);
  assert.equal(activeStp.rootBridgeId, 'router-1');
  assert.equal(activeStp.hasPhysicalLoop, true);
  assert.equal(activeStp.loopPrevented, true);
  assert.equal(activeStp.activeLoopRisk, false);
  assert.equal(activeStp.failoverActive, false);
  assert.deepEqual(activeStp.blockedWdsNodeIds, ['router-3']);

  const wiredEdge = activeStp.edges.find((e) => e.id === 'link-r2-r3');
  const wdsEdge = activeStp.edges.find((e) => e.medium === 'wds');
  assert.equal(wiredEdge.state, 'FORWARDING');
  assert.equal(wdsEdge.state, 'BLOCKING');

  // Wiring diagnostics clears all warnings once STP + AP Mode are active
  const findings = NL.evaluateWiringDiagnostics(protectedTopo);
  assert.equal(findings.some((f) => f.severity === 'warning'), false, 'Expected zero warnings with STP + AP Mode active');
  assert.ok(findings.some((f) => f.id === 'stp-loop-prevented-router-3' && f.severity === 'info'));
  assert.ok(findings.some((f) => f.id === 'ap-mode-ok-router-3' && f.severity === 'info'));

  // Automatic failover: if Router 2 goes offline, RSTP unblocks WDS to FORWARDING
  const failoverStp = NL.evaluateStpState(protectedTopo, {
    'router-1': { alive: true },
    'router-2': { alive: false },
    'router-3': { alive: true },
  });
  assert.equal(failoverStp.failoverActive, true);
  assert.deepEqual(failoverStp.blockedWdsNodeIds, []);
  const promotedWds = failoverStp.edges.find((e) => e.medium === 'wds');
  assert.equal(promotedWds.state, 'FORWARDING');
});

test('Wired AP topology (R1 > R2 > R3) validates cleanly with zero warnings, zero overlap, and MAC deduplication', () => {
  const liveTopo = NL.createWiredApTopology();

  const validation = NL.validateTopology(liveTopo);
  assert.equal(validation.valid, true, `Validation errors: ${validation.errors.join(', ')}`);

  const r1 = liveTopo.nodes.find((n) => n.id === 'router-1');
  const r2 = liveTopo.nodes.find((n) => n.id === 'router-2');
  const r3 = liveTopo.nodes.find((n) => n.id === 'router-3');
  const pc = liveTopo.nodes.find((n) => n.id === 'pc');
  const tv = liveTopo.nodes.find((n) => n.id === 'tv-plus');

  assert.equal(r1.ip, '192.168.100.1');
  assert.equal(r2.ip, '192.168.100.250');
  assert.equal(r3.ip, '192.168.100.251');
  assert.equal(pc.ip, '192.168.100.80');
  assert.equal(tv.ip, '192.168.100.2');
  assert.equal(r3.apMode, true);
  assert.equal(r3.wanComboWarning, false);
  assert.equal(r3.wdsBridging?.enabled, false);

  const r2r3Link = liveTopo.links.find((l) => l.id === 'link-r2-r3');
  assert.equal(r2r3Link?.kind, 'lan-to-lan');

  // Zero physical loops and zero warnings
  const stp = NL.evaluateStpState(liveTopo);
  assert.equal(stp.hasPhysicalLoop, false);
  assert.equal(stp.activeLoopRisk, false);

  const findings = NL.evaluateWiringDiagnostics(liveTopo);
  assert.equal(
    findings.some((f) => f.severity === 'warning'),
    false,
    `Unexpected warnings in Wired AP topology: ${JSON.stringify(findings.filter((f) => f.severity === 'warning'))}`
  );
  assert.equal(findings.some((f) => f.id.startsWith('cross-subnet-')), false);

  // Deduplicates R2, R3 LAN/WAN/WDS MACs, and PC Wi-Fi NIC during Router 1 sync
  const synced = NL.mergeRouter1SyncedDevices(
    liveTopo,
    [
      { name: 'R2-HG6245D', ip: '192.168.100.250', mac: '02:11:22:33:44:03', portType: 'ETH', port: 'LAN1', online: true },
      { name: 'MW325R-WAN', ip: '192.168.100.6', mac: '02:11:22:33:44:08', portType: 'ETH', port: 'LAN1', online: true },
      { name: 'MW325R-LAN', ip: '192.168.100.251', mac: '02:11:22:33:44:06', portType: 'ETH', port: 'LAN1', online: true },
      { name: 'WIN-WORKSTATION', ip: '192.168.100.8', mac: '02:11:22:33:44:05', portType: 'WIFI', port: 'SSID5', online: true },
      { name: 'Phone-Alpha', ip: '192.168.100.4', mac: '02:aa:bb:cc:dd:01', portType: 'WIFI', port: 'SSID1', online: true },
    ],
    { includeOffline: false }
  );
  const syncedOnly = synced.nodes.filter((n) => n.syncedFromRouter1);
  assert.equal(syncedOnly.length, 1);
  assert.equal(syncedOnly[0].ip, '192.168.100.4');

  // Layout stays inside bounds with zero overlap
  const layout = NL.computeTopologyLayout(synced);
  const boxes = synced.nodes.map((n) => {
    const pos = layout.positions[n.id];
    assert.ok(pos, `Missing position for ${n.id}`);
    const w = pos.cardW || layout.cardW;
    const h = pos.cardH || layout.cardH;
    const left = pos.x - w / 2;
    const right = pos.x + w / 2;
    const top = pos.y - h / 2;
    const bottom = pos.y + h / 2;
    assert.ok(left >= 0 && right <= layout.width);
    assert.ok(top >= 0 && bottom <= layout.height);
    return { id: n.id, left, right, top, bottom };
  });
  for (let i = 0; i < boxes.length; i++) {
    for (let j = i + 1; j < boxes.length; j++) {
      const a = boxes[i];
      const b = boxes[j];
      assert.equal(a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top, false);
    }
  }
});

test('createWiredApTopology, flat-subnet probe candidates, and safe R2 missing-IP guidance stay accurate', () => {
  const wiredAp = NL.createWiredApTopology();
  const validation = NL.validateTopology(wiredAp);
  assert.equal(validation.valid, true, `Validation errors: ${validation.errors.join(', ')}`);

  assert.equal(wiredAp.nodes.find((n) => n.id === 'router-1').ip, '192.168.100.1');
  assert.equal(wiredAp.nodes.find((n) => n.id === 'router-2').ip, '192.168.100.250');
  assert.equal(wiredAp.nodes.find((n) => n.id === 'router-3').ip, '192.168.100.251');
  assert.equal(wiredAp.nodes.find((n) => n.id === 'pc').ip, '192.168.100.80');
  assert.equal(wiredAp.nodes.find((n) => n.id === 'tv-plus').ip, '192.168.100.2');

  const portSummary = NL.computePortSummary(wiredAp);
  assert.equal(portSummary.totalLan, 11);
  assert.equal(portSummary.usedLan, 6);
  assert.equal(portSummary.freeLan, 5);

  const findings = NL.evaluateWiringDiagnostics(wiredAp);
  assert.equal(findings.some((f) => f.severity === 'warning'), false);

  // Clearing Router 2 IP must recommend 192.168.100.250 (not TV Plus 192.168.100.2)
  const missingR2 = NL.createWiredApTopology();
  missingR2.nodes.find((n) => n.id === 'router-2').ip = '';
  const missingR2Findings = NL.evaluateWiringDiagnostics(missingR2);
  const r2Warn = missingR2Findings.find((f) => f.id === 'router-2-missing-ip-dhcp');
  assert.ok(r2Warn);
  assert.match(r2Warn.recommendation, /192\.168\.100\.250/);
  assert.equal(/set its static LAN IP to 192\.168\.100\.2\b/.test(r2Warn.recommendation), false);

  // Probe candidates when R3 IP is cleared on flat 192.168.100.x network must include .251 and legacy 192.168.1.x without mislabeling
  const probeTopo = NL.createWiredApTopology();
  probeTopo.nodes.find((n) => n.id === 'router-3').ip = '';
  const candidates = NL.getRouter3ProbeCandidates(probeTopo, []);
  assert.equal(candidates.some((c) => c.ip === '192.168.100.251' && c.source === 'Router 1 Subnet'), true);
  assert.equal(candidates.some((c) => c.ip === '192.168.1.1' && c.source === '192.168.1.x Subnet'), true);
  assert.equal(candidates.some((c) => c.ip.startsWith('192.168.100.') && c.source === '192.168.1.x Subnet'), false);
});

test('mergeRouter1SyncedDevices moves phones roamed onto LAN1 to Router 3 with zero layout overlap', () => {
  const wiredAp = NL.createWiredApTopology();
  const synced = NL.mergeRouter1SyncedDevices(
    wiredAp,
    [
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
      {
        name: 'Phone-Beta',
        hostName: 'Phone-Beta',
        devType: 'android-dhcp-16',
        ip: '192.168.100.5',
        mac: '02:aa:bb:cc:dd:02',
        portType: 'WIFI',
        port: 'SSID5',
        wifiMode: '11ac',
        rssi: -85,
        rxRate: 6,
        txRate: 175,
        snr: 4,
        online: true,
      },
    ],
    { includeOffline: false }
  );

  const phoneAlpha = synced.nodes.find((n) => n.ip === '192.168.100.4');
  assert.ok(phoneAlpha);
  assert.equal(phoneAlpha.parentRouterId, 'router-3');
  assert.equal(phoneAlpha.type, 'wifi-client');
  assert.equal(phoneAlpha.connectionMedium, 'wifi');
  assert.equal(phoneAlpha.roamedToRouter3, true);
  const phoneAlphaLink = synced.links.find((l) => l.to === phoneAlpha.id);
  assert.equal(phoneAlphaLink?.from, 'router-3');
  assert.equal(phoneAlphaLink?.kind, 'wifi');

  const phoneBeta = synced.nodes.find((n) => n.ip === '192.168.100.5');
  assert.ok(phoneBeta);
  assert.equal(phoneBeta.parentRouterId, 'router-1');
  assert.equal(phoneBeta.rssi, -85);
  assert.match(phoneBeta.notes, /Signal -85 dBm/);

  const layout = NL.computeTopologyLayout(synced);
  const boxes = synced.nodes.map((n) => {
    const pos = layout.positions[n.id];
    assert.ok(pos, `Missing position for ${n.id}`);
    const w = pos.cardW || layout.cardW;
    const h = pos.cardH || layout.cardH;
    const left = pos.x - w / 2;
    const right = pos.x + w / 2;
    const top = pos.y - h / 2;
    const bottom = pos.y + h / 2;
    assert.ok(left >= 0 && right <= layout.width);
    assert.ok(top >= 0 && bottom <= layout.height);
    return { id: n.id, left, right, top, bottom };
  });
  for (let i = 0; i < boxes.length; i++) {
    for (let j = i + 1; j < boxes.length; j++) {
      const a = boxes[i];
      const b = boxes[j];
      assert.equal(a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top, false);
    }
  }
});

test('printer and storage icons and Router 2 USB port support connecting USB printer without affecting LAN count', () => {
  const catalogIds = NL.DEVICE_ICON_CATALOG.map((c) => c.id);
  assert.ok(catalogIds.includes('printer'), 'Expected printer in DEVICE_ICON_CATALOG');
  assert.ok(catalogIds.includes('storage'), 'Expected storage in DEVICE_ICON_CATALOG');

  assert.equal(NL.resolveNodeIcon({ id: 'p1', name: 'Epson L3110 Printer', type: 'device' }), 'printer');
  assert.equal(NL.resolveNodeIcon({ id: 'p2', name: 'My Office', type: 'printer' }), 'printer');
  assert.equal(NL.resolveNodeIcon({ id: 's1', name: 'USB Flash Storage', type: 'device' }), 'storage');
  assert.equal(NL.resolveNodeIcon({ id: 's2', name: 'Media Drive', type: 'storage' }), 'storage');

  const printerSvg = NL.renderDeviceIconArtwork('printer', { status: 'online', uid: 'prt1' });
  assert.ok(printerSvg.includes('di-kind-printer') && printerSvg.includes('prt1-prt-body'));
  const storageSvg = NL.renderDeviceIconArtwork('storage', { status: 'online', uid: 'nas1' });
  assert.ok(storageSvg.includes('di-kind-storage') && storageSvg.includes('nas1-nas-top'));

  const wiredAp = NL.createWiredApTopology();
  const r2 = wiredAp.nodes.find((n) => n.id === 'router-2');
  const usbPort = r2.ports.find((p) => p.id === 'usb');
  assert.ok(usbPort, 'Expected Router 2 USB port in createWiredApTopology()');
  assert.equal(usbPort.role, 'usb');

  const portSummary = NL.computePortSummary(wiredAp);
  assert.equal(portSummary.totalLan, 11);
  assert.equal(portSummary.usedLan, 6);
  assert.equal(portSummary.freeLan, 5);

  const { topology: withNas } = NL.addDeviceToPort(wiredAp, 'router-2', 'usb', {
    name: 'Nas Storage',
    type: 'storage',
    icon: 'storage',
    ip: '192.168.100.250',
  });
  assert.equal(
    NL.evaluateWiringDiagnostics(withNas).some((f) => f.id === 'dup-ip-192.168.100.250'),
    false,
    'USB NAS sharing its parent Router 2 IP must not trigger a duplicate IP warning'
  );

  const { topology: withPrinter, newNode } = NL.addDeviceToPort(wiredAp, 'router-2', 'usb', {
    name: 'Epson Printer',
    type: 'printer',
    icon: 'printer',
  });
  assert.equal(newNode.icon, 'printer');
  assert.equal(newNode.parentRouterId, 'router-2');
  assert.equal(newNode.parentPortId, 'usb');
  const usbLink = withPrinter.links.find((l) => l.to === newNode.id);
  assert.equal(usbLink.toPort, 'USB');
  assert.equal(usbLink.fromPort, 'USB');

  const layout = NL.computeTopologyLayout(withPrinter);
  const boxes = withPrinter.nodes.map((n) => {
    const pos = layout.positions[n.id];
    assert.ok(pos, `Missing position for ${n.id}`);
    const w = pos.cardW || layout.cardW;
    const h = pos.cardH || layout.cardH;
    return { id: n.id, left: pos.x - w / 2, right: pos.x + w / 2, top: pos.y - h / 2, bottom: pos.y + h / 2 };
  });
  for (let i = 0; i < boxes.length; i++) {
    for (let j = i + 1; j < boxes.length; j++) {
      const a = boxes[i];
      const b = boxes[j];
      assert.equal(a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top, false);
    }
  }
});






