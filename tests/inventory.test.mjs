import test from 'node:test';
import assert from 'node:assert/strict';
import Net from '../network-logic.js';
import { sanitizeSnapshotForViewer } from '../viewer-security.mjs';
import { inventory, layout, withWiring } from '../inventory.js';
import { parseHuaweiLanUserDevInfo, parseHuaweiAssociatedDevices } from '../router1-sync.mjs';

const pc = { online: true, ip: '192.0.2.11', mac: '02:00:00:00:00:11', port: 'LAN1', portType: 'ETH', name: 'Desk' };
const phone = { online: true, ip: '192.0.2.12', mac: '02:00:00:00:00:12', port: 'SSID5', portType: 'WIFI', name: 'Phone' };

test('wired and wireless arrivals and departures use a single active inventory', () => {
  for (const sample of [[pc], [pc, phone], [phone], []]) {
    const devices = inventory([{ ...phone, online: false }, ...sample, ...sample]);
    assert.equal(devices.length, sample.length);
    const {positions} = layout(devices, 1000, 650);
    assert.deepEqual([...positions.keys()].sort(), sample.map(d => d.mac));
  }
  const [wired, wifi] = inventory([pc, phone]);
  assert.equal(wired.path, 'Connection path unknown');
  assert.equal(wifi.path, 'Router 1');
  assert.equal(inventory([{ ...pc, name: 'iPhone' }])[0].medium, 'Wired');
});

test('parent requires reported data, an active match, and a chain free of cycles', () => {
  const child = { ...phone, apMac: pc.mac };
  const [ap, station] = inventory([pc, child]);
  assert.equal(station.parent, ap.id);
  assert.equal(inventory([child])[0].path, 'Connection path unknown');
  assert.equal(inventory([{ ...pc, id: 'switch' }, { ...phone, parentId: 'switch' }])[1].parent, ap.id);
  const cyclic = inventory([{ ...pc, switchMac: phone.mac }, child]);
  assert.ok(cyclic.every(d => d.parent === null));
  const {positions, width} = layout([ap, station], 1000, 600);
  assert.ok(positions.get(station.id)[0] < positions.get(ap.id)[0]);
  assert.ok(positions.get(ap.id)[0] < width/2);
});

test('large topologies retain every device and reserve distinct positions', () => {
  const clients = inventory(Array.from({ length: 96 }, (_, i) => ({
    name: 'Device ' + i, online: true, ip: '192.0.2.' + (i + 1), portType: 'ETH'
  })));
  for (const w of [360, 1200]) {
    const { positions, width, height } = layout(clients, w, 530);
    assert.equal(positions.size, clients.length);
    assert.equal(new Set([...positions.values()].map(p => p.join())).size, clients.length);
    for (const [x,y] of positions.values()) assert.ok(x > 0 && x < width && y > 0 && y < height);
  }
});

test('Huawei client lists include stations before DHCP and ignore unrelated arrays', () => {
  const records = parseHuaweiLanUserDevInfo(`
    new Array(new Other("one"),null);
    new Array(new USERDevice("a","","02:00:00:00:00:11","LAN1","DHCP","PC","Online","ETH","0","Desk (2)","0"),null);
  `);
  assert.equal(records[0].name, 'Desk (2)');
  assert.equal(records[0].ip, '');
  const associated = [];
  parseHuaweiAssociatedDevices('new stAssociatedDevice("WLANConfiguration.5.AssociatedDevice.1","02:00:00:00:00:12","0","4","3","-53","0","40","0","ax","0","0","0","192.0.2.12","Phone")', associated);
  assert.equal(associated[0].port, 'SSID5');
  assert.equal(inventory([...records,...associated]).length, 2);
});

test('saved wiring restores R2, R3 and the USB NAS without counting them as live clients', () => {
  const base = Net.createWiredApTopology();
  const router = base.nodes.find(n => n.id === 'router-2');
  const { topology, newNode } = Net.addDeviceToPort(base, router.id, 'usb',
    { type: 'storage', name: 'NAS Storage', ip: router.ip });
  const workstation = topology.nodes.find(n => n.id === 'pc');
  const active = inventory([{ ...pc, mac: workstation.mac }, phone]);
  const graph = withWiring(topology, active);
  const find = id => graph.find(d => d.wiringId === id);
  assert.equal(find('router-2').parent, null);
  assert.equal(find('router-3').parent, router.id);
  assert.equal(find('router-3').wiringPort, 'LAN 3 → LAN 1');
  assert.equal(find(newNode.id).parent, router.id);
  assert.equal(find(newNode.id).medium, 'USB');
  assert.equal(find(newNode.id).ip, find(router.id).ip);
  assert.equal(find('pc').parent, router.id);
  assert.equal(find('pc').name, 'Desk');
  assert.equal(find('tv-plus').wiringPort, 'LAN 2');
  assert.equal(graph.length, 7);
  assert.deepEqual(graph.filter(d => !d.configuredOnly).map(d => d.id).sort(), active.map(d => d.id).sort());
  assert.equal(withWiring(topology, []).length, 6);
  assert.equal(active[0].parent, null);
  for (const width of [330, 910]) {
    const { positions, center, width: canvas } = layout(graph, width, 520);
    assert.equal(canvas, width);
    assert.equal(positions.size, graph.length);
    assert.ok(positions.get('internet')[1] < center[1]);
    assert.ok(center[1] < positions.get(router.id)[1]);
    assert.ok(positions.get(router.id)[1] < positions.get(newNode.id)[1]);
    assert.equal(new Set([...positions.values()].map(String)).size, graph.length);
  }
});

test('shared host IP and address reuse do not turn a NAS or an unrelated device into a router', () => {
  const base = Net.createWiredApTopology();
  const router = base.nodes.find(n => n.id === 'router-2');
  const { topology } = Net.addDeviceToPort(base, router.id, 'usb', { type: 'storage', name: 'NAS', ip: router.ip });
  const nodes = withWiring(topology, inventory([{ ...pc, ip: router.ip, mac: router.mac }]));
  const host = nodes.find(d => d.wiringId === router.id);
  assert.equal(nodes.find(d => d.usb).parent, host.id);
  assert.equal(nodes.find(d => d.usb).configuredOnly, true);
  assert.equal(nodes.find(d => d.wiringId === 'router-3').parent, host.id);
  const reused = withWiring(topology, inventory([{ ...phone, ip: router.ip }]));
  assert.equal(reused.find(d => d.wiringId === router.id).configuredOnly, true);
  assert.equal(reused.find(d => !d.configuredOnly).wiringId, undefined);
});

test('read-only wiring matches anonymized clients without sending private identities', () => {
  const topology = Net.createWiredApTopology();
  const station = topology.nodes.find(n => n.id === 'pc');
  const snapshot = sanitizeSnapshotForViewer({ topology, syncedDevices: [{...pc, mac: station.mac }] });
  const nodes = withWiring(snapshot.topology, inventory(snapshot.syncedClients));
  assert.equal(nodes.length, topology.nodes.length - 1);
  assert.equal(nodes.find(n => !n.configuredOnly).parent, 'router-2');
  assert.ok(!JSON.stringify(nodes).includes(station.mac));
});

test('original topology keeps confirmed parents, unassigned Wi-Fi stations and the USB drive', () => {
  const base = Net.createWiredApTopology();
  const { topology, newNode } = Net.addDeviceToPort(base, 'router-2', 'usb', { name: 'NAS', type: 'storage' });
  const upstream = topology.nodes.find(n => n.id === 'router-3');
  const records = inventory([
    { ...pc, name: 'Mobile device', port: 'LAN1' },
    { ...phone, ip: '', apMac: upstream.mac },
    { ...pc, name: 'Access point', mac: upstream.mac, ip: upstream.ip },
  ]);
  const clients = withWiring(topology, records).filter(d => !d.configuredOnly);
  const network = Net.mergeRouter1SyncedDevices(topology, clients);
  const station = network.nodes.find(d => d.mac === phone.mac);
  assert.equal(station.parentRouterId, 'router-3');
  assert.equal(network.links.find(l => l.to === station.id).from, 'router-3');
  assert.equal(network.nodes.filter(d => d.id === 'router-3').length, 1);
  assert.equal(network.nodes.find(d => d.id === newNode.id).parentRouterId, 'router-2');
  assert.match(network.nodes.find(d => d.mac === pc.mac).notes, /Connection path unknown/);
  assert.ok(network.nodes.every(n => Net.computeTopologyLayout(network).positions[n.id]));
});
