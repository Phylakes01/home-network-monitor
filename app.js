(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const { inventory, layout } = window.HomeNet;
  const graph = $('graph'), diagram = $('diagram'), list = $('deviceList');
  const gateway = { id: 'router-1', name: 'Router 1', gateway: true };
  let viewer = false, stale = false, snapshot, selected, request, timer, coverage;
  let devices = [], lastRender, mapReady;
  const glyphs = {
    gateway: '<rect x="2" y="13" width="20" height="8" rx="2"/><path d="M5 13V5m14 8V5M6 17h.1M10 17h.1m4 0h4"/>',
    wifi: '<path d="M2 8a16 16 0 0 1 20 0M5.5 12a10.5 10.5 0 0 1 13 0M9 16a5 5 0 0 1 6 0"/><circle cx="12" cy="20" r=".9"/>',
    wired: '<path d="M3 5h18v11h-5v3H8v-3H3zM8 5v4m4-4v4m4-4v4"/>',
    device: '<rect x="2" y="4" width="20" height="14" rx="2"/><path d="M9 21h6m-3-3v3"/>',
    phone: '<rect x="6" y="2" width="12" height="20" rx="3"/><path d="M11 18h2"/>',
    laptop: '<rect x="4" y="4" width="16" height="13" rx="2"/><path d="M2 20h20"/>',
  };
  const element = (tag, cls, text) => {
    const el = document.createElement(tag);
    el.className = cls;
    if (text != null) el.textContent = text;
    return el;
  };
  function icon(key) {
    const el = element('span', 'icon');
    el.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true">' + glyphs[key] + '</svg>';
    return el;
  }
  function deviceIcon(d) {
    if (d.gateway) return 'gateway';
    const label = [d.devType, d.icon, d.name].join(' ');
    if (/phone|mobile|android|galaxy|redmi|iphone/i.test(label)) return 'phone';
    if (/laptop|notebook|macbook/i.test(label)) return 'laptop';
    if (/router|access point|switch/i.test(label)) return 'gateway';
    if (/desktop|computer|\bpc\b|tv/i.test(label)) return 'device';
    return d.medium === 'Wi-Fi' ? 'wifi' : d.medium === 'Wired' ? 'wired' : 'device';
  }
  function deviceButton(d, inGraph) {
    const button = element('button', inGraph ? 'node' : 'device-row');
    button.type = 'button';
    button.dataset.id = d.id;
    button.setAttribute('aria-pressed', String(selected === d.id));
    button.classList.toggle('gateway', !!d.gateway);
    const label = element('span', 'label');
    const title = element('strong', '', d.name);
    const address = d.ip || (viewer ? 'Protected' : 'IP unavailable');
    label.append(title, element('span', 'ip', address));
    const glyph = icon(deviceIcon(d));
    const status = stale ? (d.gateway ? 'Unavailable' : 'Online at last update') : snapshot ? 'Online' : 'Connecting';
    button.title = [d.name, address, d.medium, d.path, status].filter(Boolean).join(' · ');
    button.setAttribute('aria-label', button.title);
    button.append(glyph, label);
    if (!inGraph) {
      const medium = element('span', 'medium', d.medium);
      if (d.medium !== 'Unknown') medium.prepend(icon(d.medium === 'Wi-Fi' ? 'wifi' : 'wired'));
      button.append(medium);
    }
    button.addEventListener('click', () => select(selected === d.id ? null : d.id));
    return button;
  }

  function select(id) {
    const d = id === gateway.id ? gateway : devices.find(d => d.id === id);
    selected = d?.id;
    document.querySelectorAll('[data-id]').forEach(el => el.setAttribute('aria-pressed', String(el.dataset.id === selected)));
    $('details').hidden = !d;
    if (!d) return;
    $('detailsTitle').textContent = d.name;
    const pairs = [
      ['Status', stale ? (d.gateway ? 'Unavailable' : 'Online at last update') : snapshot ? 'Online' : 'Connecting'],
      ['IP address', d.ip || 'Unavailable'],
      ['Connection', d.gateway ? 'Main router' : d.medium],
      ['Path', d.path], ['Port', d.port], ['MAC address', viewer ? null : d.mac],
      ['Signal', Number.isFinite(d.rssi) ? d.rssi + ' dBm' : null],
    ];
    $('properties').replaceChildren(...pairs.filter(([,value]) => value).flatMap(([key,value]) =>
      [element('dt', '', key), element('dd', '', value)]));
  }
  $('closeDetails').onclick = () => select(null);
  window.addEventListener('keydown', e => { if (e.key === 'Escape') select(null); });

  function draw() {
    if (!graph.clientWidth || !graph.clientHeight) return;
    const { width, height, positions, vertical } = layout(devices, graph.clientWidth, graph.clientHeight);
    const first = !diagram.childElementCount;
    const offsetX = first ? 0 : graph.scrollLeft - (graph.scrollWidth - graph.clientWidth) / 2;
    const offsetY = first ? 0 : graph.scrollTop - (graph.scrollHeight - graph.clientHeight) / 2;
    const focus = diagram.contains(document.activeElement) && document.activeElement.dataset.id;
    diagram.style.width = width + 'px';
    diagram.style.height = height + 'px';
    const ns = 'http://www.w3.org/2000/svg';
    const lines = document.createElementNS(ns, 'svg');
    lines.setAttribute('aria-hidden', 'true');
    diagram.replaceChildren(lines);
    const center = [width / 2, height / 2];
    for (const d of [gateway, ...devices]) {
      const [x, y] = positions.get(d.id) || center;
      const node = deviceButton(d, true);
      node.style.left = x + 'px';
      node.style.top = y + 'px';
      diagram.append(node);
      if (focus === d.id) node.focus({ preventScroll: true });
      if (d.gateway) continue;
      const [px, py] = positions.get(d.parent) || center;
      const ax = vertical ? px : (x + px) / 2;
      const bx = vertical ? x : ax;
      const ay = vertical ? (y + py) / 2 : py;
      const by = vertical ? ay : y;
      const line = document.createElementNS(ns, 'path');
      line.setAttribute('d', 'M' + px + ' ' + py + ' C' + ax + ' ' + ay + ' ' + bx + ' ' + by + ' ' + x + ' ' + y);
      line.classList.toggle('wireless', d.medium === 'Wi-Fi');
      line.classList.toggle('unknown', d.path === 'Connection path unknown');
      lines.append(line);
    }
    graph.scrollLeft = (width - graph.clientWidth) / 2 + offsetX;
    graph.scrollTop = (height - graph.clientHeight) / 2 + offsetY;
  }
  new ResizeObserver(draw).observe(graph);

  function render() {
    $('connection').textContent = stale ? (snapshot ? 'Router 1 unavailable · Saved snapshot' : 'Router 1 unavailable')
      : 'Router 1 connected';
    document.body.classList.toggle('stale', stale);
    $('freshness').hidden = !snapshot;
    if (snapshot) {
      const time = new Date(snapshot.syncedAt);
      $('updated').dateTime = time.toISOString();
      $('updated').textContent = time.toLocaleString(undefined, {
        month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', second: '2-digit',
      });
    }
    gateway.ip = snapshot?.host;
    const signature = JSON.stringify([stale, gateway.ip, devices.map(d =>
      [d.id, d.name, d.ip, d.medium, d.port, d.path, d.parent, d.devType])]);
    if (lastRender !== signature) {
      lastRender = signature;
      $('count').textContent = snapshot ? devices.length : '—';
      $('unknownLegend').hidden = !devices.some(d => d.path === 'Connection path unknown');
      $('empty').hidden = devices.length > 0;
      $('empty').textContent = !snapshot ? 'No saved snapshot available.' :
        stale ? 'No active devices at the last update.' : 'No connected devices.';
      const focus = list.contains(document.activeElement) && document.activeElement.dataset.id;
      list.replaceChildren(...devices.map(d => deviceButton(d, false)));
      if (focus) [...list.children].find(el => el.dataset.id === focus)?.focus({ preventScroll: true });
      draw();
    }
    select(selected);
    coverage?.updateSignal();
  }

  async function get(url, options = {}) {
    const response = await fetch(url, { ...options, cache: 'no-store', signal: AbortSignal.timeout(24000) });
    if (!response.ok) throw new Error('Service unavailable');
    return response.json();
  }

  async function poll(force) {
    try {
      const result = await get(viewer ? '/api/viewer/snapshot' : '/api/router1-sync/devices' + (force ? '?force=1' : ''));
      const records = viewer ? result.syncedClients : result.devices;
      if (!Array.isArray(records) || !Number.isFinite(Date.parse(result.syncedAt))) throw new Error('Missing snapshot');
      const active = inventory(records);
      devices = active;
      snapshot = { devices, host: result.host, syncedAt: result.syncedAt };
      stale = !!result.stale || result.ok === false;
    } catch {
      stale = true;
    }
    render();
    return stale ? null : snapshot;
  }

  function refresh(force = false) {
    if (request) return request;
    clearTimeout(timer);
    request = poll(force).finally(() => {
      request = null;
      timer = setTimeout(refresh, 10000);
    });
    return request;
  }
  document.addEventListener('visibilitychange', () => { if (!document.hidden && lastRender) refresh(); });

  async function switchView() {
    const show = !viewer && location.hash === '#coverage';
    $('networkView').hidden = show;
    $('coverageView').classList.toggle('hidden', !show);
    $('coverageLink').hidden = viewer;
    $('networkLink').setAttribute('aria-current', show ? 'false' : 'page');
    $('coverageLink').setAttribute('aria-current', show ? 'page' : 'false');
    if (!show) {
      coverage?.hide();
      return;
    }
    if (!mapReady) {
      mapReady = get('/api/home-location', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}',
      }).catch(() => ({}));
    }
    const { pin } = await mapReady;
    if (location.hash !== '#coverage') return;
    if (!coverage) {
      coverage = window.WifiCoverage.create({
        homeLocation: pin,
        sync: () => refresh(true),
        getDevices: () => ({ available: !!snapshot && !stale, devices, time: snapshot?.syncedAt }),
      });
      coverage.updateRouters([
        { id: 'router-1', name: 'Router 1 (Main Router)', type: 'router' },
        { id: 'router-3', name: 'Router 3 (Wired AP)', type: 'router' },
      ]);
    }
    coverage.show();
  }

  async function start() {
    try {
      viewer = (await get('/api/health')).mode === 'viewer-readonly';
    } catch {
      stale = true;
      render();
      setTimeout(start, 10000);
      return;
    }
    window.addEventListener('hashchange', switchView);
    switchView();
    refresh();
  }
  start();
})();
