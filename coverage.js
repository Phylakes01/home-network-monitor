(function () {
  'use strict';

  const storageKey = (id) => 'homenet-survey-v2:' + id;
  const { phArea, phBounds, validPin, pinFromDevice, findPosition, areaMessage, accuracyMeters } =
    typeof module === 'object' && module.exports ? require('./location-fix.js') : window.HomeLocation;

  const validSignal = (value) => Number.isFinite(value) && value >= -120 && value < 0;
  const validTime = (value) => typeof value === 'string' && Number.isFinite(Date.parse(value));
  const bandsFor = (id) => id === 'router-3' ? ['24'] : ['24', '5'];
  const bandLabel = (band) => band === '24' ? '2.4 GHz' : '5 GHz';

  function validReading(id, reading) {
    if (!validPin(reading) || !bandsFor(id).includes(reading.band) || !validTime(reading.time)) return false;
    if (reading.source === 'absent') return reading.rssi === null;
    if (reading.source === 'router' && id !== 'router-1') return false;
    return ['manual', 'router'].includes(reading.source) && validSignal(reading.rssi);
  }

  const factors = { open: 1, light: 0.7, concrete: 0.4 };
  function rangeSettings(data = {}) {
    const number = (n, min, max, fallback) => Number.isFinite(n) && n >= min && n <= max ? n : fallback;
    return { radius24: number(data.radius24, 1, 150, 45), radius5: number(data.radius5, 1, 150, 24),
      range24: data.range24 !== false, range5: data.range5 !== false,
      opacity: number(data.opacity, 0, 100, 18), walls: Object.hasOwn(factors, data.walls) ? data.walls : 'open' };
  }
  function radius(plan, band) {
    return Math.round(plan['radius' + band] * factors[plan.walls] * 10) / 10;
  }

  // Photon supports suggestions. For a private Nominatim service with autocomplete
  // enabled, set data-nominatim on the search form. Never autocomplete on the public endpoint.
  function placeUrl(text, endpoint) {
    const url = new URL(endpoint || 'https://photon.komoot.io/api/');
    if (url.hostname === 'nominatim.openstreetmap.org') throw new Error('Autocomplete requires a private endpoint');
    const [[s, w], [n, e]] = phBounds;
    const filters = endpoint ? { countrycodes: 'ph', bounded: '1', viewbox: [w,n,e,s], format: 'jsonv2', addressdetails: '1' }
      : { countrycode: 'PH', bbox: [w,s,e,n], lang: 'en' };
    url.search = new URLSearchParams({ q: text, limit: '7', ...filters });
    return url;
  }
  function places(data) {
    const result = new Map();
    for (const item of Array.isArray(data) ? data : data?.features || []) {
      const p = item?.properties;
      const code = p?.countrycode || item?.address?.country_code;
      if (String(code).toLowerCase() !== 'ph') continue;
      const point = p ? { lat: item.geometry?.coordinates?.[1], lng: item.geometry?.coordinates?.[0] }
        : { lat: Number(item.lat), lng: Number(item.lon) };
      if (!validPin(point)) continue;
      const parts = p ? [p.name, p.street, p.district, p.city, p.county, p.state] : item.display_name?.split(', ');
      const [name, ...area] = new Set((parts || []).filter(x => typeof x === 'string' && x.trim()));
      if (name) result.set(name + area.join(), { ...point, name, area: area.join(', ') });
    }
    return [...result.values()].slice(0, 5);
  }

  function setupSearch(form, field, results, status, onPick, onType) {
    const cache = new Map();
    let timer, current;
    function close() {
      clearTimeout(timer);
      current?.abort();
      current = null;
      results.replaceChildren();
      results.hidden = status.hidden = true;
    }
    function say(text) {
      status.textContent = text;
      status.hidden = false;
    }
    async function search() {
      close();
      const text = field.value.trim().replace(/\s+/g, ' ');
      if (text.length < 2) return say('Enter at least two characters.');
      const controller = new AbortController();
      current = controller;
      const timeout = setTimeout(() => controller.abort(), 9000);
      try {
        const key = text.toLowerCase();
        if (!cache.has(key)) {
          say('Finding places…');
          const response = await fetch(placeUrl(text, form.dataset.nominatim), {
            signal: controller.signal, credentials: 'omit', referrerPolicy: 'no-referrer',
          });
          if (!response.ok) throw new Error();
          const matches = places(await response.json());
          if (current !== controller) return;
          if (cache.size >= 30) cache.delete(cache.keys().next().value);
          cache.set(key, matches);
        }
        const matches = cache.get(key);
        if (!matches.length) return say('No Philippine matches. Try adding the city or province.');
        status.hidden = true;
        for (const match of matches) {
          const choice = document.createElement('button');
          choice.type = 'button';
          choice.textContent = match.name;
          const detail = document.createElement('small');
          detail.textContent = match.area;
          choice.append(detail);
          choice.onclick = () => {
            field.value = match.name;
            close();
            field.blur();
            onPick(match);
          };
          results.append(choice);
        }
        results.hidden = false;
      } catch {
        if (current === controller) say('Search unavailable. Click the map or enter coordinates.');
      } finally {
        clearTimeout(timeout);
      }
    }
    field.oninput = () => {
      close();
      onType();
      if (field.value.trim().length >= 3) timer = setTimeout(search, 400);
    };
    form.onsubmit = event => {
      event.preventDefault();
      if (results.firstChild) results.firstChild.click();
      else search();
    };
    form.onkeydown = event => {
      if (event.key === 'Escape') { close(); field.focus(); }
      if (!results.hidden && ['ArrowDown', 'ArrowUp'].includes(event.key)) {
        event.preventDefault();
        const button = event.target;
        if (event.key === 'ArrowDown') (button === field ? results.firstChild : button.nextElementSibling || field).focus();
        else (button === field ? results.lastChild : button.previousElementSibling || field).focus();
      }
    };
    document.addEventListener('pointerdown', event => { if (!form.contains(event.target)) close(); });
    return close;
  }

  function readSettings(data, routerId) {
    let pin = null;
    if (data?.confirmed === true && validPin(data.pin) && data.pin.accuracy == null) {
      const { lat, lng, deviceAccuracy } = data.pin;
      pin = deviceAccuracy == null ? { lat, lng } : pinFromDevice({ lat, lng, accuracy: deviceAccuracy });
    }
    const readings = pin && Array.isArray(data.readings)
      ? data.readings.filter((r) => validReading(routerId, r)) : [];
    return { plan: rangeSettings(data?.plan || {}), confirmed: !!pin, pin, readings, show24: data?.show24 !== false, show5: data?.show5 !== false };
  }

  function wifiDevices(devices) {
    return (devices || []).filter(d => d.online === true && d.portType === 'WIFI' && d.mac && validSignal(d.rssi));
  }

  // A forced sync must still match the selected client and radio at capture time.
  function captureReading(data, device, previousSync) {
    // Compare two agent timestamps. A phone can have a different clock.
    if (!device || !validTime(data?.syncedAt) || !validTime(previousSync) ||
        Date.parse(data.syncedAt) <= Date.parse(previousSync)) return null;
    const fresh = wifiDevices(data.devices).find(d => d.mac === device.mac && d.port === device.port);
    return fresh ? { rssi: fresh.rssi, time: data.syncedAt } : null;
  }

  function farthest(readings, band) {
    return readings.reduce((best, item) => {
      if (item.band !== band || !validSignal(item.rssi)) return best;
      return !best || item.distance > best.distance ? item : best;
    }, null);
  }

  function parsePair(text) {
    const input = text.trim();
    const decimal = input.match(/^([+-]?\d+(?:\.\d+)?)[,\s]+([+-]?\d+(?:\.\d+)?)$/);
    if (decimal) return { lat: Number(decimal[1]), lng: Number(decimal[2]) };
    const parts = input.match(/^(\d+)°\s*(\d+)['′]\s*([\d.]+)["″]\s*N[,\s]*(\d+)°\s*(\d+)['′]\s*([\d.]+)["″]\s*E$/i);
    if (!parts) return null;
    const [, a,b,c,d,e,f] = parts.map(Number);
    if (Math.max(b,c,e,f) >= 60) return null;
    return { lat: a + b/60 + c/3600, lng: d + e/60 + f/3600 };
  }

  function create({ sync, getDevices, standalone = false, homeLocation = null }) {
    const $ = (id) => document.getElementById(id);
    const L = window.L;
    const select = $('coverageRouter');
    const root = $('coverageMap');
    const panel = $('settingsPanel');
    const toggle = $('mapSettings');
    function expand(open) {
      panel.hidden = !open;
      toggle.setAttribute('aria-expanded', String(open));
      $('coverageView').classList.toggle('editing', open);
      if (!open) {
        closeSearch();
        resetForm();
        if (!settings.pin && house) initialLocation();
      }
      map.invalidateSize({ animate: false });
      fit();
      draw();
    }
    const bounds = L.latLngBounds(phBounds);
    const map = L.map(root, {
      zoomControl: false, minZoom: 4, maxZoom: 22, zoomSnap: 0.25,
      maxBounds: bounds, maxBoundsViscosity: 1,
      zoomAnimation: false, doubleClickZoom: false,
    });
    map.attributionControl.setPrefix(false);
    L.control.scale({ imperial: false, maxWidth: 100 }).addTo(map);
    const tiles = L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxNativeZoom: 19, maxZoom: 22, noWrap: true, bounds,
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
    });
    const mask = L.polygon([
      [[-85, -180], [85, -180], [85, 180], [-85, 180]], phArea,
    ], { interactive: false, stroke: false, fillRule: 'evenodd', fillOpacity: 1, className: 'ph-mask' });
    const layers = L.layerGroup().addTo(map);
    const routerIcon = L.divIcon({
      className: 'coverage-marker', iconSize: [34, 34], iconAnchor: [17, 44],
      html: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M2 8a16 16 0 0 1 20 0M5.5 12a10.5 10.5 0 0 1 13 0M9 16a5 5 0 0 1 6 0"/><circle cx="12" cy="19.5" r="1" fill="currentColor"/></svg>',
    });

    const surveys = new Map();
    const client = $('surveyClient');
    const source = $('testSource');
    const status = $('deviceStatus');
    const locationLabel = $('locateDevice').querySelector('span');
    const phoneEnabled = !standalone && location.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(location.hostname);
    $('phoneGps').hidden = $('phoneInfo').hidden = !phoneEnabled;
    let phoneId, phoneTimer;
    let deviceFix, lastCenter, coverageOpen = false;
    let routerId, settings, draft, stopWatch, selectedMac;
    let street = false, tileError = false, mode = 'pin', generation = 0, routerList = '';
    const otherRouter = () => [...select.options].find(o => o.value !== routerId && surveys.get(o.value).pin);
    const home = () => surveys.get(otherRouter()?.value)?.pin;
    const house = validPin(homeLocation) ? homeLocation : null;
    const meters = (distance) => distance.toFixed(1) + ' m';
    const points = () => settings.readings.map((r, index) => ({
      ...r, index, distance: L.latLng(settings.pin).distanceTo(r),
    }));
    const enabled = (reading) => settings['show' + reading.band];
    const signalText = (reading) => reading.rssi === null ? 'No signal' : reading.rssi + ' dBm';
    const summary = (r) => bandLabel(r.band) + ' · ' + signalText(r) + ' · ' + meters(r.distance);
    const accuracyText = (point) => point?.deviceAccuracy ? ' · Device ±' + accuracyMeters(point.deviceAccuracy) + ' m' : '';
    const details = (r) => (r.source === 'router' ? 'Router 1' : 'Manual') + accuracyText(r) + ' · ' + new Date(r.time).toLocaleString();

    function save() {
      try {
        localStorage.setItem(storageKey(routerId), JSON.stringify(settings));
      } catch {
        $('surveyStatus').textContent = 'Browser storage unavailable. Changes last until reload.';
      }
    }

    const rangeLayers = L.layerGroup().addTo(map);
    const anchorPoint = () => mode === 'pin' && draft ? draft : settings.pin;
    function drawRanges() {
      rangeLayers.clearLayers();
      const pin = anchorPoint(), plan = settings.plan;
      $('legend5').hidden = routerId === 'router-3';
      $('range5Row').hidden = routerId === 'router-3';
      $('walls').value = plan.walls;
      $('wallFactor').textContent = '×' + factors[plan.walls].toFixed(1);
      $('opacity').value = plan.opacity;
      $('opacityValue').textContent = plan.opacity + '%';
      for (const band of bandsFor(routerId)) {
        const active = plan['range' + band];
        const distance = radius(plan, band);
        const legend = $('legend' + band);
        legend.querySelector('b').textContent = active ? distance + ' m' : 'Off';
        legend.classList.toggle('off', !active);
        const slider = $('radius' + band);
        $('range' + band).checked = active;
        slider.value = plan['radius' + band];
        slider.disabled = !active;
        slider.setAttribute('aria-valuetext', slider.value + ' m open air, ' + distance + ' m effective');
        $('meters' + band).textContent = distance + ' m';
        if (pin && active) {
          L.circle(pin, {
            className: 'range-ring band' + band, radius: distance,
            interactive: false, weight: 2.5, opacity: 1, fillOpacity: plan.opacity / 100,
            dashArray: band === '24' ? '8 6' : null,
          }).addTo(rangeLayers);
        }
      }
    }
    $('rangePanel').addEventListener('input', ({ target }) => {
      settings.plan[target.id] = target.type === 'checkbox' ? target.checked :
        target.type === 'range' ? target.valueAsNumber : target.value;
      drawRanges();
      save();
    });

    const lat = $('pinLat'), lng = $('pinLng');
    function syncCoordinates() {
      const point = mode === 'test' ? draft : anchorPoint();
      lat.value = point ? Number(point.lat.toFixed(8)) : '';
      lng.value = point ? Number(point.lng.toFixed(8)) : '';
      $('coordinateError').hidden = true;
    }
    function manualPin(point, refit = true) {
      if (mode === 'view' && validPin(point)) {
        begin('pin');
        refit = true;
      }
      if (deviceFix?.deviceAccuracy > 30) deviceFix = null;
      preview(point, refit);
    }
    for (const field of [lat, lng]) {
      field.addEventListener('input', () => {
        stopLocating();
        $('savePoint').disabled = true;
        $('coordinateError').hidden = true;
      });
      function applyCoordinates() {
        const point = { lat: lat.valueAsNumber, lng: lng.valueAsNumber };
        if (!validPin(point)) {
          $('coordinateError').hidden = false;
          $('savePoint').disabled = true;
          return;
        }
        manualPin(point);
      }
      field.addEventListener('change', () => {
        if (lat.value && lng.value) applyCoordinates();
        else $('coordinateError').hidden = false;
      });
      field.addEventListener('keydown', event => {
        if (event.key === 'Enter') { event.preventDefault(); applyCoordinates(); }
      });
    }
    const closeSearch = setupSearch($('placeForm'), $('placeQuery'), $('placeResults'), $('placeStatus'),
      point => {
        setStreet(true);
        manualPin(point);
        $('pinStatus').textContent = 'Place center selected. Drag the pin to the exact spot.';
      }, () => { if (stopWatch || phoneId) stopLocating(); });
    for (const field of [lat, lng, $('placeQuery')]) {
      field.addEventListener('paste', event => {
        const point = parsePair(event.clipboardData.getData('text'));
        if (!point) return;
        event.preventDefault();
        closeSearch();
        $('placeQuery').value = '';
        manualPin(point);
      });
    }

    const countryPadding = () => [16, map.getSize().y < 500 ? 48 : 32];
    function fit() {
      const anchor = anchorPoint();
      const locations = mode === 'pin' || panel.hidden ? [anchor].filter(Boolean) :
        [anchor, draft, ...settings.readings.filter(enabled)].filter(Boolean);
      if (!locations.length && home()) locations.push(home());
      if (!locations.length) {
        map.fitBounds(bounds, { animate: false, padding: countryPadding() });
        return;
      }
      const target = L.latLngBounds(locations);
      if (anchor) {
        const reach = Math.max(0, ...bandsFor(routerId).map(b => settings.plan['range' + b] ? radius(settings.plan, b) : 0));
        if (reach) target.extend(L.latLng(anchor).toBounds(reach * 2));
      }
      map.fitBounds(target, { maxZoom: 21, padding: [46, 54], animate: false });
    }

    function updateNote() {
      $('deviceLocation').hidden = !routerId;
      $('pinForm').hidden = mode === 'view' || !routerId;
      let note = '';
      if (!routerId) note = 'No Wi-Fi access points configured.';
      else if (street && tileError) note = 'Street map unavailable. Check your connection.';
      else if (phoneId) note = 'Waiting for phone location';
      else if (stopWatch && status.dataset.state === 'locating') note = 'Locating this device…';
      else if (!street && mode !== 'view' && !draft) note = 'Choose Street map to place a pin';
      else if (stopWatch && deviceFix) note = 'Refining device location…';
      else if (deviceFix && street && mode === 'view') note = 'Blue dot · This device';
      else if (draft) note = mode === 'test' ? 'Unsaved test point' : '';
      else if (!settings.pin && home()) note = 'Same house · Set this router’s pin';
      else if (street) note = mode === 'test' ? 'Tap the test location' : 'Click the map to position the router';
      $('mapNote').textContent = note;
      $('mapNote').hidden = !note || (panel.hidden && !tileError);
    }

    function draw() {
      layers.clearLayers();
      updateNote();
      if (!routerId) return;
      drawRanges();
      if (deviceFix && street) {
        L.circle(deviceFix, {
          radius: deviceFix.deviceAccuracy, interactive: false, color: '#126bde', className: 'accuracy-ring',
          weight: 1.5, fillOpacity: 0.12,
        }).addTo(layers);
        L.marker(deviceFix, {
          keyboard: false, interactive: false, zIndexOffset: -500,
          icon: L.divIcon({ className: 'location-dot', iconSize: [15, 15] }),
        }).addTo(layers);
      }
      const anchor = mode === 'pin' && draft ? draft : settings.pin;
      if (anchor) {
        const marker = L.marker(anchor, {
          icon: routerIcon, draggable: !panel.hidden && street && mode !== 'test', interactive: !panel.hidden && mode !== 'test',
          keyboard: false, title: select.selectedOptions[0].textContent,
        }).addTo(layers);
        const label = document.createElement('span');
        label.textContent = select.selectedOptions[0].textContent;
        marker.bindTooltip(label, { permanent: true, direction: 'top', offset: [0, -46], className: 'router-label' });
        marker.on('dragstart', stopLocating);
        marker.on('drag', () => rangeLayers.eachLayer(ring => ring.setLatLng(marker.getLatLng())));
        marker.on('dragend', () => manualPin(marker.getLatLng(), false));
      } else if (home()) {
        L.marker(home(), {
          interactive: false, keyboard: false,
          icon: L.divIcon({ className: 'survey-dot home-dot', iconSize: [12, 12] }),
        }).addTo(layers);
      }
      if (mode === 'pin' || panel.hidden) return;
      const visible = points().filter(enabled);
      const endpoints = new Set();
      for (const band of bandsFor(routerId)) {
        const last = farthest(visible, band);
        if (!last) continue;
        endpoints.add(last);
        // Show only the distance between two pins, never extrapolate across untested areas.
        L.polyline([settings.pin, last], {
          className: 'survey-line band' + band, dashArray: band === '24' ? '6 5' : null,
          weight: 2, interactive: false,
        }).addTo(layers);
      }
      for (const r of visible) {
        const icon = L.divIcon({
          className: 'survey-dot band' + r.band + (r.rssi === null ? ' absent' : ''),
          iconSize: [18, 18], html: r.rssi === null ? '×' : '',
        });
        const endpoint = endpoints.has(r) && mode === 'view';
        // Both bands are often tested at the same point. Keep their labels on opposite sides.
        const below = endpoint && r.band === '5';
        L.marker(r, { icon, title: summary(r), interactive: mode === 'view', keyboard: mode === 'view', zIndexOffset: 500 })
          .bindTooltip(endpoint ? signalText(r) + ' · ' + meters(r.distance) : summary(r), {
            permanent: endpoint, direction: below ? 'bottom' : endpoint ? 'top' : 'auto', offset: [0, below ? 8 : -8],
            className: 'survey-label band' + r.band,
          }).addTo(layers);
      }
      if (draft) {
        const marker = L.marker(draft, {
          draggable: street, zIndexOffset: 1000, icon: L.divIcon({ className: 'survey-dot draft', iconSize: [18, 18] }),
        }).addTo(layers);
        marker.on('dragstart', stopLocating);
        marker.on('dragend', () => preview(marker.getLatLng(), false));
      }
    }

    function renderResults() {
      const all = points();
      $('band5').hidden = routerId === 'router-3';
      for (const band of bandsFor(routerId)) {
        $('show' + band).checked = settings['show' + band];
        const last = farthest(all, band);
        $('readout' + band).textContent = last ? meters(last.distance) : '—';
      }
      $('surveyStatus').textContent = !settings.pin ? 'Confirm the router pin to start measuring.'
        : !all.length ? 'No test points yet. Record the signal at each location.'
        : 'Straight-line distance between pins. Only tested locations have readings.';
      const list = $('testPoints');
      list.replaceChildren();
      for (const reading of all.filter(enabled).reverse()) {
        const row = document.createElement('li');
        const focus = document.createElement('button');
        focus.type = 'button';
        focus.textContent = summary(reading);
        const stamp = document.createElement('small');
        stamp.textContent = details(reading);
        focus.append(stamp);
        focus.addEventListener('click', () => map.setView(reading, 21));
        const remove = document.createElement('button');
        remove.type = 'button';
        remove.textContent = '×';
        remove.setAttribute('aria-label', 'Remove ' + summary(reading));
        remove.addEventListener('click', () => {
          if (!window.confirm('Delete this test point?')) return;
          settings.readings.splice(reading.index, 1);
          renderResults();
          save();
          draw();
        });
        row.append(focus, remove);
        list.append(row);
      }
    }

    function syncSource() {
      const manual = source.value === 'manual';
      $('testDbm').hidden = $('testDbm').disabled = !manual;
      $('testHint').textContent = source.value === 'router'
        ? 'Keep the selected device at the test point. Saving requests a fresh RSSI reading.'
        : manual ? 'Enter the dBm reading from the test device on this router and band.'
        : 'Use only when you checked this band at the test point and found no signal.';
    }

    function updateSignal() {
      const snapshot = getDevices();
      const live = routerId === 'router-1' && snapshot.available;
      $('liveSection').hidden = !live;
      const devices = live ? wifiDevices(snapshot.devices) : [];
      if (selectedMac == null && devices.length === 1) selectedMac = devices[0].mac;
      const current = devices.find(d => d.mac === selectedMac);
      const options = devices.map(d => new Option((d.name || d.ip) + ' · ' + d.port, d.mac));
      if (!current) options.unshift(new Option(devices.length ? 'Select test device' : 'No signal readings', ''));
      client.replaceChildren(...options);
      client.value = current?.mac || '';
      client.disabled = !devices.length;
      $('liveSignal').textContent = current ? signalText(current) : '—';
      $('liveStatus').textContent = current && validTime(snapshot.time)
        ? 'RSSI at the router · ' + new Date(snapshot.time).toLocaleTimeString()
        : 'Choose an online Wi-Fi device with a signal reading.';
      source.options[0].disabled = !current;
      source.options[0].hidden = !live;
      if (mode !== 'test') source.value = current ? 'router' : 'manual';
      syncSource();
    }

    function showStatus(message, state) {
      status.textContent = message;
      status.dataset.state = state;
      status.hidden = !message;
    }

    function stopLocating() {
      closePhone();
      stopWatch?.();
      stopWatch = null;
      locationLabel.textContent = 'Detect My Location';
      if (deviceFix && deviceFix.deviceAccuracy <= 30) {
        showStatus('Device accuracy ±' + accuracyMeters(deviceFix.deviceAccuracy) + ' m', 'located');
      } else showStatus('', '');
      $('savePoint').disabled = !draft;
      updateNote();
    }

    function useFix(fix, message, fromPhone = false) {
      stopLocating();
      const candidate = pinFromDevice(fix);
      if (!candidate) {
        if (message?.includes('blocked')) deviceFix = null;
        showStatus(message || 'No precise reading received. Try again.', 'warning');
        draw();
        return;
      }
      deviceFix = candidate;
      if (mode === 'view') {
        if (L.latLng(settings.pin).distanceTo(candidate) > 150) map.setView(candidate, 18);
        else fit();
        draw();
      } else {
        preview(candidate);
      }
      showStatus((fromPhone ? 'Phone' : 'Device') + ' accuracy ±' + accuracyMeters(candidate.deviceAccuracy) + ' m', 'located');
    }

    function prepareLocation() {
      generation++;
      deviceFix = null;
      // Keep the chosen router position until a precise replacement arrives.
      if (mode !== 'pin') draft = null;
      syncCoordinates();
      $('cancelPin').hidden = !settings.pin && !draft;
      $('savePoint').disabled = true;
      $('pinStatus').textContent = mode === 'test'
        ? 'Keep the device at the test point.'
        : 'Stand beside the router before confirming the pin.';
      setStreet(true);
      draw();
    }

    function locate() {
      if (!routerId || stopWatch || phoneId) return;
      prepareLocation();
      if (!window.isSecureContext || !navigator.geolocation?.watchPosition) {
        showStatus('Location needs HTTPS or localhost with location access enabled.', 'warning');
        return;
      }
      showStatus('Locating this device… Allow location access if asked.', 'locating');
      locationLabel.textContent = 'Stop locating';
      stopWatch = findPosition(navigator.geolocation, (area) => {
        deviceFix = { lat: area.lat, lng: area.lng, deviceAccuracy: area.accuracy };
        showStatus(areaMessage(area.accuracy), 'warning');
        // A city-wide IP location must never become the AP or control the viewport.
        if (area.accuracy <= 500 && !anchorPoint() && !home()) {
          map.fitBounds(L.latLng(area).toBounds(area.accuracy * 2), { maxZoom: 18, padding: [30, 30], animate: false });
        }
        draw();
      }, useFix);
      updateNote();
    }

    async function phoneRequest(id, action) {
      const response = await fetch('/api/phone-location', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id, action }), keepalive: action === 'cancel',
        redirect: 'error', cache: 'no-store',
      });
      if (!response.ok) throw new Error('Restart HomeNet Monitor and open it on localhost to use phone GPS.');
      const data = await response.json();
      if (data.error) throw new Error(data.error);
      return data;
    }

    function closePhone() {
      if (!phoneId) return;
      const id = phoneId;
      phoneId = null;
      clearTimeout(phoneTimer);
      $('phoneCode').hidden = true;
      $('phoneCode').removeAttribute('src');
      $('phoneGps').textContent = 'Phone GPS';
      $('locateDevice').hidden = false;
      $('phoneInfo').hidden = false;
      phoneRequest(id, 'cancel').catch(() => {});
    }

    function pairPhone() {
      if (phoneId) return stopLocating();
      stopLocating();
      prepareLocation();
      const id = Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0')).join('');
      phoneId = id;
      $('phoneGps').textContent = 'Cancel phone link';
      $('locateDevice').hidden = true;
      $('phoneInfo').hidden = true;
      showStatus('Creating a temporary phone link…', 'locating');
      updateNote();
      async function request(action) {
        try {
          const data = await phoneRequest(id, action);
          if (phoneId !== id) return;
          if (data.state === 'received') return useFix(data.fix, '', true);
          if (data.qr) {
            $('phoneCode').src = data.qr;
            $('phoneCode').hidden = false;
          }
          if (data.state === 'waiting') {
            const seconds = Math.max(0, Math.ceil((data.expiresAt - Date.now()) / 1000));
            showStatus('Scan with your phone and tap “Share one location”. Expires in ' + seconds + ' s.', 'locating');
          }
          phoneTimer = setTimeout(() => request('poll'), 1200);
        } catch (error) {
          if (phoneId !== id) return;
          stopLocating();
          showStatus(error.message, 'warning');
        }
      }
      request('start');
    }

    function preview(point, refit = true) {
      if (!validPin(point)) {
        stopLocating();
        showStatus('Choose a position in the Philippines.', 'warning');
        draw();
        return;
      }
      draft = { lat: point.lat, lng: point.lng };
      if (point.deviceAccuracy) draft.deviceAccuracy = point.deviceAccuracy;
      stopLocating();
      $('cancelPin').hidden = !settings.pin && draft.lat === house?.lat && draft.lng === house?.lng;
      $('pinStatus').textContent = mode === 'test' ? 'Check the test device position.'
        : 'Confirm only if the pin is beside the router. Drag to adjust.';
      syncCoordinates();
      if (refit && mode === 'test') map.setView(draft, 20);
      else if (refit || map.getZoom() < 16) fit();
      draw();
    }

    function begin(nextMode) {
      generation++;
      deviceFix = null;
      mode = nextMode;
      draft = null;
      stopLocating();
      const testing = mode === 'test';
      const editing = mode === 'pin';
      const pin = settings.pin;
      $('savedLocation').hidden = !pin || mode !== 'view';
      $('savedPinStatus').textContent = 'Pin confirmed' + accuracyText(pin);
      $('pointTitle').textContent = testing ? 'Test position' : 'Router position';
      $('clearPin').hidden = !editing || !pin;
      $('cancelPin').hidden = !pin;
      $('savePoint').textContent = testing ? 'Save reading' : 'Save pin';
      $('savePoint').disabled = true;
      $('samePin').hidden = !editing || !(home() || house);
      $('samePin').textContent = home() ? 'Use ' + otherRouter().textContent.split(' (')[0] + ' pin' : 'Use home pin';
      $('pinStatus').textContent = testing
        ? 'Stand at the test point or tap it on the street map.'
        : home() ? 'Reuse the pin only if both routers share the same spot.'
        : 'Stand beside the router or tap its position on the street map.';
      $('testFields').hidden = $('testFields').disabled = !testing;
      $('testBand').options[2].disabled = routerId === 'router-3';
      $('testBand').value = routerId === 'router-3' ? '24' : '';
      $('testDbm').value = '';
      $('surveySection').hidden = testing || editing;
      $('rangePanel').hidden = testing;
      syncCoordinates();
      $('newPoint').hidden = !pin;
      updateSignal();
      renderResults();
      fit();
      draw();
    }

    function resetForm() {
      begin(settings.pin ? 'view' : 'pin');
    }

    function confirmPin(point) {
      const old = settings.pin;
      const changed = old && (!point || old.lat !== point.lat || old.lng !== point.lng);
      if (changed && settings.readings.length) {
        if (!window.confirm('Changing this router pin clears its test points. Continue?')) return;
        settings.readings = [];
      }
      settings.pin = point;
      settings.confirmed = !!point;
      resetForm();
      save();
    }

    async function record(point) {
      const reading = { ...point, band: $('testBand').value, source: source.value,
        time: new Date().toISOString(), rssi: null };
      if (reading.source === 'router') {
        const snapshot = getDevices();
        const chosen = wifiDevices(snapshot.devices).find(d => d.mac === client.value);
        const request = generation;
        $('savePoint').disabled = true;
        $('pinStatus').textContent = 'Reading signal from Router 1…';
        const data = chosen && await sync();
        if (generation !== request) return;
        $('savePoint').disabled = false;
        const result = captureReading(data, chosen, snapshot.time);
        if (!result || chosen.mac !== client.value || source.value !== 'router' ||
            reading.band !== $('testBand').value || point !== draft || stopWatch || phoneId) {
          $('pinStatus').textContent = 'No matching fresh reading. Check the selected device and try again.';
          return;
        }
        Object.assign(reading, result);
      } else if (reading.source === 'manual') {
        reading.rssi = $('testDbm').valueAsNumber;
      }
      if (!validReading(routerId, reading)) return;
      settings.readings.push(reading);
      settings['show' + reading.band] = true;
      resetForm();
      save();
    }

    function updateRouters(nodes, preferred) {
      const routers = nodes.filter((node) => node.type === 'router' && !node.wifiBroadcastOff);
      const signature = JSON.stringify(routers.map(({ id, name }) => [id, name]));
      const available = (id) => routers.some((node) => node.id === id);
      if (signature === routerList && (!available(preferred) || routerId === preferred)) {
        updateSignal();
        return;
      }
      routerList = signature;
      for (const { id } of routers) {
        if (surveys.has(id)) continue;
        let stored;
        try { stored = JSON.parse(localStorage.getItem(storageKey(id))); } catch { /* No saved survey. */ }
        surveys.set(id, readSettings(stored, id));
      }
      select.replaceChildren(...routers.map((node) => new Option(node.name, node.id)));
      if (available(preferred)) select.value = preferred;
      else if (available(routerId)) select.value = routerId;
      $('coverageView').classList.toggle('no-routers', !select.value);
      chooseRouter();
    }

    function chooseRouter() {
      const changed = routerId !== select.value;
      routerId = select.value;
      settings = surveys.get(routerId) || readSettings(null, routerId);
      resetForm();
      closeSearch();
      $('placeQuery').value = '';
      if (coverageOpen && changed && !settings.pin) initialLocation();
    }

    function initialLocation() {
      if (!routerId) return;
      if (!house) {
        expand(true);
        panel.querySelector('details').open = true;
        return locate();
      }
      setStreet(true);
      preview(house);
      $('samePin').hidden = true;
      $('pinStatus').textContent = 'Drag the pin to the router and save its position.';
    }

    function setStreet(active) {
      if (street === active) return;
      street = active;
      tileError = false;
      $('streetLayer').setAttribute('aria-pressed', String(active));
      $('gridLayer').setAttribute('aria-pressed', String(!active));
      root.classList.toggle('street-map', active);
      if (!active) {
        tiles.remove();
        mask.remove();
        deviceFix = null;
        stopLocating();
      }
      fit();
      if (active) {
        tiles.addTo(map);
        mask.addTo(map).bringToBack();
      }
      draw();
    }

    function resizeMap() {
      // Keep the archipelago in view even on tall, narrow phone screens.
      const atOverview = map.getZoom() === map.getMinZoom();
      map.setMinZoom(4); // getBoundsZoom would otherwise clamp to the old minimum.
      map.setMinZoom(map.getBoundsZoom(bounds, false, L.point(countryPadding()).multiplyBy(2)));
      if (atOverview) fit();
    }

    select.addEventListener('change', chooseRouter);
    client.addEventListener('change', () => {
      selectedMac = client.value;
      updateSignal();
    });
    source.addEventListener('change', syncSource);
    $('newPoint').addEventListener('click', () => { begin('test'); locate(); });
    $('editPin').addEventListener('click', () => { begin('pin'); preview(settings.pin); });
    toggle.addEventListener('click', () => expand(panel.hidden));
    window.addEventListener('keydown', e => {
      if (e.key === 'Escape' && coverageOpen && !panel.hidden) {
        expand(false);
        toggle.focus();
      }
    });
    $('samePin').addEventListener('click', () => preview(home() || house));
    $('locateDevice').addEventListener('click', () => stopWatch ? stopLocating() : locate());
    $('phoneGps').addEventListener('click', pairPhone);
    window.addEventListener('pagehide', stopLocating);
    $('gridLayer').addEventListener('click', () => setStreet(false));
    $('streetLayer').addEventListener('click', () => setStreet(true));
    $('fitCoverage').addEventListener('click', fit);
    $('zoomIn').addEventListener('click', () => map.zoomIn());
    $('zoomOut').addEventListener('click', () => map.zoomOut());
    tiles.on('tileerror', () => { tileError = true; updateNote(); });
    tiles.on('tileload', () => { tileError = false; updateNote(); });
    map.on('zoomend', updateNote);
    map.on('moveend', () => {
      const center = map.getCenter();
      if (validPin(center)) lastCenter = center;
      else if (lastCenter) {
        const previous = lastCenter;
        lastCenter = null;
        map.panTo(previous, { animate: false });
      }
    });
    map.on('dragstart', () => {
      if (stopWatch) stopLocating();
    });
    map.on('resize', ({ newSize }) => {
      if (!newSize.x || !newSize.y) return;
      resizeMap();
      if (settings.pin || draft) fit();
    });
    map.on('click', ({ latlng }) => {
      if (panel.hidden || !street || !routerId) return;
      manualPin(latlng, false);
    });
    $('pinForm').addEventListener('submit', (event) => {
      event.preventDefault();
      if (stopWatch || phoneId || $('savePoint').disabled || !validPin(draft)) return;
      if (mode === 'pin') {
        confirmPin(draft);
        if (mode === 'view') expand(false);
      }
      else if (mode === 'test') record(draft);
    });
    $('cancelPin').addEventListener('click', () => {
      resetForm();
      if (!settings.pin && house) initialLocation();
    });
    $('clearPin').addEventListener('click', () => {
      confirmPin(null);
      if (!settings.pin && house) initialLocation();
    });
    for (const key of ['show24', 'show5']) {
      $(key).addEventListener('change', () => {
        settings[key] = $(key).checked;
        renderResults();
        save();
        fit();
        draw();
      });
    }
    return {
      updateRouters, updateSignal,
      show() {
        if (coverageOpen) return;
        coverageOpen = true;
        map.invalidateSize();
        resizeMap();
        fit();
        draw();
        setStreet(true);
        if (!draft && !settings.pin) initialLocation();
        else if (panel.hidden) draw();
      },
      hide() {
        closeSearch();
        coverageOpen = false;
        generation++;
        deviceFix = null;
        stopLocating();
      },
    };
  }

  const api = { create, rangeSettings, radius, places, placeUrl, parsePair, validPin, pinFromDevice, readSettings, bandsFor, findPosition,
    farthest, wifiDevices, captureReading, validReading };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else window.WifiCoverage = api;
})();
