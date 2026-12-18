import test from 'node:test';
import assert from 'node:assert/strict';
import coverage from '../coverage.js';

const { validPin, pinFromDevice, readSettings, bandsFor, findPosition } = coverage;

test('DMS and decimal coordinates give the same point and invalid minutes fail', () => {
  const a = coverage.parsePair("14°34'48.0\"N 120°58'48.0\"E");
  const b = coverage.parsePair('14.58, 120.98');
  assert.ok(Math.abs(a.lat - b.lat) < 1e-10 && Math.abs(a.lng - b.lng) < 1e-10);
  assert.equal(coverage.parsePair("14°60'00\"N 120°30'00\"E"), null);
});

test('pins must lie within the Philippines map, excluding neighboring land in its bounding box', () => {
  for (const [lat, lng] of [[14.58, 120.98], [10.32, 123.9], [7.1, 125.6], [20.45, 121.97],
    [4.85, 119.47], [7.97, 117.05], [6.08, 118.31], [5.4, 125.37], [7.61, 126.57]]) {
    assert.ok(validPin({ lat, lng }), [lat, lng].join(', '));
  }
  for (const bad of [undefined, {}, { lat: null, lng: 2 }, { lat: 86, lng: 10 },
    { lat: 5.98, lng: 116.07 }, { lat: 5.84, lng: 118.1 }, { lat: 5.56, lng: 126.58 },
    { lat: 25, lng: 121.53 }, { lat: 0, lng: 0 }, { lat: '14.58', lng: 120.98 },
    { lat: 0, lng: -180.01 }, { lat: NaN, lng: 1 }, { lat: 1, lng: Infinity }]) {
    assert.equal(validPin(bad), false);
    assert.equal(readSettings({ confirmed: true, pin: bad }).pin, null);
    assert.equal(pinFromDevice({ ...bad, accuracy: 1 }), null);
  }
});

test('a device reading can improve from a 20 km area to a precise pin without user input', () => {
  const geo = mockLocation();
  const areas = [], results = [];
  findPosition(geo, area => areas.push(area), fix => results.push(pinFromDevice(fix)));
  geo.report(20000);
  geo.report(35);
  assert.equal(geo.stopped, undefined);
  assert.equal(results.length, 0);
  geo.report(3);
  assert.deepEqual(areas.map(area => area.accuracy), [20000, 35]);
  assert.deepEqual(results, [{ lat: 14.58, lng: 120.98, deviceAccuracy: 3 }]);
  assert.equal(geo.stopped, true);
});

test('the map stops on the first fix within 30 m while phone pairing retains a 5 m limit', () => {
  for (const limit of [30, 5]) {
    const geo = mockLocation(), results = [];
    findPosition(geo, () => {}, fix => results.push(fix), limit);
    geo.report(limit + 0.1);
    assert.equal(results.length, 0);
    geo.report(limit);
    geo.report(2);
    assert.equal(results[0].accuracy, limit);
    assert.equal(results.length, 1);
    assert.equal(geo.stopped, true);
  }
});

test('bounded PH suggestions filter out invalid geocoder data for both services', () => {
  const url = coverage.placeUrl('Rizal Park', 'https://example.org/search');
  assert.equal(url.searchParams.get('countrycodes'), 'ph');
  assert.equal(url.searchParams.get('bounded'), '1');
  assert.equal(url.searchParams.get('viewbox'), '116.8,21.2,126.6,4.5');
  const photon = coverage.placeUrl('Cebu');
  assert.equal(photon.searchParams.get('countrycode'), 'PH');
  assert.equal(photon.searchParams.get('bbox'), '116.8,4.5,126.6,21.2');
  const point = { properties: { name: 'Cebu', countrycode: 'PH' }, geometry: { coordinates: [123.89, 10.31] } };
  assert.equal(coverage.places({ features: [point, point, { ...point, properties: { countrycode: 'US', name: 'Other' } }] }).length, 1);
  const result = { display_name: 'Manila, Philippines', address: { country_code: 'ph' }, lat: '14.6', lon: '120.9' };
  assert.equal(coverage.places([result, { ...result, lat: '4.49' }]).length, 1);
  assert.ok(!validPin({ lat: 7.5, lng: 126.61 }));
});

test('independent range settings apply only the selected wall factor', () => {
  const plan = coverage.rangeSettings();
  assert.deepEqual([coverage.radius(plan, '24'), coverage.radius(plan, '5')], [45, 24]);
  plan.walls = 'light';
  assert.equal(coverage.radius(plan, '24'), 31.5);
  plan.walls = 'concrete';
  plan.radius5 = 15;
  assert.deepEqual([coverage.radius(plan, '24'), coverage.radius(plan, '5')], [18, 6]);
  assert.equal(coverage.readSettings({plan}).plan.radius5, 15);
  assert.equal(coverage.rangeSettings({ radius5: -2, opacity: 200 }).opacity, 18);
});

test('denied location access stops the watch without suggesting a text search', () => {
  const geo = mockLocation();
  const results = [];
  findPosition(geo, () => assert.fail('unexpected area'), (fix, message) => results.push({ fix, message }));
  geo.error({ code: 1 });
  geo.report(1);
  assert.equal(geo.stopped, true);
  assert.equal(results.length, 1);
  assert.equal(results[0].fix, undefined);
  assert.match(results[0].message, /allow location access/i);
  assert.doesNotMatch(results[0].message, /search/i);
});

test('a close device fix becomes a draft, retaining its accuracy only after confirmation', () => {
  const fix = { lat: 14.58, lng: 120.98, accuracy: 5 };
  const pin = pinFromDevice(fix);
  assert.deepEqual(pin, { lat: fix.lat, lng: fix.lng, deviceAccuracy: 5 });
  assert.equal(readSettings({ pin }).pin, null);
  assert.deepEqual(readSettings({ confirmed: true, pin }).pin, pin);
  for (const accuracy of [30.01, 36, 0, -1, undefined, NaN, Infinity]) {
    assert.equal(pinFromDevice({ ...fix, accuracy }), null);
    assert.equal(readSettings({ confirmed: true, pin: { ...pin, deviceAccuracy: accuracy ?? NaN } }).pin, null);
  }
});

test('previous browser fixes and simulated range settings cannot supply measurements', () => {
  const pin = { lat: 14.58, lng: 120.98 };
  const initial = readSettings({ pin, radius24: 35, radius5: 18, loss: 10 });
  assert.equal(initial.pin, null);
  assert.equal(readSettings({ confirmed: true, pin: { ...pin, accuracy: 5 } }).pin, null);
  assert.deepEqual(initial.readings, []);
  assert.equal(coverage.farthest(initial.readings, '24'), null);
  assert.deepEqual(bandsFor('router-1'), ['24', '5']);
  assert.deepEqual(bandsFor('router-3'), ['24']);
});

test('measured reach excludes untested, missing and invalid readings and separates bands', () => {
  const pin = { lat: 14.58, lng: 120.98 };
  const measured = { lat: 14.58004, lng: 120.98001, rssi: -67, band: '24', source: 'router', time: new Date().toISOString() };
  const manual = { ...measured, source: 'manual', rssi: -72 };
  const five = { ...manual, band: '5' };
  const absent = { ...measured, source: 'absent', rssi: null };
  const readings = [measured, manual, five, absent, { ...manual, rssi: null }, { ...manual, rssi: 0 },
    { ...manual, lat: 97 }, { ...manual, band: '6' }, { ...manual, time: 'bad' }];
  assert.deepEqual(readSettings({ confirmed: true, pin, readings }, 'router-1').readings, [measured, manual, five, absent]);
  assert.deepEqual(readSettings({ confirmed: true, pin, readings }, 'router-3').readings, [manual, absent]);
  assert.equal(readSettings({ readings }, 'router-1').readings.length, 0);
  const points = [{ ...measured, distance: 5 }, { ...manual, distance: 9 }, { ...five, distance: 6 }, { ...absent, distance: 13 }];
  assert.equal(coverage.farthest(points, '24').distance, 9);
  assert.equal(coverage.farthest(points, '5').distance, 6);
  assert.equal(coverage.farthest([points[3]], '24'), null);
});

test('Router 1 capture requires a fresh signal from the same online Wi-Fi client and port', () => {
  const device = { mac: '02:11:22:33:44:99', port: 'SSID1', portType: 'WIFI', online: true, rssi: -52 };
  const when = Date.now();
  const syncedAt = new Date(when).toISOString();
  const capture = (changes, previous = when - 1) => coverage.captureReading({
    devices: [{ ...device, ...changes }], syncedAt,
  }, device, new Date(previous).toISOString());
  assert.deepEqual(capture({ rssi: -64 }), { rssi: -64, time: syncedAt });
  for (const invalid of [{ online: false }, { portType: 'ETH' }, { mac: 'other' }, { port: 'SSID5' },
    { rssi: null }, { rssi: 0 }, { rssi: -127 }]) assert.equal(capture(invalid), null);
  assert.equal(capture({}, when + 1), null);
  assert.equal(capture({}, when), null);
  assert.equal(coverage.captureReading(null, device, when), null);
});

function mockLocation() {
  const geo = {
    watchPosition(success, error, options) {
      assert.equal(options.enableHighAccuracy, true);
      assert.equal(options.maximumAge, 0);
      assert.equal(options.timeout, 15000);
      geo.report = (accuracy, latitude = 14.58, timestamp = Date.now()) => success({ timestamp, coords: { latitude, longitude: 120.98, accuracy } });
      geo.error = error;
      return 0;
    },
    clearWatch(id) {
      assert.equal(id, 0);
      geo.stopped = true;
    },
  };
  return geo;
}

test('the most precise fresh reading wins, and late callbacks cannot move the pin', () => {
  const geo = mockLocation();
  const progress = [], results = [];
  findPosition(geo, (area) => progress.push(area.accuracy), (point) => results.push(point));
  geo.report(35);
  geo.report(1, 15, Date.now() - 60000);
  geo.report(0);
  geo.report(1, 91);
  geo.report(80);
  geo.report(3);
  geo.report(4, 16);
  assert.equal(geo.stopped, true);
  assert.deepEqual(progress, [35]);
  assert.deepEqual(results, [{ lat: 14.58, lng: 120.98, accuracy: 3 }]);
});

test('a 20 km reading keeps watching through a timeout without creating a pin', () => {
  const geo = mockLocation();
  const areas = [], results = [];
  findPosition(geo, area => areas.push(area), (fix, message) => results.push({ fix, message }));
  geo.report(20000);
  assert.deepEqual(areas, [{ lat: 14.58, lng: 120.98, accuracy: 20000 }]);
  assert.equal(pinFromDevice(areas[0]), null);
  assert.equal(results.length, 0);
  geo.error({ code: 3 });
  assert.equal(results.length, 0);
  geo.report(12);
  assert.equal(results[0].fix.accuracy, 12);
});

test('a foreign device location cannot move the map or place a pin', () => {
  const geo = mockLocation();
  const results = [];
  findPosition(geo, () => assert.fail('unexpected recenter'), (fix, message) => results.push({ fix, message }));
  geo.report(1, 25);
  assert.equal(geo.stopped, true);
  geo.error({ code: 3 });
  assert.equal(results.length, 1);
  assert.equal(results[0].fix, null);
  assert.match(results[0].message, /outside the Philippines/);
});

test('switching to manual placement cancels a coarse search before a late precise fix', () => {
  const geo = mockLocation();
  const areas = [];
  const stop = findPosition(geo, area => areas.push(area), () => assert.fail('late location'));
  geo.report(20000);
  stop();
  geo.report(3);
  assert.equal(areas.length, 1);
  assert.equal(geo.stopped, true);
});

test('imprecise, denied and cancelled device searches cannot place a pin', () => {
  const results = [];
  const start = (geo) => findPosition(geo, () => {}, (point, message) => results.push({ point, message }));
  const coarse = mockLocation();
  start(coarse);
  coarse.report(80);
  coarse.report(125, 49);
  coarse.error({ code: 2 });
  assert.equal(results.length, 0);
  coarse.error({ code: 1 });
  assert.equal(results[0].point, undefined);
  const denied = mockLocation();
  start(denied);
  denied.report(52);
  denied.error({ code: 1 });
  assert.equal(results[1].point, undefined);
  assert.match(results[1].message, /blocked/);
  const pending = mockLocation();
  const stop = start(pending);
  stop();
  pending.report(3);
  pending.error({ code: 3 });
  assert.equal(pending.stopped, true);
  assert.equal(results.length, 2);
});
