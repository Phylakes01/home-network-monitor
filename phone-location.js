(function () {
  'use strict';
  const status = document.getElementById('status');
  const send = document.getElementById('send');
  const fragment = location.hash.slice(1);
  history.replaceState(null, '', '/');
  if (!/^[0-9a-f]{64}$/.test(fragment) || !crypto.subtle || !navigator.geolocation) {
    status.textContent = 'Open the QR code in a browser with location support.';
    send.hidden = true;
    return;
  }
  const keyBytes = Uint8Array.from(fragment.match(/../g), hex => parseInt(hex, 16));
  let stop;
  function reset(message) {
    stop?.();
    stop = null;
    status.textContent = message;
    send.textContent = 'Try again';
  }
  window.addEventListener('pagehide', () => stop?.());
  send.addEventListener('click', () => {
    if (stop) return reset('Location cancelled.');
    send.textContent = 'Cancel';
    status.textContent = 'Finding a precise location…';
    stop = window.HomeLocation.findPosition(navigator.geolocation, (point) => {
      status.textContent = 'Current accuracy ±' + window.HomeLocation.accuracyMeters(point.accuracy) + ' m. Hold still…';
    }, async (fix, message) => {
      if (!fix) return reset(message);
      send.hidden = true;
      status.textContent = 'Sending one reading…';
      try {
        const key = await crypto.subtle.importKey('raw', keyBytes, 'AES-GCM', false, ['encrypt']);
        const iv = crypto.getRandomValues(new Uint8Array(12));
        const data = new TextEncoder().encode(JSON.stringify({ ...fix, sentAt: Date.now() }));
        const ciphertext = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, data);
        const response = await fetch('/fix', {
          method: 'POST', credentials: 'omit', redirect: 'error',
          headers: { 'Content-Type': 'application/octet-stream' },
          body: new Blob([iv, ciphertext]),
        });
        if (!response.ok) throw new Error();
        status.textContent = 'Sent · ±' + window.HomeLocation.accuracyMeters(fix.accuracy) + ' m. Check the map on your computer.';
      } catch {
        status.textContent = 'Check the computer. If no reading arrived, scan a new code.';
      }
    }, 5);
  });
})();
