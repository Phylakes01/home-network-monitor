(function () {
  'use strict';

  const maxPinError = 30;
  // Map navigation envelope in the waters around the Philippines. Narrow the
  // southwest edge around Sabah, which a rectangular Leaflet bound includes.
  // Reference: https://download.geofabrik.de/asia/philippines.html (OSM, ODbL)
  const phArea = [
    [21.5, 119], [21.5, 123], [17, 125], [13, 127.1], [5.9, 127.1],
    [5.8, 126.4], [4.95, 125.6], [5.2, 124.5], [4.8, 120], [4.35, 120], [4.35, 119],
    [4.7, 119], [5.27, 119.58], [6, 118.83], [6, 118.33], [6.28, 117.97],
    [6.87, 117.97], [7.68, 117], [9, 116.5], [10.7, 113], [11.6, 113], [15, 118.5],
  ];
  const phBounds = [[4.5, 116.8], [21.2, 126.6]];

  function validPin(pin) {
    if (!Number.isFinite(pin?.lat) || !Number.isFinite(pin?.lng)) return false;
    if (pin.lat < phBounds[0][0] || pin.lat > phBounds[1][0] ||
        pin.lng < phBounds[0][1] || pin.lng > phBounds[1][1]) return false;
    let inside = false;
    for (let i = 0, j = phArea.length - 1; i < phArea.length; j = i++) {
      const [y, x] = phArea[i], [prevY, prevX] = phArea[j];
      if ((y > pin.lat) !== (prevY > pin.lat) &&
          pin.lng < x + (prevX - x) * (pin.lat - y) / (prevY - y)) inside = !inside;
    }
    return inside;
  }

  function areaMessage(accuracy) {
    const error = accuracy >= 1000 ? Math.ceil(accuracy / 100) / 10 + ' km' : Math.ceil(accuracy) + ' m';
    return accuracy > 500 ? 'Approximate network location (±' + error + '). Click the map or drag the pin to refine.'
      : 'Device accuracy ±' + error + '. Click the map to place the pin.';
  }

  const accuracyMeters = accuracy => Math.ceil(accuracy * 10) / 10;

  function pinFromDevice(fix, limit = maxPinError) {
    if (!validPin(fix) || !Number.isFinite(fix.accuracy) || fix.accuracy <= 0 || fix.accuracy > limit) return null;
    return { lat: fix.lat, lng: fix.lng, deviceAccuracy: fix.accuracy };
  }

  // Only use real samples. Give a GPS receiver time to improve a first fix.
  function findPosition(geolocation, progress, complete, limit = maxPinError) {
    let best, stopped = false, id;
    const stop = () => {
      if (stopped) return;
      stopped = true;
      if (id != null) geolocation.clearWatch(id);
      clearTimeout(deadline);
    };
    function finish(message) {
      if (stopped) return;
      stop();
      if (best && !pinFromDevice(best, limit)) complete(null, areaMessage(best.accuracy));
      else complete(best, message);
    }
    function sample({ coords, timestamp }) {
      if (stopped || !Number.isFinite(timestamp) || Math.abs(Date.now() - timestamp) > 10000) return;
      const point = { lat: coords.latitude, lng: coords.longitude, accuracy: coords.accuracy };
      if (!Number.isFinite(point.accuracy) || point.accuracy <= 0 ||
          !Number.isFinite(point.lat) || Math.abs(point.lat) > 90 ||
          !Number.isFinite(point.lng) || Math.abs(point.lng) > 180) return;
      if (best && point.accuracy >= best.accuracy) return;
      if (!validPin(point)) {
        best = null;
        return finish('Device location is outside the Philippines.');
      }
      best = point;
      if (best.accuracy <= limit) return finish();
      progress(best);
    }
    function failure(error) {
      if (error.code === 1) {
        best = undefined;
        finish('Location blocked. Allow location access for this site and try again.');
      } else if (error.code === 3) {
        if (!best) finish('Location timed out. Check location access and try again.');
      } else if (!best) {
        finish('Location unavailable. Check this device’s location settings and try again.');
      }
    }
    // A coarse first sample must not end the map watch while the radio refines it.
    const deadline = setTimeout(() => {
      if (!best || limit < maxPinError) finish('Location timed out. Check location access and try again.');
    }, 46000);
    try {
      id = geolocation.watchPosition(sample, failure, {
        enableHighAccuracy: true, maximumAge: 0, timeout: 15000,
      });
    } catch {
      queueMicrotask(() => failure({ code: 1 }));
    }
    return stop;
  }

  const api = { phArea, phBounds, validPin, pinFromDevice, findPosition, areaMessage, accuracyMeters };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else window.HomeLocation = api;
})();
