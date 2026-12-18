import test from 'node:test';
import assert from 'node:assert/strict';
import { inventory, layout } from '../inventory.js';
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
