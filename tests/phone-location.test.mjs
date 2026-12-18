import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { setImmediate, setTimeout } from 'node:timers/promises';
import { createMonitorServer } from '../server.mjs';
import { createPhonePairing } from '../phone-location.mjs';

const id = 'a'.repeat(32);
const other = 'b'.repeat(32);

async function pair(t, lifetime) {
  let stopped = false;
  const link = Promise.withResolvers();
  const service = createPhonePairing({
    lifetime,
    tunnel(port) {
      return {
        ready: Promise.resolve('http://127.0.0.1:' + port),
        stop() { stopped = true; },
      };
    },
    encode(url) { link.resolve(new URL(url)); return 'test-qr'; },
  });
  t.after(service.close);
  assert.equal(service.control({ id, action: 'start' }).state, 'connecting');
  const url = await link.promise;
  const key = await crypto.subtle.importKey('raw', Buffer.from(url.hash.slice(1), 'hex'), 'AES-GCM', false, ['encrypt']);
  async function submit(fix) {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const data = new TextEncoder().encode(JSON.stringify({ sentAt: Date.now(), ...fix }));
    const ciphertext = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, data);
    const result = await fetch(url.origin + '/fix', {
      method: 'POST', body: new Blob([iv, ciphertext]), headers: { 'Content-Type': 'application/octet-stream' },
    });
    return result.status;
  }
  return { submit, control: service.control, origin: url.origin, stopped: () => stopped };
}

test('only the local dashboard can initiate pairing, never the viewer or another origin', async t => {
  let opened = false;
  const server = createMonitorServer({ phonePairing: {
    tunnel() { opened = true; throw new Error('unexpected external request'); },
  } });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const base = 'http://127.0.0.1:' + server.address().port;
  for (const origin of ['https://example.org', 'null', 'http://localhost:3001']) {
    const res = await fetch(base + '/api/phone-location', {
      method: 'POST', headers: { origin, 'Content-Type': 'application/json' },
      body: JSON.stringify({ id, action: 'start' }),
    });
    assert.equal(res.status, 403);
  }
  assert.equal((await fetch(base + '/api/phone-location')).status, 403);
  assert.equal((await fetch(base + '/phone-location.html')).status, 404);
  await setImmediate();
  assert.equal(opened, false);
});

test('the separate phone page accepts one encrypted, fresh, precise PH reading', async t => {
  const { control, submit, origin, stopped } = await pair(t);
  assert.equal(control({ id, action: 'poll' }).qr, 'test-qr');
  assert.ok(control({ id: other, action: 'start' }).error);
  assert.ok(control({ id: other, action: 'cancel' }).error);
  const page = await fetch(origin);
  assert.equal(page.headers.get('cache-control'), 'no-store');
  assert.match(await page.text(), /Share one location/);
  for (const path of ['/index.html', '/api/config', '/api/phone-location', '/api/viewer/info', '/network-config.json']) {
    assert.equal((await fetch(origin + path)).status, 404);
  }
  const fix = { lat: 14.58, lng: 120.98, accuracy: 2.1 };
  const bad = await fetch(origin + '/fix', {
    method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: Buffer.alloc(65),
  });
  assert.equal(bad.status, 400);
  assert.equal(await submit({ ...fix, lat: 23 }), 422);
  assert.equal(await submit({ ...fix, accuracy: 20000 }), 422);
  assert.equal(await submit({ ...fix, sentAt: Date.now() - 60000 }), 422);
  assert.equal(await submit(fix), 204);
  assert.equal(await submit(fix), 410);
  assert.ok(control({ id: other, action: 'poll' }).error);
  assert.deepEqual(control({ id, action: 'poll' }), { state: 'received', fix });
  assert.equal(stopped(), true);
  assert.ok(control({ id, action: 'poll' }).error);
});

test('cancelling a phone link and reaching the time limit both stop the receiver', async t => {
  const first = await pair(t);
  assert.equal(first.control({ id, action: 'cancel' }).state, 'closed');
  assert.equal(first.stopped(), true);
  const second = await pair(t, 60);
  await setTimeout(90);
  assert.equal(second.stopped(), true);
  assert.ok(second.control({ id, action: 'poll' }).error);
});
