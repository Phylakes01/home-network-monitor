(function () {
  'use strict';

  const NL = window.NetworkLogic;
  const STORAGE_KEY = 'homenet-monitor-config-v6';
  const THEME_KEY = 'homenet-monitor-theme';
  const MAX_HISTORY = 30;
  const MAX_LOGS = 80;

  const state = {
    topology: NL.createWiredApTopology(),
    mode: 'checking', // 'checking' | 'live-agent' | 'browser-probe'
    agentInfo: null,
    networkInfo: null, // { hostname, pcIp, secondaryPcIps, adapterName, gatewayIp, interfaces, neighbors }
    arpNeighbors: [],
    probeResults: [], // Array<{ ip, source, alive, latencyMs, reason }>
    isProbingRouter3: false,
    r1SyncStatus: null, // { configured, host, username, autoSync, lastSyncAt, lastError }
    r1LastError: null,
    r1SyncedDevices: [],
    r1SyncSummary: null,
    r1ClientFilter: 'all', // 'all' | 'wifi' | 'wired'
    showOfflineOnMap: false,
    isSyncingRouter1: false,
    activeOpTab: 'patch', // 'patch' | 'wds' | 'r1clients'
    theme: 'light',
    selectedNodeId: 'router-1',
    lastSwappedIconNodeId: null,
    focusRouterId: '', // '' = Live (all routers), or 'router-1' | 'router-2' | 'router-3'
    isScanning: false,
    lastScanAt: null,
    refreshMs: 10000,
    refreshTimer: null,
    telemetry: {}, // { [nodeId]: { alive, latencyMs, ttl, reason, checkedAt, status } }
    history: {}, // { [nodeId]: Array<{ ts, alive, latencyMs }> }
    logs: [],
  };

  // DOM helpers
  const $ = (id) => document.getElementById(id);

  function escapeHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function formatTime(date = new Date()) {
    return date.toLocaleTimeString([], { hour12: false, hour: '2-digit', minute: '2-digit', second: '2-digit' });
  }

  function getThemePalette() {
    const isDark = state.theme === 'dark';
    return isDark
      ? {
          cardBg: '#09090b',
          cardBgSimFailed: '#241114',
          cardBgSimAffected: '#1a0e10',
          cardBorder: '#27272a',
          cardBorderSelected: '#fafafa',
          badgeBg: '#18181b',
          badgeBorder: '#27272a',
          badgeText: '#e4e4e7',
          textPrimary: '#fafafa',
          textSecondary: '#a1a1aa',
          textMuted: '#71717a',
          linkDefault: '#3f3f46',
          linkLanToLan: '#a1a1aa',
          pillBg: '#09090b',
          pillText: '#d4d4d8',
          gridLine: '#27272a',
          sparkStroke: '#fafafa',
          online: '#22c55e',
          onlineBg: 'rgba(34, 197, 94, 0.14)',
          onlineText: '#86efac',
          warning: '#f59e0b',
          warningBg: 'rgba(245, 158, 11, 0.14)',
          warningText: '#fcd34d',
          offline: '#ef4444',
          unconfigured: '#71717a',
          wds: '#a78bfa',
          wdsBg: 'rgba(167, 139, 250, 0.14)',
          wdsText: '#ddd6fe',
          wifi: '#38bdf8',
          wifiBg: 'rgba(56, 189, 248, 0.14)',
          wifiText: '#bae6fd',
          series: ['#3b82f6', '#22c55e', '#f59e0b', '#a855f7', '#f43f5e', '#14b8a6', '#e4e4e7'],
        }
      : {
          cardBg: '#ffffff',
          cardBgSimFailed: '#fef2f2',
          cardBgSimAffected: '#fff5f5',
          cardBorder: '#e4e4e7',
          cardBorderSelected: '#18181b',
          badgeBg: '#f4f4f5',
          badgeBorder: '#e4e4e7',
          badgeText: '#18181b',
          textPrimary: '#09090b',
          textSecondary: '#52525b',
          textMuted: '#71717a',
          linkDefault: '#d4d4d8',
          linkLanToLan: '#52525b',
          pillBg: '#ffffff',
          pillText: '#3f3f46',
          gridLine: '#e4e4e7',
          sparkStroke: '#18181b',
          online: '#16a34a',
          onlineBg: '#f0fdf4',
          onlineText: '#15803d',
          warning: '#d97706',
          warningBg: '#fffbeb',
          warningText: '#b45309',
          offline: '#dc2626',
          unconfigured: '#a1a1aa',
          wds: '#7c3aed',
          wdsBg: '#f5f3ff',
          wdsText: '#6d28d9',
          wifi: '#0284c7',
          wifiBg: '#f0f9ff',
          wifiText: '#0369a1',
          series: ['#2563eb', '#16a34a', '#d97706', '#9333ea', '#e11d48', '#0d9488', '#18181b'],
        };
  }

  function applyTheme(theme) {
    state.theme = theme === 'dark' ? 'dark' : 'light';
    document.documentElement.dataset.theme = state.theme;
    $('themeIconSun').classList.toggle('hidden', state.theme !== 'dark');
    $('themeIconMoon').classList.toggle('hidden', state.theme === 'dark');
    try {
      localStorage.setItem(THEME_KEY, state.theme);
    } catch {
      // Ignore storage errors
    }
  }

  function initTheme() {
    let saved = 'light';
    try {
      const stored = localStorage.getItem(THEME_KEY);
      if (stored === 'dark' || stored === 'light') {
        saved = stored;
      }
    } catch {
      // Default to light
    }
    applyTheme(saved);
  }

  function showToast(msg) {
    const el = $('toast');
    el.textContent = msg;
    el.classList.remove('hidden');
    clearTimeout(showToast._t);
    showToast._t = setTimeout(() => el.classList.add('hidden'), 3200);
  }

  function addLog(message, level = 'info') {
    state.logs.unshift({
      time: formatTime(),
      message,
      level,
    });
    if (state.logs.length > MAX_LOGS) {
      state.logs.length = MAX_LOGS;
    }
    renderEventLog();
  }

  function getNode(id) {
    return state.topology.nodes.find((n) => n.id === id) || null;
  }

  function getNodeStatus(node) {
    if (!node) return 'unknown';
    const hasIp = Boolean((node.ip || '').trim() || node.hasConfiguredIp);
    const t = state.telemetry[node.id];
    if (!hasIp) return 'unconfigured';
    if (!t) return 'unknown';
    return NL.classifyLatency(t.latencyMs, t.alive, hasIp, node.highLatencyMs || 80);
  }

  function formatStatusLabel(status) {
    switch (status) {
      case 'online':
        return 'Online';
      case 'degraded':
        return 'High Latency';
      case 'offline':
        return 'Offline';
      case 'unconfigured':
        return 'No IP Set';
      default:
        return 'Idle';
    }
  }

  function selectNode(nodeId) {
    if (!nodeId || !getNode(nodeId)) return;
    state.selectedNodeId = nodeId;
    $('deviceEditForm').dataset.boundNodeId = '';
    renderTopologySvg();
    renderRouterMatrix();
    renderInspector();
  }

  function setOperationsTab(tabName) {
    const requested = tabName === 'wds' ? 'wds' : tabName === 'r1clients' ? 'r1clients' : 'patch';
    state.activeOpTab = state.mode === 'viewer-readonly' && requested === 'wds' ? 'patch' : requested;
    const isPatch = state.activeOpTab === 'patch';
    const isWds = state.activeOpTab === 'wds';
    const isR1 = state.activeOpTab === 'r1clients';

    $('tabBtnPatch').classList.toggle('active', isPatch);
    $('tabBtnPatch').setAttribute('aria-selected', String(isPatch));
    $('tabPanelPatch').classList.toggle('hidden', !isPatch);

    $('tabBtnWds').classList.toggle('active', isWds);
    $('tabBtnWds').setAttribute('aria-selected', String(isWds));
    $('tabPanelWds').classList.toggle('hidden', !isWds);

    $('tabBtnR1Clients').classList.toggle('active', isR1);
    $('tabBtnR1Clients').setAttribute('aria-selected', String(isR1));
    $('tabPanelR1Clients').classList.toggle('hidden', !isR1);

    if (state.mode === 'viewer-readonly') {
      $('operationsTabHint').textContent = isPatch
        ? 'Live router port assignments (read-only public view)'
        : 'Live wired & wireless devices connected to Router 1 (privacy protected)';
      return;
    }

    $('operationsTabHint').textContent = isPatch
      ? 'Click any Blank port to plug in a new wired device'
      : isWds
      ? 'Inspect live Windows ARP neighbors and probe candidate IPs for missing routers'
      : 'Live wired & wireless devices synced directly from Router 1 (192.168.100.1)';

    if (isWds && state.mode === 'live-agent' && !state.networkInfo) {
      refreshArpDiscovery(false);
    }
    if (isR1 && state.mode === 'live-agent' && state.r1SyncedDevices.length === 0) {
      syncRouter1Clients(false);
    }
  }

  function stripSyncedFromTopology(topology) {
    return {
      ...topology,
      nodes: (topology?.nodes || []).filter((n) => !n.syncedFromRouter1),
      links: (topology?.links || []).filter((l) => !l.syncedFromRouter1),
    };
  }

  // Persistence
  function saveToLocalStorage() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(stripSyncedFromTopology(state.topology)));
    } catch {
      // Ignore storage quota / private mode errors
    }
  }

  async function persistTopology() {
    if (state.mode === 'viewer-readonly') return;
    saveToLocalStorage();
    if (state.mode === 'live-agent') {
      try {
        await fetch('/api/config', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ config: stripSyncedFromTopology(state.topology) }),
        });
      } catch {
        // Non-fatal if agent temporarily unavailable
      }
    }
  }

  function ensureRouter3WdsMetadata(topo) {
    const r3 = topo?.nodes?.find((n) => n.id === 'router-3');
    if (r3 && !r3.wdsBridging) {
      r3.wdsBridging = { enabled: !Boolean(r3.apMode), targetNodeId: 'router-1' };
    }
    if (topo && (!topo.stpProtection || typeof topo.stpProtection !== 'object')) {
      topo.stpProtection = { enabled: false, mode: 'rstp', rootBridgeId: 'router-1' };
    }
    if (topo && (!topo.iconOverrides || typeof topo.iconOverrides !== 'object')) {
      topo.iconOverrides = {};
    }
    return topo;
  }

  async function loadInitialTopology() {
    if (state.mode === 'live-agent') {
      try {
        const res = await fetch('/api/config', { cache: 'no-store' });
        if (res.ok) {
          const data = await res.json();
          if (data.config && NL.validateTopology(data.config).valid) {
            state.topology = ensureRouter3WdsMetadata(data.config);
            saveToLocalStorage();
            return;
          }
        }
      } catch {
        // Fallback to localStorage
      }
    }

    try {
      const saved = localStorage.getItem(STORAGE_KEY);
      if (saved) {
        const parsed = JSON.parse(saved);
        if (NL.validateTopology(parsed).valid) {
          state.topology = ensureRouter3WdsMetadata(parsed);
          return;
        }
      }
    } catch {
      // Fallback to Wired AP baseline
    }

    state.topology = NL.createWiredApTopology();
  }

  // Detect whether Node Live Agent or Public Read-Only Viewer is serving this page
  async function checkLiveAgent() {
    if (window.location.protocol !== 'http:' && window.location.protocol !== 'https:') {
      setMode('browser-probe', null);
      return false;
    }

    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 1800);
      const res = await fetch('/api/health', { cache: 'no-store', signal: controller.signal });
      clearTimeout(timer);
      if (res.ok) {
        const data = await res.json();
        if (data && data.mode === 'viewer-readonly') {
          setMode('viewer-readonly', data);
          return true;
        }
        if (data && data.ok) {
          setMode('live-agent', data);
          return true;
        }
      }
    } catch {
      // Fall through to browser probe mode
    }

    setMode('browser-probe', null);
    return false;
  }

  function setMode(mode, info) {
    state.mode = mode;
    state.agentInfo = info;

    const badge = $('modeBadgeBtn');
    const text = $('modeBadgeText');
    const banner = $('browserModeBanner');
    const autoDetectBtn = $('autoDetectBtn');
    const router1SyncBtn = $('router1SyncBtn');
    const shareViewerBtn = $('shareViewerBtn');
    const refreshArpBtn = $('refreshArpBtn');
    const syncR1NowBtn = $('syncR1NowBtn');
    const modalStatus = $('agentModalStatusText');

    document.body.classList.toggle('viewer-readonly', mode === 'viewer-readonly');
    badge.classList.remove('mode-checking', 'mode-live', 'mode-browser');

    if (mode === 'viewer-readonly') {
      badge.classList.add('mode-live');
      badge.title = 'Public Read-Only Viewer Mode (writes & sensitive data disabled)';
      text.textContent = 'Public Read-Only';
      banner.classList.add('hidden');
      autoDetectBtn.disabled = true;
      router1SyncBtn.disabled = true;
      shareViewerBtn.disabled = true;
      refreshArpBtn.disabled = true;
      syncR1NowBtn.disabled = true;
    } else if (mode === 'live-agent') {
      badge.classList.add('mode-live');
      text.textContent = 'Live ICMP Agent';
      banner.classList.add('hidden');
      autoDetectBtn.disabled = false;
      router1SyncBtn.disabled = false;
      shareViewerBtn.disabled = false;
      refreshArpBtn.disabled = false;
      syncR1NowBtn.disabled = false;
      modalStatus.innerHTML = `<strong>Current Mode:</strong> Connected to local Node.js Live ICMP Ping Agent on <code>${escapeHtml(
        info?.hostname || 'localhost'
      )}</code> (${escapeHtml(info?.platform || 'local')}).`;
    } else {
      badge.classList.add('mode-browser');
      text.textContent = 'Browser Mode';
      banner.classList.remove('hidden');
      autoDetectBtn.disabled = true;
      router1SyncBtn.disabled = true;
      shareViewerBtn.disabled = true;
      refreshArpBtn.disabled = true;
      syncR1NowBtn.disabled = true;
      modalStatus.innerHTML =
        '<strong>Current Mode:</strong> Standalone HTML Browser Mode (HTTP probe fallback only). Start the local agent below for real ICMP ping latency and Windows ARP discovery.';
    }
  }

  // Live ARP & Interface Discovery
  async function refreshArpDiscovery(showFeedback = false) {
    if (state.mode !== 'live-agent') {
      state.networkInfo = null;
      state.arpNeighbors = [];
      renderWdsAndArpPanel();
      return null;
    }

    const btn = $('refreshArpBtn');
    btn.disabled = true;
    try {
      const res = await fetch('/api/network-info', { cache: 'no-store' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const info = await res.json();
      state.networkInfo = info;
      state.arpNeighbors = Array.isArray(info.neighbors) ? info.neighbors : [];
      renderWdsAndArpPanel();
      if (showFeedback) {
        addLog(`ARP table refreshed: ${state.arpNeighbors.length} active LAN neighbor(s) found.`, 'info');
        showToast(`ARP refreshed (${state.arpNeighbors.length} neighbor${state.arpNeighbors.length === 1 ? '' : 's'})`);
      }
      return info;
    } catch (err) {
      if (showFeedback) {
        addLog(`ARP refresh failed: ${err.message}`, 'error');
        showToast('Failed to refresh ARP table.');
      }
      renderWdsAndArpPanel();
      return null;
    } finally {
      btn.disabled = state.mode !== 'live-agent';
    }
  }

  // Router 1 (Huawei ONT) Live Wired & Wireless Client Sync
  async function loadRouter1SyncStatus() {
    if (state.mode !== 'live-agent') return null;
    try {
      const res = await fetch('/api/router1-sync/status', { cache: 'no-store' });
      if (res.status === 404) {
        state.r1LastError =
          'Local server is running an older version (404 on /api/router1-sync). Restart start-monitor.bat and refresh.';
        return null;
      }
      if (!res.ok) return null;
      const status = await res.json();
      state.r1SyncStatus = status;
      if (status?.lastError) {
        state.r1LastError = status.lastError;
      }
      return status;
    } catch {
      return null;
    }
  }

  function applySyncedDevicesToTopology() {
    const base = stripSyncedFromTopology(state.topology);
    state.topology = NL.mergeRouter1SyncedDevices(base, state.r1SyncedDevices, {
      includeOffline: state.showOfflineOnMap,
      iconOverrides: base.iconOverrides || {},
    });

    // Seed initial telemetry for newly synced nodes if we haven't pinged them yet
    for (const node of state.topology.nodes) {
      if (!node.syncedFromRouter1) continue;
      if (!state.telemetry[node.id]) {
        state.telemetry[node.id] = {
          host: node.ip,
          alive: Boolean(node.routerReportedOnline),
          latencyMs: null,
          reason: node.routerReportedOnline ? null : 'Offline on Router 1',
          checkedAt: new Date().toISOString(),
          method: 'router1-sync',
        };
      }
    }
  }

  async function syncRouter1Clients(showFeedback = false, force = false) {
    if (state.mode !== 'live-agent') {
      if (showFeedback) {
        showToast('Start the Live Ping Agent first to sync devices from Router 1.');
      }
      renderRouter1ClientsPanel();
      return null;
    }
    if (state.isSyncingRouter1) return null;

    state.isSyncingRouter1 = true;
    const syncBtn = $('router1SyncBtn');
    const tabSyncBtn = $('syncR1NowBtn');
    syncBtn.disabled = true;
    tabSyncBtn.disabled = true;
    if (showFeedback) tabSyncBtn.textContent = 'Syncing...';

    try {
      const status = await loadRouter1SyncStatus();
      if (status && !status.configured) {
        renderRouter1ClientsPanel();
        if (showFeedback) openRouter1SyncModal();
        return null;
      }

      const res = await fetch(`/api/router1-sync/devices${force ? '?force=1' : ''}`, { cache: 'no-store' });
      if (res.status === 404) {
        throw new Error(
          'Local server is running an older version (404 on /api/router1-sync). Restart start-monitor.bat and refresh.'
        );
      }
      let data = null;
      try {
        data = await res.json();
      } catch {
        // Non-JSON response
      }
      if (!res.ok) {
        throw new Error(data?.error || `HTTP ${res.status}`);
      }

      state.r1LastError = null;
      state.r1SyncedDevices = Array.isArray(data?.devices) ? data.devices : [];
      state.r1SyncSummary = data?.summary || null;
      if (state.r1SyncStatus) {
        state.r1SyncStatus.lastSyncAt = data.syncedAt;
        state.r1SyncStatus.lastError = null;
      }

      applySyncedDevicesToTopology();
      renderAll();

      if (showFeedback) {
        const s = data.summary || { online: 0, total: state.r1SyncedDevices.length, wifiOnline: 0, wiredOnline: 0 };
        addLog(
          `Synced Router 1 (${data.host}): ${s.online}/${s.total} online (${s.wifiOnline} Wi-Fi, ${s.wiredOnline} Wired).`,
          'ok'
        );
        showToast(`Router 1 synced: ${s.online}/${s.total} online (${s.wifiOnline} Wi-Fi, ${s.wiredOnline} Wired)`);
      }
      return data;
    } catch (err) {
      state.r1LastError = err.message;
      if (state.r1SyncStatus) state.r1SyncStatus.lastError = err.message;
      if (showFeedback) {
        addLog(`Router 1 sync failed: ${err.message}`, 'error');
        showToast(`Router 1 sync failed: ${err.message}`);
      }
      renderRouter1ClientsPanel();
      return null;
    } finally {
      state.isSyncingRouter1 = false;
      syncBtn.disabled = state.mode !== 'live-agent';
      tabSyncBtn.disabled = state.mode !== 'live-agent';
      tabSyncBtn.textContent = 'Sync Router 1 Now';
    }
  }

  // Probing Engine
  async function browserProbeHost(nodeOrHost) {
    const host = typeof nodeOrHost === 'string' ? nodeOrHost.trim() : (nodeOrHost.ip || '').trim();
    const isInternet = typeof nodeOrHost === 'object' && nodeOrHost?.type === 'internet';
    const checkedAt = new Date().toISOString();

    if (!navigator.onLine && isInternet) {
      return {
        host,
        alive: false,
        latencyMs: null,
        ttl: null,
        reason: 'Browser reports offline',
        checkedAt,
        method: 'browser',
      };
    }

    const targetUrl =
      isInternet && (host === '1.1.1.1' || host === '8.8.8.8') ? `https://${host}/` : `http://${host}/`;

    const controller = new AbortController();
    const timeoutMs = 2000;
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const start = performance.now();

    try {
      await fetch(targetUrl, {
        mode: 'no-cors',
        cache: 'no-store',
        signal: controller.signal,
      });
      clearTimeout(timer);
      const latencyMs = Math.max(1, Math.round((performance.now() - start) * 10) / 10);
      return { host, alive: true, latencyMs, ttl: null, reason: null, checkedAt, method: 'browser-http' };
    } catch (err) {
      clearTimeout(timer);
      const elapsed = Math.round(performance.now() - start);
      const reason =
        err && err.name === 'AbortError'
          ? 'HTTP timeout (run Live Agent for ICMP)'
          : `No HTTP response (${elapsed}ms — run Live Agent for ICMP)`;
      return { host, alive: false, latencyMs: null, ttl: null, reason, checkedAt, method: 'browser-http' };
    }
  }

  function recordTelemetry(node, result) {
    const prevStatus = getNodeStatus(node);
    const nextStatus = NL.classifyLatency(result.latencyMs, result.alive, true, node.highLatencyMs || 80);

    state.telemetry[node.id] = {
      ...result,
      status: nextStatus,
    };

    if (!state.history[node.id]) state.history[node.id] = [];
    state.history[node.id].push({
      ts: Date.now(),
      alive: Boolean(result.alive),
      latencyMs: typeof result.latencyMs === 'number' ? result.latencyMs : null,
    });
    if (state.history[node.id].length > MAX_HISTORY) {
      state.history[node.id].shift();
    }

    if (prevStatus !== 'unknown' && prevStatus !== nextStatus) {
      const level = nextStatus === 'offline' ? 'error' : nextStatus === 'degraded' ? 'warn' : 'ok';
      const labelTarget = state.mode === 'viewer-readonly' ? node.name : `${node.name} (${node.ip})`;
      const detail =
        nextStatus === 'offline'
          ? `${labelTarget} went OFFLINE${state.mode !== 'viewer-readonly' && result.reason ? ` — ${result.reason}` : ''}`
          : nextStatus === 'degraded'
          ? `${labelTarget} high latency: ${result.latencyMs} ms`
          : `${labelTarget} is back ONLINE (${result.latencyMs} ms)`;
      addLog(detail, level);
    }
  }

  async function fetchViewerSnapshot() {
    if (state.mode !== 'viewer-readonly' || state.isScanning) return;
    state.isScanning = true;
    try {
      const res = await fetch('/api/viewer/snapshot', { cache: 'no-store' });
      if (!res.ok) {
        throw new Error(`Viewer snapshot unavailable (${res.status})`);
      }
      const data = await res.json();
      if (data?.topology) {
        state.topology = ensureRouter3WdsMetadata(data.topology);
        if (!getNode(state.selectedNodeId)) {
          state.selectedNodeId = state.topology.nodes[0]?.id || 'router-1';
        }
      }
      state.r1SyncedDevices = Array.isArray(data?.syncedClients) ? data.syncedClients : [];
      state.r1SyncSummary = data?.summary || null;
      state.r1SyncStatus = {
        configured: true,
        host: 'Protected',
        lastSyncAt: data?.syncedAt || data?.scannedAt || null,
        lastError: null,
      };
      const incomingTel = data?.telemetry || {};
      for (const node of state.topology.nodes || []) {
        const resItem = incomingTel[node.id];
        if (resItem) {
          recordTelemetry(node, resItem);
        }
      }
      state.lastScanAt = data?.scannedAt ? new Date(data.scannedAt) : new Date();
      renderAll();
    } catch (err) {
      addLog(`Viewer update failed: ${err.message}`, 'error');
    } finally {
      state.isScanning = false;
    }
  }

  function getFocusedScope(focusRouterId) {
    if (!focusRouterId) return null;
    const activeLinkIds = new Set();
    const activeNodeIds = new Set([focusRouterId]);
    const activeWdsNodeIds = new Set();

    for (const link of state.topology.links) {
      if (link.from === focusRouterId || link.to === focusRouterId) {
        activeLinkIds.add(link.id);
        activeNodeIds.add(link.from);
        activeNodeIds.add(link.to);
      }
    }

    const focusedNode = getNode(focusRouterId);
    if (focusedNode?.wdsBridging?.enabled && focusedNode.wdsBridging.targetNodeId) {
      activeWdsNodeIds.add(focusedNode.id);
      activeNodeIds.add(focusedNode.wdsBridging.targetNodeId);
    }

    return { focusRouterId, activeNodeIds, activeLinkIds, activeWdsNodeIds };
  }

  async function scanNodes(targetNodes = null) {
    if (state.mode === 'viewer-readonly') {
      return fetchViewerSnapshot();
    }
    if (state.isScanning) return;
    let pool = targetNodes;
    if (!pool) {
      const scope = getFocusedScope(state.focusRouterId);
      pool = scope
        ? state.topology.nodes.filter((n) => scope.activeNodeIds.has(n.id))
        : state.topology.nodes;
    }
    const configured = pool.filter((n) => (n.ip || '').trim() && NL.isValidHost(n.ip));

    if (configured.length === 0) {
      showToast('No devices have an IP configured yet.');
      return;
    }

    state.isScanning = true;
    const scanBtn = $('scanNowBtn');
    scanBtn.disabled = true;
    scanBtn.querySelector('span:last-child').textContent = 'Scanning...';

    try {
      if (state.mode === 'live-agent') {
        const hosts = [...new Set(configured.map((n) => n.ip.trim()))];
        const res = await fetch('/api/ping-batch', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ hosts }),
        });
        if (!res.ok) {
          throw new Error(`Agent returned HTTP ${res.status}`);
        }
        const payload = await res.json();
        for (const node of configured) {
          const item = payload.results?.[node.ip.trim()];
          if (item) {
            recordTelemetry(node, item);
          }
        }
      } else {
        const results = await Promise.all(configured.map((n) => browserProbeHost(n)));
        configured.forEach((node, idx) => recordTelemetry(node, results[idx]));
      }

      state.lastScanAt = new Date();
      renderAll();
    } catch (err) {
      addLog(`Scan failed: ${err.message}`, 'error');
      showToast(`Scan failed: ${err.message}`);
    } finally {
      state.isScanning = false;
      scanBtn.disabled = false;
      scanBtn.querySelector('span:last-child').textContent = 'Scan Now';
    }
  }

  async function probeRouter3Candidates() {
    if (state.isProbingRouter3) return;
    const candidates = NL.getRouter3ProbeCandidates(state.topology, state.arpNeighbors);
    if (candidates.length === 0) {
      showToast('No candidate IPs available to probe.');
      return;
    }

    state.isProbingRouter3 = true;
    const btn = $('probeRouter3Btn');
    btn.disabled = true;
    btn.textContent = 'Probing...';
    $('probeSummaryText').textContent = `Pinging ${candidates.length} candidate IP(s) across local subnets...`;

    try {
      const results = [];
      if (state.mode === 'live-agent') {
        const res = await fetch('/api/ping-batch', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ hosts: candidates.map((c) => c.ip) }),
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const payload = await res.json();
        for (const c of candidates) {
          const r = payload.results?.[c.ip];
          results.push({
            ip: c.ip,
            source: c.source,
            alive: Boolean(r?.alive),
            latencyMs: typeof r?.latencyMs === 'number' ? r.latencyMs : null,
            reason: r?.reason || null,
          });
        }
      } else {
        const probeList = await Promise.all(candidates.map((c) => browserProbeHost(c.ip)));
        candidates.forEach((c, idx) => {
          const r = probeList[idx];
          results.push({
            ip: c.ip,
            source: c.source,
            alive: Boolean(r?.alive),
            latencyMs: typeof r?.latencyMs === 'number' ? r.latencyMs : null,
            reason: r?.reason || null,
          });
        });
      }

      state.probeResults = results;
      const aliveCount = results.filter((r) => r.alive).length;
      addLog(
        `Candidate router IP probe completed: ${aliveCount}/${results.length} host(s) responded.`,
        aliveCount > 0 ? 'ok' : 'warn'
      );
      showToast(
        aliveCount > 0
          ? `${aliveCount} reachable candidate IP(s) found!`
          : 'No candidate IPs replied (Router 2 may share 192.168.1.1 or be on another subnet).'
      );
      renderProbeResults();
      if (state.mode === 'live-agent') {
        await refreshArpDiscovery(false);
      }
    } catch (err) {
      addLog(`Candidate IP probe failed: ${err.message}`, 'error');
      showToast(`Probe failed: ${err.message}`);
    } finally {
      state.isProbingRouter3 = false;
      btn.disabled = false;
      btn.textContent = 'Probe Common Router IPs';
    }
  }

  async function assignIpToNode(nodeId, ip) {
    const targetNode = getNode(nodeId);
    const cleanIp = String(ip || '').trim();
    if (!targetNode || !NL.isValidHost(cleanIp)) {
      showToast('Invalid target device or IP address.');
      return;
    }

    targetNode.ip = cleanIp;
    delete state.telemetry[targetNode.id];
    state.history[targetNode.id] = [];
    state.selectedNodeId = targetNode.id;
    $('deviceEditForm').dataset.boundNodeId = '';

    await persistTopology();
    addLog(`Assigned ${cleanIp} to ${targetNode.name}.`, 'ok');
    showToast(`Assigned ${cleanIp} to ${targetNode.shortName}`);
    renderAll();
    await scanNodes([targetNode]);
  }

  async function addPhoneToRouter1FromDiscovery(ip, mac = '') {
    const cleanIp = String(ip || '').trim();
    if (!NL.isValidHost(cleanIp)) {
      showToast('Invalid IP address.');
      return;
    }

    const cleanMac = String(mac || '').trim().toLowerCase().replace(/-/g, ':');
    const syncedMatch = (state.r1SyncedDevices || []).find(
      (d) =>
        (d.ip && d.ip.trim() === cleanIp) ||
        (cleanMac && d.mac && String(d.mac).trim().toLowerCase().replace(/-/g, ':') === cleanMac)
    );
    const fallbackSuffix = cleanIp.split('.').pop() || cleanIp;
    const phoneName = syncedMatch?.name && syncedMatch.name !== cleanIp ? syncedMatch.name : `Phone (${fallbackSuffix})`;

    try {
      const base = stripSyncedFromTopology(state.topology);
      const { topology, newNode } = NL.addWirelessDeviceToRouter(base, 'router-1', {
        name: phoneName,
        ip: cleanIp,
        mac: cleanMac,
        type: 'phone',
        icon: 'phone',
        portLabel: syncedMatch?.port || 'Wi-Fi',
      });
      state.topology = topology;
      applySyncedDevicesToTopology();
      state.selectedNodeId = newNode.id;
      $('deviceEditForm').dataset.boundNodeId = '';

      await persistTopology();
      addLog(`Connected ${newNode.name} (${cleanIp}) to Router 1 (Wi-Fi).`, 'ok');
      showToast(`${newNode.name} (${cleanIp}) added to Router 1 (Wi-Fi)!`);
      renderAll();
      await scanNodes([newNode]);
    } catch (err) {
      showToast(err.message);
    }
  }

  async function autoDetectLocalNetwork() {
    if (state.mode !== 'live-agent') {
      showToast('Start the Live Ping Agent first to auto-detect LAN IPs.');
      return;
    }

    try {
      const info = await refreshArpDiscovery(false);
      if (!info) throw new Error('Unable to read local network info');

      const changes = [];
      const r1 = getNode('router-1');
      const pc = getNode('pc');

      if (info.gatewayIp && r1) {
        r1.ip = info.gatewayIp;
        changes.push(`Router 1 -> ${info.gatewayIp}`);
      }
      if (info.pcIp && pc) {
        pc.ip = info.pcIp;
        if (Array.isArray(info.secondaryPcIps) && info.secondaryPcIps.length > 0) {
          pc.secondaryIps = info.secondaryPcIps;
          changes.push(`PC -> ${info.pcIp} (secondary: ${info.secondaryPcIps.join(', ')})`);
        } else {
          delete pc.secondaryIps;
          changes.push(`PC -> ${info.pcIp}`);
        }
      }

      if (changes.length === 0) {
        showToast('Could not detect active IPv4 gateway or LAN IP.');
        return;
      }

      await persistTopology();
      addLog(`Auto-detected local network: ${changes.join(', ')}`, 'ok');
      if (state.arpNeighbors.length > 0) {
        addLog(`ARP neighbors detected: ${state.arpNeighbors.map((n) => n.ip).join(', ')}`, 'info');
      }
      showToast(`Detected: ${changes.join(' | ')}`);
      $('deviceEditForm').dataset.boundNodeId = '';
      renderAll();
      await scanNodes();
    } catch (err) {
      addLog(`Auto-detect failed: ${err.message}`, 'error');
      showToast('Auto-detect failed.');
    }
  }

  // Topology Layout Calculation
  function computeTopologyLayout() {
    const layout = NL.computeTopologyLayout(state.topology);
    return {
      positions: new Map(Object.entries(layout.positions)),
      width: layout.width,
      height: layout.height,
      cardW: layout.cardW,
      cardH: layout.cardH,
    };
  }

  function getStatusColor(status, palette = getThemePalette()) {
    switch (status) {
      case 'online':
        return palette.online;
      case 'degraded':
        return palette.warning;
      case 'offline':
        return palette.offline;
      case 'unconfigured':
        return palette.unconfigured;
      default:
        return palette.textMuted;
    }
  }

  function getNodeIconId(node) {
    return NL.resolveNodeIcon(node, state.topology?.iconOverrides || null);
  }

  function getNodeBadgeCode(node) {
    if (node.id === 'internet') return 'ISP';
    if (node.id === 'router-1') return 'R1';
    if (node.id === 'router-2') return 'R2';
    if (node.id === 'router-3') return 'R3';
    return '';
  }

  function renderIconPickerGrid(container, selectedIconId, uidPrefix) {
    if (!container) return;
    const expectedCount = NL.DEVICE_ICON_CATALOG.length;
    if (container.dataset.uidPrefix !== uidPrefix || container.children.length !== expectedCount) {
      container.dataset.uidPrefix = uidPrefix;
      container.innerHTML = NL.DEVICE_ICON_CATALOG.map((item) => {
        const isSelected = item.id === selectedIconId;
        const svgHtml = NL.renderDeviceIconSvg(item.id, {
          size: 30,
          status: 'online',
          uid: `${uidPrefix}-${item.id}`,
        });
        return `
          <button
            type="button"
            class="icon-picker-btn ${isSelected ? 'active' : ''}"
            role="radio"
            aria-checked="${isSelected ? 'true' : 'false'}"
            tabindex="${isSelected ? '0' : '-1'}"
            data-icon-choice="${escapeHtml(item.id)}"
            title="${escapeHtml(item.label)} — ${escapeHtml(item.description)}"
          >
            ${svgHtml}
            <span class="icon-picker-label">${escapeHtml(item.shortLabel)}</span>
          </button>
        `;
      }).join('');
      return;
    }

    container.querySelectorAll('[data-icon-choice]').forEach((btn) => {
      const isSelected = btn.dataset.iconChoice === selectedIconId;
      btn.classList.toggle('active', isSelected);
      btn.setAttribute('aria-checked', isSelected ? 'true' : 'false');
      btn.setAttribute('tabindex', isSelected ? '0' : '-1');
    });
  }

  function handleIconPickerKeydown(e, container, onSelect) {
    const keys = ['ArrowRight', 'ArrowDown', 'ArrowLeft', 'ArrowUp'];
    if (!keys.includes(e.key)) return;
    const buttons = [...container.querySelectorAll('[data-icon-choice]')];
    if (buttons.length === 0) return;
    const currentIdx = buttons.findIndex((b) => b === document.activeElement || b.getAttribute('aria-checked') === 'true');
    const step = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : -1;
    const nextIdx = (currentIdx + step + buttons.length) % buttons.length;
    const nextBtn = buttons[nextIdx];
    if (!nextBtn) return;
    e.preventDefault();
    nextBtn.focus();
    const iconId = nextBtn.dataset.iconChoice;
    if (iconId) onSelect(iconId);
  }

  async function setNodeIconLive(nodeId, iconId) {
    if (state.mode === 'viewer-readonly') return;
    const existing = getNode(nodeId);
    if (!existing || !NL.isValidIconId(iconId)) return;
    if (getNodeIconId(existing) === iconId && existing.icon === iconId) return;

    try {
      const { topology, node } = NL.setNodeIconInTopology(state.topology, nodeId, iconId);
      state.topology = topology;
      state.lastSwappedIconNodeId = node.id;

      renderTopologySvg();
      renderInspector();
      renderRouterMatrix();
      renderRouter1ClientsPanel();

      clearTimeout(setNodeIconLive._popTimer);
      setNodeIconLive._popTimer = setTimeout(() => {
        state.lastSwappedIconNodeId = null;
      }, 450);

      const meta = NL.getIconMeta(iconId);
      addLog(`Changed ${node.shortName || node.name} icon to ${meta.label}.`, 'info');
      showToast(`Icon updated live: ${node.shortName || node.name} → ${meta.label}`);
      await persistTopology();
    } catch (err) {
      showToast(err.message || 'Unable to change device icon.');
    }
  }

  // Renderers
  function renderWdsVisibilityBanner() {
    const r2 = getNode('router-2');
    const r3 = getNode('router-3');
    const banner = $('wdsVisibilityBanner');
    const desc = $('wdsBannerDesc');
    const tabBadge = $('wdsTabBadge');

    if (state.mode === 'viewer-readonly') {
      banner.classList.add('hidden');
      return;
    }

    const r2MissingIp = Boolean(r2 && !(r2.ip || '').trim());
    const wdsOn = Boolean(r3?.wdsBridging?.enabled);
    const r3MissingIp = Boolean(r3 && !(r3.ip || '').trim());
    const stp = NL.evaluateStpState(state.topology, state.telemetry);

    if (stp.enabled && stp.loopPrevented && !r2MissingIp && !r3MissingIp) {
      banner.classList.add('hidden');
      tabBadge.className = 'badge badge-success-soft';
      tabBadge.textContent = 'STP Protected';
    } else if (r2MissingIp || wdsOn || r3MissingIp) {
      banner.classList.remove('hidden');
      if (r2MissingIp && wdsOn) {
        desc.textContent =
          'Router 1 is at 192.168.100.1 and Router 3 is at 192.168.1.1. Turning Wi-Fi OFF on Router 2 does not remove its wired LAN IP—with DHCP/gateway still active, Router 2 may be at 192.168.100.100, on another subnet, or conflicting with 192.168.1.1. Router 3 also has WDS Bridging ON while wired to LAN 3.';
      } else if (r2MissingIp) {
        desc.textContent =
          'Router 2 has no IP configured yet. Turning Wi-Fi OFF does not delete its wired LAN IP—open the Finder tab to check ARP neighbors (e.g. 192.168.100.100) or isolate LAN 2 briefly to see its gateway IP.';
      } else {
        desc.textContent =
          'Router 3 is plugged into Router 2 LAN 3 (into its WAN-labeled port) while WDS Bridging to Router 1 is active—risking an Ethernet + Wi-Fi Layer-2 loop.';
      }
      tabBadge.className = 'badge badge-warning-soft';
      tabBadge.textContent = 'Alert';
    } else {
      banner.classList.add('hidden');
      tabBadge.className = 'badge badge-success-soft';
      tabBadge.textContent = 'AP Mode';
    }
  }

  function renderKpis() {
    const nodes = state.topology.nodes;
    const configured = nodes.filter((n) => (n.ip || '').trim() || n.hasConfiguredIp);
    const online = configured.filter((n) => {
      const s = getNodeStatus(n);
      return s === 'online' || s === 'degraded';
    });
    const unconfiguredCount = nodes.length - configured.length;

    $('kpiOnline').textContent = `${online.length} / ${configured.length}`;
    $('kpiOnlineSub').textContent =
      state.mode === 'viewer-readonly'
        ? `${online.length} device(s) online (live status)`
        : unconfiguredCount > 0
        ? `${unconfiguredCount} device(s) have no IP set`
        : 'All mapped devices have IPs configured';

    const wan = getNode('internet');
    const wanTel = wan ? state.telemetry[wan.id] : null;
    const wanStatus = getNodeStatus(wan);
    $('kpiWanLatency').textContent =
      wanTel && wanTel.alive && typeof wanTel.latencyMs === 'number'
        ? `${wanTel.latencyMs} ms`
        : wanStatus === 'offline'
        ? 'OFFLINE'
        : '-- ms';
    $('kpiWanLatency').style.color =
      wanStatus === 'offline'
        ? 'var(--status-offline-text)'
        : wanStatus === 'online'
        ? 'var(--status-online-text)'
        : '';
    $('kpiWanSub').textContent =
      state.mode === 'viewer-readonly'
        ? `Target: ISP Uplink · ${formatStatusLabel(wanStatus)}`
        : `Target: ${wan?.ip || 'Not set'} · ${formatStatusLabel(wanStatus)}`;

    const portSummary = NL.computePortSummary(state.topology);
    $('kpiPorts').textContent = `${portSummary.usedLan} / ${portSummary.totalLan}`;
    $('kpiPortsSub').textContent = `${portSummary.freeLan} blank LAN port(s) available`;

    if (state.mode === 'viewer-readonly') {
      $('kpiAlerts').textContent = 'Protected';
      $('kpiAlerts').style.color = 'var(--status-online-text)';
      $('kpiAlertsSub').textContent = 'Public read-only view (IPs & MACs hidden)';
    } else {
      const diagnostics = NL.evaluateWiringDiagnostics(state.topology);
      const warnings = diagnostics.filter((d) => d.severity === 'warning');
      $('kpiAlerts').textContent =
        warnings.length === 0 ? 'All Clear' : `${warnings.length} Warning${warnings.length === 1 ? '' : 's'}`;
      $('kpiAlerts').style.color =
        warnings.length > 0 ? 'var(--status-warning-text)' : 'var(--status-online-text)';
      $('kpiAlertsSub').textContent = warnings[0] ? warnings[0].title : 'No critical wiring conflicts';
    }

    $('lastScanLabel').textContent = state.lastScanAt ? `Last scan: ${formatTime(state.lastScanAt)}` : 'Last scan: Never';
  }

  function buildPacketGraphic(kind, stroke, bgFill) {
    if (kind === 'mail') {
      return `
        <rect x="-12" y="-8.5" width="24" height="17" rx="3.5" fill="${bgFill}" stroke="${stroke}" stroke-width="1.8" />
        <path d="M -10 -6.5 L 0 1.5 L 10 -6.5" fill="none" stroke="${stroke}" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" />
      `;
    }
    return `
      <circle cx="0" cy="0" r="13" fill="${bgFill}" stroke="${stroke}" stroke-width="1.7" />
      <path d="M -6.5 -5.5 L 7.5 0 L -6.5 5.5 L -3.5 0 Z" fill="${stroke}" />
      <path d="M -3.5 0 L 7.5 0" stroke="${bgFill}" stroke-width="1.2" stroke-linecap="round" />
    `;
  }

  function renderTopologySvg() {
    const svg = $('topologySvg');
    const palette = getThemePalette();
    const svgFont = '"Segoe UI", system-ui, -apple-system, BlinkMacSystemFont, Roboto, sans-serif';
    const { positions, width, height, cardW, cardH } = computeTopologyLayout();
    svg.setAttribute('viewBox', `0 0 ${width} ${height}`);

    const focusScope = getFocusedScope(state.focusRouterId);
    const stp = NL.evaluateStpState(state.topology, state.telemetry);

    document.querySelectorAll('[data-focus-router]').forEach((btn) => {
      const isActive = (btn.dataset.focusRouter || '') === state.focusRouterId;
      btn.classList.toggle('active', isActive);
    });

    const simBanner = $('simBanner');
    if (focusScope) {
      const focusedNode = getNode(state.focusRouterId);
      const ipLabel = state.mode === 'viewer-readonly' ? '' : focusedNode?.ip ? ` (${focusedNode.ip})` : '';
      $('simBannerText').textContent = `Showing ${focusedNode?.name || state.focusRouterId}${ipLabel} and its direct connections only — click "Live" to monitor all 3 routers together.`;
      simBanner.classList.remove('hidden');
    } else {
      simBanner.classList.add('hidden');
    }

    const defsParts = [
      `
      <filter id="cardShadow" x="-10%" y="-10%" width="120%" height="130%">
        <feDropShadow dx="0" dy="1" stdDeviation="2.5" flood-color="#000000" flood-opacity="${
          state.theme === 'dark' ? '0.45' : '0.08'
        }" />
      </filter>
    `,
    ];
    const linkParts = [];
    const packetParts = [];
    const labelParts = [];

    // Render wired links + animated packets (anchored cleanly at card edges)
    state.topology.links.forEach((link, linkIdx) => {
      const p1 = positions.get(link.from);
      const p2 = positions.get(link.to);
      if (!p1 || !p2) return;

      const fromNode = getNode(link.from);
      const toNode = getNode(link.to);
      const fromStatus = getNodeStatus(fromNode);
      const toStatus = getNodeStatus(toNode);

      const isLinkActive = !focusScope || focusScope.activeLinkIds.has(link.id);
      const isLinkBroken = fromStatus === 'offline' || toStatus === 'offline';

      const isLeftWing = Boolean(
        toNode?.parentRouterId === 'router-1' &&
          (toNode?.syncedFromRouter1 || toNode?.connectionMedium === 'wifi')
      );
      const isWifiLink = link.kind === 'wifi';

      const isWanCaution = link.kind === 'wan-caution' && !toNode?.apMode;

      let stroke = palette.linkDefault;
      let dash = '';
      let animatedClass = '';

      if (!isLinkActive) {
        stroke = palette.linkDefault;
      } else if (isWanCaution) {
        stroke = palette.warning;
        dash = '6 4';
      } else if (isLinkBroken) {
        stroke = palette.offline;
        dash = '5 5';
      } else if (isWifiLink) {
        stroke = palette.wifi;
        dash = '4 4';
      } else if (fromStatus === 'online' && toStatus === 'online') {
        stroke = palette.online;
        animatedClass = 'topo-link-animated';
      } else if (link.kind === 'lan-to-lan') {
        stroke = palette.linkLanToLan;
      }

      let x1, y1, x2, y2, pathD, revPathD;
      if (isLeftWing) {
        x1 = p1.x - cardW / 2;
        y1 = p1.y;
        x2 = p2.x + cardW / 2;
        y2 = p2.y;
        const ctrlX = (x1 + x2) / 2;
        pathD = `M ${x1} ${y1} C ${ctrlX} ${y1}, ${ctrlX} ${y2}, ${x2} ${y2}`;
        revPathD = `M ${x2} ${y2} C ${ctrlX} ${y2}, ${ctrlX} ${y1}, ${x1} ${y1}`;
      } else {
        x1 = p1.x;
        y1 = p1.y < p2.y ? p1.y + cardH / 2 : p1.y - cardH / 2;
        x2 = p2.x;
        y2 = p1.y < p2.y ? p2.y - cardH / 2 : p2.y + cardH / 2;
        const ctrlY = (y1 + y2) / 2;
        pathD = `M ${x1} ${y1} C ${x1} ${ctrlY}, ${x2} ${ctrlY}, ${x2} ${y2}`;
        revPathD = `M ${x2} ${y2} C ${x2} ${ctrlY}, ${x1} ${ctrlY}, ${x1} ${y1}`;
      }
      const midX = (x1 + x2) / 2;
      const midY = (y1 + y2) / 2;

      const pathId = `topo-link-${linkIdx}`;
      const revPathId = `topo-link-rev-${linkIdx}`;
      defsParts.push(`<path id="${pathId}" d="${pathD}" />`);
      defsParts.push(`<path id="${revPathId}" d="${revPathD}" />`);

      const linkOpacity = isLinkActive ? 1 : 0.18;
      linkParts.push(`<g opacity="${linkOpacity}">`);
      linkParts.push(`<path d="${pathD}" fill="none" stroke="${stroke}" stroke-width="2.4" stroke-opacity="0.34" />`);
      linkParts.push(
        `<path d="${pathD}" class="${animatedClass}" fill="none" stroke="${stroke}" stroke-width="2.4" ${
          dash ? `stroke-dasharray="${dash}"` : ''
        } />`
      );
      linkParts.push(`</g>`);

      // Animated packets: Mail envelope for download (upstream -> downstream), Paper airplane for upload (downstream -> upstream)
      if (isLinkActive && !isLinkBroken) {
        const bothOnline = fromStatus === 'online' && toStatus === 'online';
        const packetStroke =
          isWanCaution
            ? palette.warning
            : isWifiLink
            ? palette.wifi
            : bothOnline
            ? palette.online
            : palette.textPrimary;
        const downDur = bothOnline ? 2.6 : 3.8;
        const downOffset = ((linkIdx * 0.55) % downDur).toFixed(2);
        const upDur = bothOnline ? 2.3 : 3.4;
        const upOffset = ((linkIdx * 0.7 + 1.1) % upDur).toFixed(2);

        // Download packet (Mail)
        packetParts.push(`
          <g class="topo-packet" pointer-events="none">
            ${buildPacketGraphic('mail', packetStroke, palette.cardBg)}
            <animateMotion dur="${downDur}s" begin="-${downOffset}s" repeatCount="indefinite" rotate="0">
              <mpath href="#${pathId}" />
            </animateMotion>
          </g>
        `);

        // Upload packet (Paper Airplane)
        packetParts.push(`
          <g class="topo-packet" pointer-events="none">
            ${buildPacketGraphic('plane', packetStroke, palette.cardBg)}
            <animateMotion dur="${upDur}s" begin="-${upOffset}s" repeatCount="indefinite" rotate="auto">
              <mpath href="#${revPathId}" />
            </animateMotion>
          </g>
        `);
      }

      const labelText = link.label || `${link.fromPort} -> ${link.toPort}`;
      const pillW = Math.max(104, labelText.length * 7.8 + 24);
      const isWarnLabel = isLinkActive && isWanCaution;
      const isWifiLabel = isLinkActive && isWifiLink && !isLinkBroken;
      let labelX = midX;
      let labelY = midY;
      if (isLeftWing) {
        labelX = midX;
        labelY = midY - 22;
      } else if (Math.abs(x2 - x1) < 20) {
        labelX = midX + pillW / 2 + 22;
      } else if (x2 < x1 - 20) {
        labelX = midX - 24;
        labelY = midY - 22;
      } else {
        labelX = midX + 28;
        labelY = midY - 22;
      }
      const rightReserve = isLinkActive && isLinkBroken ? 26 : 8;
      labelX = Math.max(pillW / 2 + 8, Math.min(width - pillW / 2 - rightReserve, labelX));
      labelParts.push(`
        <g transform="translate(${labelX}, ${labelY})" opacity="${linkOpacity}">
          <rect x="${-pillW / 2}" y="-13" width="${pillW}" height="26" rx="13"
            fill="${isWarnLabel ? palette.warningBg : isWifiLabel ? palette.wifiBg : palette.pillBg}"
            stroke="${isWarnLabel ? palette.warning : isWifiLabel ? palette.wifi : palette.cardBorder}" stroke-width="1.2" />
          <text x="0" y="4.5" text-anchor="middle"
            fill="${isWarnLabel ? palette.warningText : isWifiLabel ? palette.wifiText : palette.pillText}"
            font-size="12.5" font-family="${svgFont}" font-weight="600">${escapeHtml(labelText)}</text>
          ${
            isLinkActive && isLinkBroken
              ? `<circle cx="${pillW / 2 + 14}" cy="0" r="9" fill="${palette.offline}" />
                 <text x="${pillW / 2 + 14}" y="4" text-anchor="middle" fill="#ffffff" font-size="11" font-family="${svgFont}" font-weight="700">✕</text>`
              : ''
          }
        </g>
      `);
    });

    // Render wireless WDS bridge overlay arcs (e.g. Router 3 <-> Router 1)
    state.topology.nodes.forEach((node, idx) => {
      if (!node.wdsBridging?.enabled || !node.wdsBridging.targetNodeId) return;
      const pFrom = positions.get(node.id);
      const pTo = positions.get(node.wdsBridging.targetNodeId);
      if (!pFrom || !pTo) return;

      const startX = pTo.x + cardW / 2;
      const startY = pTo.y;
      const endX = pFrom.x + cardW / 2;
      const endY = pFrom.y;
      const arcX = Math.min(width - 140, Math.max(startX, endX) + 68);
      const midY = (startY + endY) / 2;
      const curveMidX = 0.125 * startX + 0.75 * arcX + 0.125 * endX;
      const wdsPath = `M ${startX} ${startY} C ${arcX} ${startY}, ${arcX} ${endY}, ${endX} ${endY}`;
      const wdsRevPath = `M ${endX} ${endY} C ${arcX} ${endY}, ${arcX} ${startY}, ${startX} ${startY}`;
      const wdsPathId = `topo-wds-${idx}`;
      const wdsRevPathId = `topo-wds-rev-${idx}`;
      defsParts.push(`<path id="${wdsPathId}" d="${wdsPath}" />`);
      defsParts.push(`<path id="${wdsRevPathId}" d="${wdsRevPath}" />`);

      const isWdsActive = !focusScope || focusScope.activeWdsNodeIds.has(node.id);
      const isStpBlocked = stp.enabled && stp.blockedWdsNodeIds.includes(node.id);
      const isStpFailover = stp.enabled && stp.failoverActive && !isStpBlocked;
      const wdsFromStatus = getNodeStatus(node);
      const wdsToStatus = getNodeStatus(getNode(node.wdsBridging.targetNodeId));
      const isWdsBroken = isWdsActive && !isStpBlocked && (wdsFromStatus === 'offline' || wdsToStatus === 'offline');
      const wdsStroke = !isWdsActive
        ? palette.linkDefault
        : isStpBlocked
        ? palette.warning
        : isWdsBroken
        ? palette.offline
        : palette.wds;
      const wdsOpacity = isWdsActive ? (isStpBlocked ? 0.72 : 1) : 0.18;

      linkParts.push(
        `<path d="${wdsPath}" fill="none" stroke="${wdsStroke}" stroke-width="2.2" stroke-dasharray="${
          isStpBlocked ? '7 5' : '4 4'
        }" stroke-opacity="${isWdsActive ? (isStpBlocked ? 0.7 : 0.9) : 0.25}" />`
      );

      if (isWdsActive && !isWdsBroken && !isStpBlocked) {
        // Download (Router 1 -> Router 3): Mail
        packetParts.push(`
          <g class="topo-packet" pointer-events="none">
            ${buildPacketGraphic('mail', wdsStroke, palette.cardBg)}
            <animateMotion dur="3.4s" begin="-0.9s" repeatCount="indefinite" rotate="0">
              <mpath href="#${wdsPathId}" />
            </animateMotion>
          </g>
        `);
        // Upload (Router 3 -> Router 1): Paper Airplane
        packetParts.push(`
          <g class="topo-packet" pointer-events="none">
            ${buildPacketGraphic('plane', wdsStroke, palette.cardBg)}
            <animateMotion dur="3.0s" begin="-2.2s" repeatCount="indefinite" rotate="auto">
              <mpath href="#${wdsRevPathId}" />
            </animateMotion>
          </g>
        `);
      }

      const pillX = Math.min(width - 80, curveMidX + 86);
      const pillFill = isWdsBroken
        ? palette.cardBgSimFailed
        : isStpBlocked
        ? palette.warningBg
        : isWdsActive
        ? palette.wdsBg
        : palette.pillBg;
      const pillTextFill = isWdsBroken
        ? palette.offline
        : isStpBlocked
        ? palette.warningText
        : isWdsActive
        ? palette.wdsText
        : palette.pillText;
      const wdsPillLabel = isStpBlocked
        ? 'STP BLOCKED · Standby'
        : isStpFailover
        ? 'WDS Failover (FWD)'
        : 'WDS Wi-Fi Bridge';
      const wdsPillW = Math.max(148, wdsPillLabel.length * 7.4 + 26);
      labelParts.push(`
        <g transform="translate(${pillX}, ${midY})" opacity="${wdsOpacity}">
          <rect x="${-wdsPillW / 2}" y="-13" width="${wdsPillW}" height="26" rx="13" fill="${pillFill}" stroke="${wdsStroke}" stroke-width="1.2" />
          <text x="0" y="4.5" text-anchor="middle" fill="${pillTextFill}" font-size="11.5" font-family="${svgFont}" font-weight="700">${wdsPillLabel}</text>
          ${
            isWdsBroken
              ? `<circle cx="0" cy="-24" r="9" fill="${palette.offline}" />
                 <text x="0" y="-20" text-anchor="middle" fill="#ffffff" font-size="11" font-family="${svgFont}" font-weight="700">✕</text>`
              : ''
          }
        </g>
      `);
    });

    const nodeParts = [];
    for (const node of state.topology.nodes) {
      const pos = positions.get(node.id);
      if (!pos) continue;

      const realStatus = getNodeStatus(node);
      const isSelected = node.id === state.selectedNodeId;
      const isNodeActive = !focusScope || focusScope.activeNodeIds.has(node.id);
      const isFocusedPrimary = Boolean(focusScope && node.id === focusScope.focusRouterId);

      let statusBadgeText = '';
      const tel = state.telemetry[node.id];

      if (tel && tel.alive && typeof tel.latencyMs === 'number') {
        statusBadgeText = `${tel.latencyMs} ms`;
      } else if (realStatus === 'offline') {
        statusBadgeText = 'OFFLINE';
      } else if (realStatus === 'unconfigured') {
        statusBadgeText = 'NO IP';
      } else {
        statusBadgeText = 'IDLE';
      }

      const isNodeStpBlocked = stp.enabled && stp.blockedWdsNodeIds.includes(node.id);
      const isNodeStpRoot = stp.enabled && node.id === stp.rootBridgeId;
      const showWanCaution = Boolean(node.wanComboWarning && !node.apMode && !isNodeStpBlocked);

      const color = getStatusColor(realStatus, palette);
      const borderStroke =
        isSelected || isFocusedPrimary
          ? palette.cardBorderSelected
          : showWanCaution
          ? palette.warning
          : palette.cardBorder;

      const x = pos.x - cardW / 2;
      const y = pos.y - cardH / 2;

      const rawIp = (node.ip || '').trim();
      const subtitleLabel =
        state.mode === 'viewer-readonly'
          ? node.publicSubtitle || node.role || 'Protected'
          : rawIp || 'Click to set IP';
      const ipText =
        subtitleLabel.length > 18 ? subtitleLabel.slice(0, 17) + '…' : subtitleLabel;
      const badgeCode = getNodeBadgeCode(node);
      const pillTag = isNodeStpRoot
        ? 'STP ROOT'
        : isNodeStpBlocked
        ? node.apMode
          ? 'STP · AP'
          : 'STP BLK'
        : node.apMode && !node.wdsBridging?.enabled && !node.wanComboWarning
        ? 'WIRED AP'
        : node.apMode
        ? 'AP MODE'
        : node.wdsBridging?.enabled
        ? 'WDS + WAN'
        : node.wanComboWarning
        ? 'WAN PORT'
        : '';
      const isHealthyPill =
        pillTag === 'WIRED AP' || pillTag === 'AP MODE' || pillTag === 'STP ROOT' || pillTag === 'STP · AP';
      const pillBgColor = isHealthyPill ? palette.onlineBg : palette.warningBg;
      const pillStrokeColor = isHealthyPill ? palette.online : palette.warning;
      const pillTextColor = isHealthyPill ? palette.onlineText : palette.warningText;
      const iconId = getNodeIconId(node);
      const isJustSwapped = state.lastSwappedIconNodeId === node.id;
      const iconBoxSize = cardH >= 90 ? 50 : 46;
      const iconX = x + 11;
      const iconY = y + 8;
      const textX = iconX + iconBoxSize + 8;
      const maxTitleChars = badgeCode ? 12 : 15;
      const rawTitle = node.shortName || node.name;
      const displayTitle = rawTitle.length > maxTitleChars ? rawTitle.slice(0, maxTitleChars - 1) + '…' : rawTitle;
      const iconArtwork = NL.renderDeviceIconArtwork(iconId, {
        status: realStatus,
        wifiOff: Boolean(node.wifiBroadcastOff),
        uid: `topo-${node.id}`,
      });
      const statusDotY = y + cardH - 17;
      const statusTextY = statusDotY + 4.5;
      const pillY = y + cardH - 29;

      const hasRssi =
        state.mode !== 'viewer-readonly' &&
        (node.connectionMedium === 'wifi' || node.type === 'wifi-client') &&
        typeof node.rssi === 'number' &&
        Number.isFinite(node.rssi);
      const rssiTspan = hasRssi
        ? `<tspan fill="${node.rssi <= -75 ? palette.warningText : palette.textMuted}"> · ${node.rssi} dBm</tspan>`
        : '';

      nodeParts.push(`
        <g class="topo-node" data-node-id="${escapeHtml(node.id)}" data-node-icon="${escapeHtml(iconId)}" tabindex="0" role="button" aria-label="${escapeHtml(
        node.name
      )}" filter="url(#cardShadow)" opacity="${isNodeActive ? 1 : 0.24}">
          <rect class="node-card-bg" x="${x}" y="${y}" width="${cardW}" height="${cardH}" rx="10"
            fill="${palette.cardBg}"
            stroke="${borderStroke}" stroke-width="${isSelected || isFocusedPrimary ? 2.2 : 1.3}" />

          <rect x="${x + 2}" y="${y + 12}" width="4" height="${cardH - 24}" rx="2" fill="${color}" />

          <g class="topo-node-icon-slot ${isJustSwapped ? 'is-swapped' : ''}">
            <rect x="${iconX}" y="${iconY}" width="${iconBoxSize}" height="${iconBoxSize}" rx="8"
              fill="${palette.badgeBg}" stroke="${palette.badgeBorder}" stroke-width="1" />
            <svg x="${iconX + 2}" y="${iconY + 2}" width="${iconBoxSize - 4}" height="${iconBoxSize - 4}" viewBox="0 0 64 64" overflow="hidden">
              ${iconArtwork}
            </svg>
          </g>

          ${
            badgeCode
              ? `<rect x="${x + cardW - 35}" y="${y + 9}" width="26" height="17" rx="5" fill="${palette.badgeBg}" stroke="${palette.badgeBorder}" stroke-width="0.9" />
                 <text x="${x + cardW - 22}" y="${y + 21}" text-anchor="middle" fill="${palette.textSecondary}" font-size="9.5" font-family="${svgFont}" font-weight="700">${escapeHtml(
                  badgeCode
                )}</text>`
              : ''
          }

          <text x="${textX}" y="${y + 27}" fill="${palette.textPrimary}" font-size="14.5" font-family="${svgFont}" font-weight="700">${escapeHtml(
        displayTitle
      )}</text>

          <text x="${textX}" y="${y + 47}" fill="${rawIp ? palette.textSecondary : palette.textMuted}" font-size="13.2" font-family="${svgFont}" font-weight="600" style="font-variant-numeric: tabular-nums;">${escapeHtml(
        ipText
      )}</text>

          <circle cx="${x + 21}" cy="${statusDotY}" r="4.5" fill="${color}" />
          <text x="${x + 31}" y="${statusTextY}" fill="${palette.textSecondary}" font-size="12.5" font-family="${svgFont}" font-weight="600" style="font-variant-numeric: tabular-nums;">${escapeHtml(
        statusBadgeText
      )}${rssiTspan}</text>

          ${
            pillTag
              ? `<rect x="${x + cardW - 90}" y="${pillY}" width="80" height="21" rx="10.5" fill="${pillBgColor}" stroke="${pillStrokeColor}" stroke-width="1" />
                 <text x="${x + cardW - 50}" y="${pillY + 14}" text-anchor="middle" fill="${pillTextColor}" font-size="10.2" font-family="${svgFont}" font-weight="700">${escapeHtml(pillTag)}</text>`
              : ''
          }
        </g>
      `);
    }

    svg.innerHTML = `
      <defs>${defsParts.join('')}</defs>
      ${linkParts.join('')}
      ${labelParts.join('')}
      ${nodeParts.join('')}
      ${packetParts.join('')}
    `;
  }

  function renderRouterMatrix() {
    const container = $('routerMatrix');
    const routers = state.topology.nodes.filter((n) => n.type === 'router' && Array.isArray(n.ports));

    const html = routers
      .map((router) => {
        const routerStatus = getNodeStatus(router);
        const isSelected = router.id === state.selectedNodeId;
        const isDimmed = Boolean(state.focusRouterId && state.focusRouterId !== router.id);

        const portsHtml = router.ports
          .map((port) => {
            const target = port.connectedTo ? getNode(port.connectedTo) : null;
            const isBlank = !port.connectedTo;
            const targetStatus = isBlank ? 'blank' : getNodeStatus(target);
            const isCaution = port.role === 'wan-combo';
            const isUsb = port.role === 'usb';

            let tagHtml = '';
            if (port.role === 'wan') {
              tagHtml = `<span class="port-tag">ISP</span>`;
            } else if (port.role === 'wan-combo') {
              tagHtml = `<span class="port-tag wan">${router.wdsBridging?.enabled ? 'WAN · WDS' : 'WAN Label'}</span>`;
            } else if (port.role === 'lan-uplink') {
              tagHtml = `<span class="port-tag">Uplink</span>`;
            } else if (isUsb && isBlank) {
              tagHtml = state.mode === 'viewer-readonly' ? '' : `<span class="port-tag free">USB +</span>`;
            } else if (isUsb) {
              tagHtml = `<span class="port-tag usb">USB</span>`;
            } else if (isBlank) {
              tagHtml = state.mode === 'viewer-readonly' ? '' : `<span class="port-tag free">Blank +</span>`;
            }

            const targetText = isBlank
              ? isUsb
                ? state.mode === 'viewer-readonly'
                  ? 'Available USB Port'
                  : 'Blank — Click to connect Printer / Storage'
                : state.mode === 'viewer-readonly'
                  ? 'Available LAN Port'
                  : 'Blank — Click to assign device'
              : `${target ? target.name : port.description}${
                  state.mode !== 'viewer-readonly' && target && target.ip ? ` (${target.ip})` : ''
                }`;
            const targetIconHtml =
              !isBlank && target
                ? `<span class="port-device-icon" aria-hidden="true">${NL.renderDeviceIconSvg(getNodeIconId(target), {
                    size: 22,
                    status: targetStatus,
                    wifiOff: Boolean(target.wifiBroadcastOff),
                    uid: `port-${router.id}-${port.id}`,
                  })}</span>`
                : '';

            const jackHtml = isUsb
              ? `<span class="usb-jack" aria-hidden="true">
                   <span class="rj45-led ${escapeHtml(targetStatus)}"></span>
                   <span class="usb-slot"></span>
                 </span>`
              : `<span class="rj45-jack" aria-hidden="true">
                   <span class="rj45-led ${escapeHtml(targetStatus)}"></span>
                   <span class="rj45-pins"></span>
                 </span>`;

            return `
              <button
                type="button"
                class="port-tile ${isBlank ? 'blank' : ''} ${isCaution ? 'caution' : ''}"
                data-router-id="${escapeHtml(router.id)}"
                data-port-id="${escapeHtml(port.id)}"
                data-target-id="${escapeHtml(port.connectedTo || '')}"
                title="${escapeHtml(
                  isBlank
                    ? isUsb
                      ? `Click to connect a USB device (Printer / Storage) to ${router.shortName} ${port.label}`
                      : `Click to wire a device to ${router.shortName} ${port.label}`
                    : `Inspect ${target?.name || port.description}`
                )}"
              >
                ${jackHtml}
                ${targetIconHtml}
                <span class="port-info">
                  <span class="port-label-row">
                    <span class="port-name">${escapeHtml(port.label)}</span>
                    ${tagHtml}
                  </span>
                  <span class="port-target">${escapeHtml(targetText)}</span>
                </span>
              </button>
            `;
          })
          .join('');

        const routerIconHtml = NL.renderDeviceIconSvg(getNodeIconId(router), {
          size: 24,
          status: routerStatus,
          wifiOff: Boolean(router.wifiBroadcastOff),
          uid: `chassis-${router.id}`,
        });

        const chassisSub =
          state.mode === 'viewer-readonly'
            ? router.publicSubtitle || 'Protected Router'
            : `${(router.ip || '').trim() || 'No IP set'} · ${router.location || ''}`;

        return `
          <article class="router-chassis ${isSelected ? 'selected' : ''} ${isDimmed ? 'dimmed' : ''}">
            <div class="chassis-header" data-select-router="${escapeHtml(router.id)}">
              <div class="chassis-title-row">
                <span class="chassis-icon-wrap" aria-hidden="true">${routerIconHtml}</span>
                <div class="min-w-0">
                  <div class="chassis-title">${escapeHtml(router.name)}</div>
                  <div class="chassis-meta">${escapeHtml(chassisSub)}</div>
                </div>
              </div>
              <span class="status-pill ${escapeHtml(routerStatus)}">${escapeHtml(formatStatusLabel(routerStatus))}</span>
            </div>
            <div class="port-list">
              ${portsHtml}
            </div>
          </article>
        `;
      })
      .join('');

    container.innerHTML = html;
  }

  function renderWdsAndArpPanel() {
    const subtitle = $('arpMetaSubtitle');
    const tbody = $('arpTableBody');

    if (state.mode !== 'live-agent') {
      subtitle.textContent = 'Standalone Browser Mode cannot read Windows arp -a. Run node server.mjs or start-monitor.bat.';
      tbody.innerHTML = `<tr><td colspan="4" class="table-empty">Start the Live ICMP Agent to inspect active Windows ARP neighbors seen by this PC.</td></tr>`;
      renderProbeResults();
      return;
    }

    const info = state.networkInfo;
    if (!info) {
      subtitle.textContent = 'Reading local interfaces and ARP cache...';
      tbody.innerHTML = `<tr><td colspan="4" class="table-empty">Loading ARP neighbors...</td></tr>`;
      renderProbeResults();
      return;
    }

    const secIps = Array.isArray(info.secondaryPcIps) && info.secondaryPcIps.length > 0
      ? ` (+${info.secondaryPcIps.join(', ')})`
      : '';
    subtitle.textContent = `Host: ${info.hostname || 'PC'} · Adapter: ${info.adapterName || 'LAN'} (${
      info.pcIp || '--'
    }${secIps}) · Gateway: ${info.gatewayIp || '--'} · ${state.arpNeighbors.length} ARP neighbor(s)`;

    const classified = NL.classifyArpNeighbors(state.topology, state.arpNeighbors);
    if (classified.length === 0) {
      tbody.innerHTML = `<tr><td colspan="4" class="table-empty">No unicast ARP neighbors cached yet. Click Scan Now or Probe Common Router IPs.</td></tr>`;
      renderProbeResults();
      return;
    }

    tbody.innerHTML = classified
      .map((entry) => {
        const statusCell =
          entry.status === 'mapped'
            ? `<span class="badge badge-success-soft">${escapeHtml(entry.matchedNodeName)}</span>`
            : `<span class="badge badge-warning-soft">Unmapped LAN Host</span>`;

        const actionsHtml =
          entry.status === 'mapped'
            ? `<button type="button" class="btn btn-outline btn-xs" data-arp-focus="${escapeHtml(
                entry.matchedNodeId
              )}">Inspect</button>`
            : `<button type="button" class="btn btn-primary btn-xs" data-arp-add-phone-ip="${escapeHtml(
                entry.ip
              )}" data-arp-add-phone-mac="${escapeHtml(entry.mac || '')}">Phone (R1)</button>
               <button type="button" class="btn btn-outline btn-xs" data-arp-assign-ip="${escapeHtml(
                entry.ip
              )}" data-arp-assign-node="router-2">Set Router 2</button>
               <button type="button" class="btn btn-outline btn-xs" data-arp-assign-ip="${escapeHtml(
                 entry.ip
               )}" data-arp-assign-node="router-3">Set Router 3</button>
               <button type="button" class="btn btn-ghost btn-xs" data-arp-assign-ip="${escapeHtml(
                 entry.ip
               )}" data-arp-assign-node="tv-plus">Set TV Plus</button>`;

        return `
          <tr>
            <td class="mono">${escapeHtml(entry.ip)}</td>
            <td class="mono text-muted">${escapeHtml(entry.mac)}</td>
            <td>${statusCell}</td>
            <td class="text-right">
              <div class="table-actions">${actionsHtml}</div>
            </td>
          </tr>
        `;
      })
      .join('');

    renderProbeResults();
  }

  function getProbeTargetRouter() {
    const r2 = getNode('router-2');
    if (r2 && !(r2.ip || '').trim()) {
      return { id: 'router-2', shortCode: 'R2', label: 'Router 2' };
    }
    return { id: 'router-3', shortCode: 'R3', label: 'Router 3' };
  }

  function renderProbeResults() {
    const grid = $('probeResultsGrid');
    const summary = $('probeSummaryText');
    const target = getProbeTargetRouter();

    if (state.probeResults.length === 0) {
      const candidates = NL.getRouter3ProbeCandidates(state.topology, state.arpNeighbors);
      summary.textContent = `Click "Probe Common Router IPs" to ping ${candidates.length} candidate IPs (unmapped ARP hosts + common router defaults across 192.168.100.x, 192.168.1.x, 192.168.0.x) for ${target.label}.`;
      grid.innerHTML = '';
      return;
    }

    const aliveCount = state.probeResults.filter((r) => r.alive).length;
    summary.textContent =
      aliveCount > 0
        ? `Found ${aliveCount} reachable host(s) out of ${state.probeResults.length} probed. Click "Assign ${target.shortCode}" on the matching IP.`
        : `0 of ${state.probeResults.length} candidate IPs replied. ${target.label} may conflict with 192.168.1.1 or sit on another subnet.`;

    grid.innerHTML = state.probeResults
      .map(
        (item) => `
        <div class="probe-tile ${item.alive ? 'alive' : ''}">
          <div class="probe-tile-top">
            <span class="probe-ip">${escapeHtml(item.ip)}</span>
            <span class="badge ${item.alive ? 'badge-success-soft' : 'badge-outline'}">${
          item.alive ? `${item.latencyMs ?? '<1'} ms` : 'No reply'
        }</span>
          </div>
          <div class="probe-meta">
            <span>${escapeHtml(item.source)}</span>
            ${
              item.alive
                ? `<button type="button" class="btn btn-outline btn-xs" data-probe-assign-ip="${escapeHtml(
                    item.ip
                  )}" data-probe-assign-node="${escapeHtml(target.id)}">Assign ${escapeHtml(target.shortCode)}</button>`
                : ''
            }
          </div>
        </div>
      `
      )
      .join('');
  }

  function renderRouter1ClientsPanel() {
    const badge = $('r1ClientsTabBadge');
    const meta = $('r1SyncMetaSubtitle');
    const tbody = $('r1ClientsTableBody');

    document.querySelectorAll('[data-r1-filter]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.r1Filter === state.r1ClientFilter);
    });
    $('showOfflineSyncedToggle').checked = Boolean(state.showOfflineOnMap);

    const devices = state.r1SyncedDevices || [];
    const onlineCount = devices.filter((d) => d.online).length;
    const wifiOnline = devices.filter((d) => d.portType === 'WIFI' && d.online).length;
    const wiredOnline = devices.filter((d) => d.portType === 'ETH' && d.online).length;

    badge.textContent = `${onlineCount}/${devices.length}`;
    badge.className = `badge ${onlineCount > 0 ? 'badge-success-soft' : 'badge-secondary'}`;

    if (state.mode !== 'live-agent' && state.mode !== 'viewer-readonly') {
      meta.textContent = 'Standalone Browser Mode cannot connect to Router 1. Start node server.mjs / start-monitor.bat.';
      tbody.innerHTML = `<tr><td colspan="6" class="table-empty">Start the Live ICMP Agent to auto-sync wired &amp; wireless clients from Router 1.</td></tr>`;
      return;
    }

    if (state.mode !== 'viewer-readonly' && state.r1SyncStatus && !state.r1SyncStatus.configured) {
      meta.textContent = 'Router 1 credentials not configured yet — click "Credentials" to enter Router 1 login.';
      tbody.innerHTML = `<tr><td colspan="6" class="table-empty">Click "Credentials" to configure Router 1 live client sync.</td></tr>`;
      return;
    }

    const syncErr = state.r1LastError || state.r1SyncStatus?.lastError;
    if (syncErr) {
      meta.textContent = `Last sync error: ${syncErr}`;
    } else if (state.mode === 'viewer-readonly') {
      const timeStr = state.r1SyncStatus?.lastSyncAt ? formatTime(new Date(state.r1SyncStatus.lastSyncAt)) : formatTime(new Date());
      meta.textContent = `Live Router 1 clients (privacy protected) · Updated ${timeStr} · ${onlineCount} online (${wifiOnline} Wi-Fi, ${wiredOnline} Wired)`;
    } else if (state.r1SyncStatus?.lastSyncAt) {
      const timeStr = formatTime(new Date(state.r1SyncStatus.lastSyncAt));
      meta.textContent = `Synced from Router 1 (${state.r1SyncStatus.host}) at ${timeStr} · ${onlineCount}/${devices.length} online (${wifiOnline} Wi-Fi, ${wiredOnline} Wired)`;
    } else {
      meta.textContent = 'Waiting for first sync from Router 1 (192.168.100.1)...';
    }

    const filtered = devices.filter((d) => {
      if (state.r1ClientFilter === 'wifi') return d.portType === 'WIFI';
      if (state.r1ClientFilter === 'wired') return d.portType === 'ETH';
      return true;
    });

    if (filtered.length === 0) {
      tbody.innerHTML = `<tr><td colspan="6" class="table-empty">${
        syncErr
          ? escapeHtml(syncErr)
          : devices.length === 0
          ? 'No clients synced yet. Click "Sync Router 1 Now".'
          : 'No devices match this filter.'
      }</td></tr>`;
      return;
    }

    const r2Node = getNode('router-2');
    const r3Node = getNode('router-3');
    const r3WiredApActive = Boolean(
      r3Node?.apMode && !r3Node?.wdsBridging?.enabled && r2Node?.wifiBroadcastOff
    );

    tbody.innerHTML = filtered
      .map((dev, idx) => {
        const isWifi = dev.portType === 'WIFI';
        const cleanMac = String(dev.mac || '').trim().toLowerCase().replace(/-/g, ':');
        const matchedNode = NL.findMatchingTopologyNode(state.topology, dev);
        const iconId = matchedNode
          ? getNodeIconId(matchedNode)
          : NL.resolveNodeIcon(
              { name: dev.name, type: isWifi ? 'wifi-client' : 'device', mac: cleanMac, ip: dev.ip },
              state.topology?.iconOverrides || null
            );
        const isRoamedToR3 = Boolean(
          matchedNode?.roamedToRouter3 ||
            (r3WiredApActive &&
              !isWifi &&
              String(dev.port || '').trim().toUpperCase() === 'LAN1' &&
              (iconId === 'phone' ||
                /android|iphone|ipad|ios|galaxy|pixel|oppo|vivo|xiaomi|redmi|poco|realme|huawei|samsung|mobile|phone/i.test(
                  `${dev.devType || ''} ${dev.name || ''} ${dev.hostName || ''}`
                )))
        );
        const hasRssi =
          state.mode !== 'viewer-readonly' && typeof dev.rssi === 'number' && Number.isFinite(dev.rssi);
        const rssiHtml = hasRssi
          ? ` <span class="badge ${dev.rssi <= -75 ? 'badge-warning-soft' : 'badge-outline'}">${dev.rssi} dBm${
              dev.rssi <= -75 ? ' (Weak)' : ''
            }</span>`
          : '';
        const connLabel = isRoamedToR3
          ? 'Router 3 Wi-Fi (Roamed)'
          : isWifi
          ? `${dev.port}${dev.wifiMode ? ` · ${dev.wifiMode}` : ''}`
          : dev.port;
        const statusBadge = dev.online
          ? `<span class="badge badge-success-soft">Online</span>`
          : `<span class="badge badge-outline">Offline</span>`;
        const typeTag = isRoamedToR3
          ? `<span class="badge badge-success-soft">R3 Wi-Fi</span>`
          : isWifi
          ? `<span class="badge badge-secondary">Wi-Fi</span>`
          : `<span class="badge badge-outline">Wired</span>`;

        const clientIconHtml = NL.renderDeviceIconSvg(iconId, {
          size: 24,
          status: dev.online ? 'online' : 'offline',
          uid: `r1c-${idx}`,
        });
        const nameCellHtml = matchedNode
          ? `<button type="button" class="r1-client-name-btn" data-r1-inspect-node="${escapeHtml(
              matchedNode.id
            )}" title="Click to inspect & change icon">${clientIconHtml}<strong>${escapeHtml(dev.name)}</strong></button> ${typeTag}`
          : `<button type="button" class="r1-client-name-btn" data-r1-reveal-ip="${escapeHtml(
              dev.ip || ''
            )}" data-r1-reveal-mac="${escapeHtml(cleanMac)}" title="Click to show on map, inspect & change icon">${clientIconHtml}<strong>${escapeHtml(
              dev.name
            )}</strong></button> ${typeTag}`;

        return `
          <tr>
            <td>${nameCellHtml}</td>
            <td class="mono">${escapeHtml(dev.ip)}</td>
            <td class="mono text-muted">${escapeHtml(dev.mac || '--')}</td>
            <td class="mono">${escapeHtml(connLabel)}${rssiHtml}</td>
            <td>${statusBadge}</td>
            <td class="text-right mono text-muted">${escapeHtml(dev.duration || '--')}</td>
          </tr>
        `;
      })
      .join('');
  }

  function renderInspector() {
    const node = getNode(state.selectedNodeId) || state.topology.nodes[0];
    if (!node) return;
    state.selectedNodeId = node.id;

    const status = getNodeStatus(node);
    const tel = state.telemetry[node.id];
    const hist = state.history[node.id] || [];
    const stats = NL.calculateDeviceStats(hist);
    const currentIconId = getNodeIconId(node);

    const previewEl = $('inspectorIconPreview');
    const previewKey = `${node.id}|${currentIconId}|${status}|${Boolean(node.wifiBroadcastOff)}`;
    if (previewEl.dataset.renderKey !== previewKey) {
      previewEl.dataset.renderKey = previewKey;
      previewEl.innerHTML = NL.renderDeviceIconSvg(currentIconId, {
        size: 40,
        status,
        wifiOff: Boolean(node.wifiBroadcastOff),
        uid: `insp-prev-${node.id}`,
      });
    }
    if (state.lastSwappedIconNodeId === node.id) {
      previewEl.classList.remove('is-swapped');
      void previewEl.offsetWidth;
      previewEl.classList.add('is-swapped');
    } else {
      previewEl.classList.remove('is-swapped');
    }

    $('inspectorTitle').textContent = node.name;
    $('inspectorSubtitle').textContent = `${node.role || node.type} · ${node.location || 'Home LAN'}`;

    renderIconPickerGrid($('inspectorIconPicker'), currentIconId, 'insp-pick');

    const badge = $('inspectorStatusBadge');
    badge.className = `status-pill ${status}`;
    badge.textContent = formatStatusLabel(status);

    $('metricCurrent').textContent =
      tel && tel.alive && typeof tel.latencyMs === 'number'
        ? `${tel.latencyMs} ms`
        : status === 'offline'
        ? 'Offline'
        : '--';
    $('metricAvg').textContent = stats.avgMs !== null ? `${stats.avgMs} / ${stats.jitterMs ?? 0} ms` : '--';
    $('metricLoss').textContent = stats.samples > 0 ? `${stats.packetLossPct}% (${stats.samples})` : '--';
    $('inspectorLastError').textContent = tel && !tel.alive && tel.reason ? tel.reason : tel?.ttl ? `TTL ${tel.ttl}` : '';

    // WDS Switch row (visible for Router 3 or any router with wdsBridging metadata)
    const wdsRow = $('wdsSwitchRow');
    const wdsToggle = $('editWdsToggle');
    const wdsHint = $('editWdsHint');
    if (node.type === 'router' && (node.id === 'router-3' || node.wdsBridging)) {
      const enabled = Boolean(node.wdsBridging?.enabled);
      wdsRow.classList.remove('hidden');
      wdsToggle.setAttribute('aria-checked', String(enabled));
      wdsHint.textContent = enabled
        ? 'WDS is ON alongside the LAN 3 cable — keep STP Guard ON for standby failover, or turn WDS OFF for wired AP mode.'
        : 'WDS is OFF — Router 3 is tracked as a standard wired Access Point / secondary router.';
    } else {
      wdsRow.classList.add('hidden');
    }

    // Router 3 Access Point (AP) Mode Switch
    const apRow = $('apModeSwitchRow');
    const apToggle = $('editApModeToggle');
    const apLabel = $('editApModeLabel');
    const apHint = $('editApModeHint');
    if (node.type === 'router' && (node.id === 'router-3' || node.wanComboWarning)) {
      const apOn = Boolean(node.apMode);
      const hasWanCombo = Array.isArray(node.ports) && node.ports.some((p) => p.role === 'wan-combo');
      apRow.classList.remove('hidden');
      apToggle.setAttribute('aria-checked', String(apOn));
      apLabel.textContent = hasWanCombo
        ? 'Access Point (AP) Mode (LAN 1 / WAN Bridged)'
        : 'Wired Access Point (AP) Mode (LAN 1 Uplink)';
      apHint.textContent = hasWanCombo
        ? apOn
          ? 'AP Mode is active — LAN 1 (WAN) bridges cleanly without Double NAT or WAN firewall blocks.'
          : 'Enable once physical Router 3 is switched to Access Point (AP) Mode with DHCP OFF.'
        : apOn
        ? 'Wired AP Mode is active — connect Router 2 LAN 3 into Router 3 LAN 1 (not WAN) with WDS OFF & DHCP OFF for flat 192.168.100.x backhaul.'
        : 'Enable to track Router 3 as a Wired AP (DHCP OFF, WDS OFF) on Router 1\'s flat 192.168.100.x subnet.';
    } else {
      apRow.classList.add('hidden');
    }

    const form = $('deviceEditForm');
    if (form.dataset.boundNodeId !== node.id) {
      form.dataset.boundNodeId = node.id;
      $('editName').value = node.name || '';
      $('editIp').value = node.ip || '';
      $('editIp').placeholder = node.ipPlaceholder || 'e.g. 192.168.100.x';
      $('editLocation').value = node.location || '';
      $('editHighLatency').value = node.highLatencyMs || 60;
      $('editNotes').value = node.notes || '';
      $('editFormError').classList.add('hidden');
    }

    $('editIpHint').textContent = node.ipPlaceholder
      ? `Hint: ${node.ipPlaceholder}`
      : 'Leave blank to track physically without pinging.';
    $('unplugDeviceBtn').classList.toggle('hidden', Boolean(node.core || node.syncedFromRouter1));

    const adminLink = $('openAdminLink');
    const cleanIp = (node.ip || '').trim();
    if (node.type === 'router' && cleanIp && NL.isValidHost(cleanIp)) {
      adminLink.href = `http://${cleanIp}/`;
      adminLink.classList.remove('hidden');
    } else {
      adminLink.removeAttribute('href');
      adminLink.classList.add('hidden');
    }

    renderDeviceSparkline(hist);

    const relatedLinks = state.topology.links.filter((l) => l.from === node.id || l.to === node.id);
    const linksHtml = relatedLinks
      .map((l) => {
        const isFrom = l.from === node.id;
        const peer = getNode(isFrom ? l.to : l.from);
        const myPort = isFrom ? l.fromPort : l.toPort;
        const peerPort = isFrom ? l.toPort : l.fromPort;
        return `
          <div class="connection-item">
            <span><code>${escapeHtml(myPort)}</code> &harr; <strong>${escapeHtml(
          peer?.shortName || (isFrom ? l.to : l.from)
        )}</strong></span>
            <code>${escapeHtml(peerPort)}</code>
          </div>
        `;
      })
      .join('');
    $('inspectorLinksList').innerHTML = linksHtml || '<div class="text-muted">No links</div>';

    const impact = NL.computeDownstreamImpact(state.topology, node.id);
    const impactNames = impact.affectedIds.map((id) => getNode(id)?.shortName || id);
    const impactBox = $('inspectorImpactBox');
    if (impact.scope === 'wan-outage') {
      impactBox.innerHTML = `<strong>Outage Impact:</strong> All ${impactNames.length} local devices lose Internet access (local LAN remains active).`;
    } else if (impactNames.length > 0) {
      impactBox.innerHTML = `<strong>Downstream Blast Radius:</strong> If <em>${escapeHtml(
        node.shortName
      )}</em> goes offline, ${impactNames.length} device(s) lose upstream connectivity: <strong>${escapeHtml(
        impactNames.join(', ')
      )}</strong>.`;
    } else {
      impactBox.innerHTML = `<strong>Isolated Impact:</strong> Leaf node — going offline does not disconnect any other wired devices.`;
    }
  }

  function renderDeviceSparkline(hist) {
    const svg = $('deviceSparkline');
    const palette = getThemePalette();
    const w = 320;
    const h = 64;
    if (!hist || hist.length === 0) {
      svg.innerHTML = `<text x="${w / 2}" y="${h / 2 + 4}" text-anchor="middle" fill="${palette.textMuted}" font-size="12.5">Run a scan to record latency samples</text>`;
      return;
    }

    const validValues = hist.filter((e) => e.alive && typeof e.latencyMs === 'number').map((e) => e.latencyMs);
    const maxVal = Math.max(10, ...validValues) * 1.15;
    const stepX = hist.length > 1 ? (w - 16) / (hist.length - 1) : 0;

    const points = [];
    const markers = [];

    hist.forEach((entry, idx) => {
      const x = 8 + idx * stepX;
      if (entry.alive && typeof entry.latencyMs === 'number') {
        const y = h - 8 - (entry.latencyMs / maxVal) * (h - 16);
        points.push(`${x.toFixed(1)},${y.toFixed(1)}`);
        markers.push(`<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="2.4" fill="${palette.sparkStroke}" />`);
      } else {
        markers.push(`<circle cx="${x.toFixed(1)}" cy="${h - 8}" r="2.8" fill="${palette.offline}" />`);
      }
    });

    svg.innerHTML = `
      <line x1="8" y1="${h - 8}" x2="${w - 8}" y2="${h - 8}" stroke="${palette.gridLine}" stroke-width="1" />
      ${points.length > 1 ? `<polyline fill="none" stroke="${palette.sparkStroke}" stroke-width="1.75" points="${points.join(' ')}" />` : ''}
      ${markers.join('')}
    `;
  }

  function renderDiagnostics() {
    const list = $('diagnosticsList');
    const findings = NL.evaluateWiringDiagnostics(state.topology);

    if (findings.length === 0) {
      list.innerHTML = `<div class="diag-card"><div class="diag-title">Wiring Looks Healthy</div><p class="diag-detail">No configuration warnings detected.</p></div>`;
      return;
    }

    list.innerHTML = findings
      .map(
        (f) => `
        <article class="diag-card ${escapeHtml(f.severity)}" data-diag-node="${escapeHtml(f.nodeId || '')}">
          <div class="diag-head">
            <div class="diag-title">${escapeHtml(f.title)}</div>
            <span class="badge ${f.severity === 'warning' ? 'badge-warning-soft' : 'badge-secondary'}">${
          f.severity === 'warning' ? 'Warning' : 'Info'
        }</span>
          </div>
          <p class="diag-detail">${escapeHtml(f.detail)}</p>
          <p class="diag-rec"><strong>Tip:</strong> ${escapeHtml(f.recommendation)}</p>
        </article>
      `
      )
      .join('');
  }

  function renderHistoryChart() {
    const svg = $('historyChartSvg');
    const legend = $('chartLegend');
    const palette = getThemePalette();
    const w = 640;
    const h = 200;
    const padL = 42;
    const padR = 14;
    const padT = 14;
    const padB = 24;

    const tracked = state.topology.nodes.filter((n) => (state.history[n.id] || []).length > 0);
    if (tracked.length === 0) {
      legend.innerHTML = '';
      svg.innerHTML = `<text x="${w / 2}" y="${h / 2}" text-anchor="middle" fill="${palette.textMuted}" font-size="13">Latency timeline will appear once scan samples are collected</text>`;
      return;
    }

    let maxVal = 20;
    let maxLen = 2;
    for (const node of tracked) {
      const hist = state.history[node.id] || [];
      maxLen = Math.max(maxLen, hist.length);
      for (const e of hist) {
        if (e.alive && typeof e.latencyMs === 'number') {
          maxVal = Math.max(maxVal, e.latencyMs);
        }
      }
    }
    maxVal = Math.ceil((maxVal * 1.15) / 10) * 10;

    const plotW = w - padL - padR;
    const plotH = h - padT - padB;
    const gridLines = [0, 0.25, 0.5, 0.75, 1];
    const svgParts = [];

    for (const ratio of gridLines) {
      const y = padT + plotH * (1 - ratio);
      const val = Math.round(maxVal * ratio);
      svgParts.push(
        `<line x1="${padL}" y1="${y.toFixed(1)}" x2="${w - padR}" y2="${y.toFixed(1)}" stroke="${palette.gridLine}" stroke-width="1" />`
      );
      svgParts.push(
        `<text x="${padL - 6}" y="${(y + 4).toFixed(1)}" text-anchor="end" fill="${palette.textMuted}" font-size="11.5" font-family="ui-monospace, Consolas, monospace">${val}ms</text>`
      );
    }

    const legendItems = [];
    tracked.forEach((node, sIdx) => {
      const color = palette.series[sIdx % palette.series.length];
      const hist = state.history[node.id] || [];
      legendItems.push(
        `<span class="chart-legend-item"><i class="chart-swatch" style="background:${color}"></i>${escapeHtml(
          node.shortName
        )}</span>`
      );

      let segment = [];
      const flushSegment = () => {
        if (segment.length > 1) {
          svgParts.push(`<polyline fill="none" stroke="${color}" stroke-width="2" points="${segment.join(' ')}" />`);
        } else if (segment.length === 1) {
          const [cx, cy] = segment[0].split(',');
          svgParts.push(`<circle cx="${cx}" cy="${cy}" r="3" fill="${color}" />`);
        }
        segment = [];
      };

      const offset = maxLen - hist.length;
      hist.forEach((entry, idx) => {
        const x = padL + (maxLen > 1 ? ((idx + offset) / (maxLen - 1)) * plotW : plotW / 2);
        if (entry.alive && typeof entry.latencyMs === 'number') {
          const y = padT + plotH - (entry.latencyMs / maxVal) * plotH;
          segment.push(`${x.toFixed(1)},${y.toFixed(1)}`);
        } else {
          flushSegment();
          svgParts.push(
            `<circle cx="${x.toFixed(1)}" cy="${(padT + plotH).toFixed(1)}" r="3" fill="${palette.offline}" />`
          );
        }
      });
      flushSegment();
    });

    legend.innerHTML = legendItems.join('');
    svg.innerHTML = svgParts.join('');
  }

  function renderEventLog() {
    const container = $('eventLog');
    if (state.logs.length === 0) {
      container.innerHTML = `<div class="log-entry"><span class="log-time">--:--:--</span><span class="log-msg">No events yet.</span></div>`;
      return;
    }
    container.innerHTML = state.logs
      .map(
        (entry) => `
        <div class="log-entry level-${escapeHtml(entry.level)}">
          <span class="log-time">${escapeHtml(entry.time)}</span>
          <span class="log-msg">${escapeHtml(entry.message)}</span>
        </div>
      `
      )
      .join('');
  }

  function renderAll() {
    renderWdsVisibilityBanner();
    renderKpis();
    renderTopologySvg();
    renderRouterMatrix();
    renderWdsAndArpPanel();
    renderRouter1ClientsPanel();
    renderInspector();
    renderDiagnostics();
    renderHistoryChart();
    renderEventLog();
  }

  // Modals
  function openBlankPortModal(routerId, portId) {
    if (state.mode === 'viewer-readonly') return;
    const router = getNode(routerId);
    const port = router?.ports?.find((p) => p.id === portId);
    if (!router || !port) return;

    const isUsb = port.role === 'usb';
    const defaultType = isUsb ? 'printer' : 'device';

    $('addPortMode').value = 'wired';
    $('addPortRouterId').value = routerId;
    $('addPortId').value = portId;
    $('portModalTitle').textContent = isUsb ? 'Connect USB Device to Port' : 'Connect Device to Blank Port';
    $('portModalSub').textContent = isUsb
      ? `Connecting a USB device to ${router.name} — ${port.label} (Printer / Storage).`
      : `Plugging a wired device into ${router.name} — ${port.label} (currently Blank).`;
    $('addDeviceSubmitBtn').textContent = 'Connect Device';
    $('newDeviceName').value = '';
    $('newDeviceType').value = defaultType;
    $('newDeviceIcon').value = defaultType;
    renderIconPickerGrid($('newDeviceIconPicker'), defaultType, 'new-dev-pick');
    $('newDeviceIp').value = '';
    $('newDeviceNotes').value = '';
    $('addDeviceError').classList.add('hidden');
    $('portModalBackdrop').classList.remove('hidden');
    $('newDeviceName').focus();
  }

  function openAddRouter1PhoneModal() {
    $('addPortMode').value = 'wifi-router';
    $('addPortRouterId').value = 'router-1';
    $('addPortId').value = '';
    $('portModalTitle').textContent = 'Add Phone / Wi-Fi Device to Router 1';
    $('portModalSub').textContent =
      'Connects wirelessly to Router 1 (192.168.100.1) and displays on the live topology map.';
    $('addDeviceSubmitBtn').textContent = 'Connect to Router 1';
    $('newDeviceName').value = '';
    $('newDeviceType').value = 'phone';
    $('newDeviceIcon').value = 'phone';
    renderIconPickerGrid($('newDeviceIconPicker'), 'phone', 'new-dev-pick');
    $('newDeviceIp').value = '';
    $('newDeviceNotes').value = '';
    $('addDeviceError').classList.add('hidden');
    $('portModalBackdrop').classList.remove('hidden');
    $('newDeviceName').focus();
  }

  function openRouter1SyncModal() {
    const status = state.r1SyncStatus || {};
    $('r1SyncHost').value = status.host || getNode('router-1')?.ip || '192.168.100.1';
    $('r1SyncUser').value = status.username || '';
    $('r1SyncPass').value = '';
    $('r1SyncAuto').checked = status.autoSync !== false;
    $('r1SyncError').classList.add('hidden');
    $('r1SyncModalBackdrop').classList.remove('hidden');
    $('r1SyncHost').focus();
  }

  async function loadViewerShareInfo() {
    if (state.mode !== 'live-agent') return null;
    try {
      const res = await fetch('/api/viewer/info', { cache: 'no-store' });
      if (!res.ok) return null;
      return await res.json();
    } catch {
      return null;
    }
  }

  function renderShareViewerInfo(info) {
    if (!info) return;
    $('viewerLocalUrlInput').value = info.localUrl || '';
    $('viewerSecretPathCode').textContent = info.sharePath || '/v/...';
    const port = info.viewerPort || 3001;
    $('viewerTunnelCmdCode').textContent = `cloudflared tunnel --url http://127.0.0.1:${port}`;
  }

  async function openShareViewerModal() {
    if (state.mode !== 'live-agent') {
      showToast('Start the Live Agent first to get your Share Viewer link.');
      return;
    }
    $('viewerLocalUrlInput').value = 'Loading...';
    $('shareViewerModalBackdrop').classList.remove('hidden');
    const info = await loadViewerShareInfo();
    if (info) {
      renderShareViewerInfo(info);
    } else {
      $('viewerLocalUrlInput').value = 'Restart start-monitor.bat to enable port 3001 viewer';
    }
  }

  function closeModals() {
    $('portModalBackdrop').classList.add('hidden');
    $('agentModalBackdrop').classList.add('hidden');
    $('r1SyncModalBackdrop').classList.add('hidden');
    $('shareViewerModalBackdrop').classList.add('hidden');
  }

  // Auto-refresh scheduler
  function updateAutoRefresh(ms) {
    state.refreshMs = Number(ms) || 0;
    if (state.refreshTimer) {
      clearInterval(state.refreshTimer);
      state.refreshTimer = null;
    }
    if (state.refreshMs > 0) {
      state.refreshTimer = setInterval(async () => {
        if (!document.hidden) {
          if (state.mode === 'viewer-readonly') {
            await fetchViewerSnapshot();
            return;
          }
          if (state.mode === 'live-agent' && state.r1SyncStatus?.configured && state.r1SyncStatus?.autoSync !== false) {
            await syncRouter1Clients(false);
          }
          await scanNodes();
        }
      }, state.refreshMs);
    }
  }

  // Event Binding
  function bindEvents() {
    // Theme toggle
    $('themeToggleBtn').addEventListener('click', () => {
      applyTheme(state.theme === 'dark' ? 'light' : 'dark');
      renderTopologySvg();
      renderDeviceSparkline(state.history[state.selectedNodeId] || []);
      renderHistoryChart();
    });

    // Operations card tabs (Patch Panel vs WDS & ARP Finder)
    document.querySelectorAll('[data-op-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        setOperationsTab(btn.dataset.opTab);
      });
    });

    $('openWdsFinderBtn').addEventListener('click', () => {
      setOperationsTab('wds');
      $('operationsCard').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      if (state.mode === 'live-agent') {
        refreshArpDiscovery(false);
      }
    });

    // STP Banner Action
    $('applyStpBannerBtn').addEventListener('click', async () => {
      if (state.mode === 'viewer-readonly') return;
      state.topology = NL.applyStpLoopPrevention(state.topology, {
        enabled: true,
        enableApModeOnR3: true,
      });
      await persistTopology();
      addLog('Enabled IEEE 802.1w RSTP Loop Guard (WDS Standby) + Router 3 AP Mode.', 'ok');
      showToast('STP Loop Guard + Router 3 AP Mode enabled!');
      renderAll();
    });

    $('editApModeToggle').addEventListener('click', async () => {
      if (state.mode === 'viewer-readonly') return;
      const node = getNode(state.selectedNodeId);
      if (!node || node.type !== 'router') return;
      node.apMode = !Boolean(node.apMode);
      await persistTopology();
      addLog(
        `${node.shortName || node.name} Access Point (AP) Mode turned ${node.apMode ? 'ON' : 'OFF'}.`,
        node.apMode ? 'ok' : 'warn'
      );
      showToast(`${node.shortName} AP Mode: ${node.apMode ? 'ON' : 'OFF'}`);
      renderAll();
    });

    // ARP refresh & Router 3 Candidate IP Probe
    $('refreshArpBtn').addEventListener('click', () => refreshArpDiscovery(true));
    $('probeRouter3Btn').addEventListener('click', () => probeRouter3Candidates());

    $('arpTableBody').addEventListener('click', async (e) => {
      const focusBtn = e.target.closest('[data-arp-focus]');
      if (focusBtn) {
        selectNode(focusBtn.dataset.arpFocus);
        return;
      }
      const addPhoneBtn = e.target.closest('[data-arp-add-phone-ip]');
      if (addPhoneBtn) {
        await addPhoneToRouter1FromDiscovery(
          addPhoneBtn.dataset.arpAddPhoneIp,
          addPhoneBtn.dataset.arpAddPhoneMac || ''
        );
        return;
      }
      const assignBtn = e.target.closest('[data-arp-assign-ip]');
      if (assignBtn) {
        await assignIpToNode(assignBtn.dataset.arpAssignNode, assignBtn.dataset.arpAssignIp);
      }
    });

    $('probeResultsGrid').addEventListener('click', async (e) => {
      const assignBtn = e.target.closest('[data-probe-assign-ip]');
      if (assignBtn) {
        const targetNodeId = assignBtn.dataset.probeAssignNode || getProbeTargetRouter().id;
        await assignIpToNode(targetNodeId, assignBtn.dataset.probeAssignIp);
      }
    });

    // Inspector WDS Bridging Toggle
    $('editWdsToggle').addEventListener('click', async () => {
      const node = getNode(state.selectedNodeId);
      if (!node || node.type !== 'router') return;
      if (!node.wdsBridging) {
        node.wdsBridging = { enabled: true, targetNodeId: 'router-1' };
      } else {
        node.wdsBridging.enabled = !node.wdsBridging.enabled;
      }
      const isNowOn = Boolean(node.wdsBridging.enabled);
      await persistTopology();
      addLog(
        `${node.shortName || node.name} WDS Wireless Bridging turned ${isNowOn ? 'ON' : 'OFF'}.`,
        isNowOn ? 'warn' : 'ok'
      );
      showToast(`${node.shortName} WDS Bridging: ${isNowOn ? 'ON' : 'OFF'}`);
      renderAll();
    });

    // Live 3D Device Icon Picker (Inspector)
    $('inspectorIconPicker').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-icon-choice]');
      if (!btn) return;
      const iconId = btn.dataset.iconChoice;
      if (iconId && state.selectedNodeId) {
        setNodeIconLive(state.selectedNodeId, iconId);
      }
    });

    $('inspectorIconPicker').addEventListener('keydown', (e) => {
      handleIconPickerKeydown(e, $('inspectorIconPicker'), (iconId) => {
        if (state.selectedNodeId) {
          setNodeIconLive(state.selectedNodeId, iconId);
        }
      });
    });

    // Router 1 Live Clients table -> click device name to inspect & switch icon (even offline clients)
    $('r1ClientsTableBody').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-r1-inspect-node]');
      if (btn) {
        selectNode(btn.dataset.r1InspectNode);
        $('inspectorPanel').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        return;
      }
      const revealBtn = e.target.closest('[data-r1-reveal-ip]');
      if (!revealBtn) return;
      if (!state.showOfflineOnMap) {
        state.showOfflineOnMap = true;
        applySyncedDevicesToTopology();
      }
      const found = NL.findMatchingTopologyNode(state.topology, {
        ip: revealBtn.dataset.r1RevealIp || '',
        mac: revealBtn.dataset.r1RevealMac || '',
      });
      if (found) {
        selectNode(found.id);
        renderRouter1ClientsPanel();
        $('inspectorPanel').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      }
    });

    // Blank port modal: sync icon picker with Device Type & direct clicks
    $('newDeviceType').addEventListener('change', (e) => {
      const inferred = NL.resolveNodeIcon({ type: e.target.value, name: $('newDeviceName').value });
      $('newDeviceIcon').value = inferred;
      renderIconPickerGrid($('newDeviceIconPicker'), inferred, 'new-dev-pick');
    });

    $('newDeviceIconPicker').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-icon-choice]');
      if (!btn) return;
      const iconId = btn.dataset.iconChoice;
      if (!NL.isValidIconId(iconId)) return;
      $('newDeviceIcon').value = iconId;
      renderIconPickerGrid($('newDeviceIconPicker'), iconId, 'new-dev-pick');
    });

    $('newDeviceIconPicker').addEventListener('keydown', (e) => {
      handleIconPickerKeydown(e, $('newDeviceIconPicker'), (iconId) => {
        if (!NL.isValidIconId(iconId)) return;
        $('newDeviceIcon').value = iconId;
        renderIconPickerGrid($('newDeviceIconPicker'), iconId, 'new-dev-pick');
      });
    });

    // Topology node clicks
    $('topologySvg').addEventListener('click', (e) => {
      const nodeEl = e.target.closest('[data-node-id]');
      if (!nodeEl) return;
      selectNode(nodeEl.dataset.nodeId);
    });

    $('topologySvg').addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' && e.key !== ' ') return;
      const nodeEl = e.target.closest('[data-node-id]');
      if (!nodeEl) return;
      e.preventDefault();
      selectNode(nodeEl.dataset.nodeId);
    });

    // Router matrix port & header clicks
    $('routerMatrix').addEventListener('click', (e) => {
      const header = e.target.closest('[data-select-router]');
      if (header) {
        selectNode(header.dataset.selectRouter);
        return;
      }

      const portBtn = e.target.closest('[data-port-id]');
      if (!portBtn) return;
      const { routerId, portId, targetId } = portBtn.dataset;
      if (!targetId) {
        if (state.mode !== 'viewer-readonly') {
          openBlankPortModal(routerId, portId);
        }
      } else {
        selectNode(targetId);
      }
    });

    // Diagnostics card click -> select node
    $('diagnosticsList').addEventListener('click', (e) => {
      const card = e.target.closest('[data-diag-node]');
      if (!card || !card.dataset.diagNode) return;
      selectNode(card.dataset.diagNode);
    });

    // Focused Router / Live View switcher
    document.querySelectorAll('[data-focus-router]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.focusRouterId = btn.dataset.focusRouter || '';
        if (state.focusRouterId) {
          state.selectedNodeId = state.focusRouterId;
          $('deviceEditForm').dataset.boundNodeId = '';
        }
        renderAll();
        scanNodes();
      });
    });

    $('clearSimBtn').addEventListener('click', () => {
      state.focusRouterId = '';
      renderAll();
      scanNodes();
    });

    // Save device edits
    $('deviceEditForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const node = getNode(state.selectedNodeId);
      if (!node) return;

      const errEl = $('editFormError');
      const name = $('editName').value.trim();
      const ip = $('editIp').value.trim();
      const location = $('editLocation').value.trim();
      const highLatencyMs = Number($('editHighLatency').value) || 60;
      const notes = $('editNotes').value.trim();

      if (!name) {
        errEl.textContent = 'Device name is required.';
        errEl.classList.remove('hidden');
        return;
      }
      if (ip && !NL.isValidHost(ip)) {
        errEl.textContent = `Invalid IP address or hostname: "${ip}"`;
        errEl.classList.remove('hidden');
        return;
      }

      errEl.classList.add('hidden');
      const nameChanged = node.name !== name;
      const ipChanged = node.ip !== ip;
      node.name = name;
      if (nameChanged || !node.shortName) {
        node.shortName = name.length > 16 ? name.slice(0, 15) + '…' : name;
      }
      node.ip = ip;
      node.location = location;
      node.highLatencyMs = Math.max(5, Math.min(2000, highLatencyMs));
      node.notes = notes;

      for (const link of state.topology.links) {
        if (link.kind === 'device' && link.to === node.id) {
          link.label = `${link.fromPort} -> ${node.shortName}`;
        }
      }
      for (const router of state.topology.nodes) {
        if (!Array.isArray(router.ports)) continue;
        for (const port of router.ports) {
          if (port.connectedTo === node.id) {
            port.description = node.name;
          }
        }
      }

      if (ipChanged) {
        delete state.telemetry[node.id];
        state.history[node.id] = [];
      }

      await persistTopology();
      addLog(`Updated ${node.name}${ip ? ` (${ip})` : ' (no IP)'}`, 'info');
      showToast('Device configuration saved.');
      renderAll();

      if (ip) {
        await scanNodes([node]);
      }
    });

    // Ping single device
    $('pingSingleBtn').addEventListener('click', async () => {
      const node = getNode(state.selectedNodeId);
      if (!node) return;
      const pendingIp = $('editIp').value.trim();
      if (pendingIp !== (node.ip || '').trim()) {
        $('deviceEditForm').requestSubmit();
        return;
      }
      if (!pendingIp) {
        showToast(`Enter an IP address for ${node.shortName} first.`);
        $('editIp').focus();
        return;
      }
      await scanNodes([node]);
    });

    // Unplug custom device
    $('unplugDeviceBtn').addEventListener('click', async () => {
      const node = getNode(state.selectedNodeId);
      if (!node || node.core) return;
      try {
        if (node.parentPortId) {
          state.topology = NL.removeDeviceFromPort(state.topology, node.parentRouterId, node.parentPortId);
        } else {
          state.topology = NL.removeWirelessDevice(state.topology, node.id);
        }
        applySyncedDevicesToTopology();
        delete state.telemetry[node.id];
        delete state.history[node.id];
        state.selectedNodeId = node.parentRouterId || 'router-1';
        $('deviceEditForm').dataset.boundNodeId = '';
        await persistTopology();
        addLog(`Unplugged ${node.name} (port restored to Blank).`, 'info');
        showToast(`${node.name} unplugged.`);
        renderAll();
      } catch (err) {
        showToast(err.message);
      }
    });

    // Add device to blank port or wireless Router 1 modal submit
    $('addDeviceForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const errEl = $('addDeviceError');
      const mode = $('addPortMode').value || 'wired';
      const routerId = $('addPortRouterId').value || 'router-1';
      const portId = $('addPortId').value;
      const name = $('newDeviceName').value.trim();
      const type = $('newDeviceType').value;
      const icon = $('newDeviceIcon').value;
      const ip = $('newDeviceIp').value.trim();
      const notes = $('newDeviceNotes').value.trim();

      try {
        const base = stripSyncedFromTopology(state.topology);
        const { topology, newNode } =
          mode === 'wifi-router'
            ? NL.addWirelessDeviceToRouter(base, routerId, {
                name,
                type,
                icon,
                ip,
                notes,
                portLabel: 'Wi-Fi',
              })
            : NL.addDeviceToPort(base, routerId, portId, {
                name,
                type,
                icon,
                ip,
                notes,
              });
        state.topology = topology;
        applySyncedDevicesToTopology();
        state.selectedNodeId = newNode.id;
        $('deviceEditForm').dataset.boundNodeId = '';
        closeModals();
        await persistTopology();
        addLog(`Connected ${newNode.name} to ${newNode.location}.`, 'ok');
        showToast(`${newNode.name} connected!`);
        renderAll();
        if (newNode.ip) {
          await scanNodes([newNode]);
        }
      } catch (err) {
        errEl.textContent = err.message;
        errEl.classList.remove('hidden');
      }
    });

    // Topbar controls
    $('scanNowBtn').addEventListener('click', () => scanNodes());
    $('autoDetectBtn').addEventListener('click', () => autoDetectLocalNetwork());
    $('router1SyncBtn').addEventListener('click', () => syncRouter1Clients(true, true));
    $('shareViewerBtn').addEventListener('click', () => openShareViewerModal());
    $('closeShareViewerModalBtn').addEventListener('click', closeModals);
    $('closeShareViewerFooterBtn').addEventListener('click', closeModals);
    $('copyViewerUrlBtn').addEventListener('click', async () => {
      const urlVal = $('viewerLocalUrlInput').value.trim();
      if (!urlVal || urlVal === 'Loading...') return;
      try {
        await navigator.clipboard.writeText(urlVal);
        showToast('Viewer link copied!');
      } catch {
        $('viewerLocalUrlInput').select();
        showToast('Press Ctrl+C to copy the link.');
      }
    });
    $('rotateViewerTokenBtn').addEventListener('click', async () => {
      if (!window.confirm('Revoke current public viewer link? Existing shared links will immediately return 404.')) {
        return;
      }
      try {
        const res = await fetch('/api/viewer/rotate-token', { method: 'POST' });
        const data = await res.json();
        if (!res.ok) throw new Error(data?.error || `HTTP ${res.status}`);
        renderShareViewerInfo(data);
        showToast('New secret viewer link generated — old link revoked!');
      } catch (err) {
        showToast(`Failed to rotate link: ${err.message}`);
      }
    });
    $('addR1PhoneBtn').addEventListener('click', () => openAddRouter1PhoneModal());
    $('syncR1NowBtn').addEventListener('click', () => syncRouter1Clients(true, true));
    $('openR1SyncModalBtn').addEventListener('click', () => openRouter1SyncModal());
    $('closeR1SyncModalBtn').addEventListener('click', closeModals);
    $('cancelR1SyncModalBtn').addEventListener('click', closeModals);

    document.querySelectorAll('[data-r1-filter]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.r1ClientFilter = btn.dataset.r1Filter || 'all';
        renderRouter1ClientsPanel();
      });
    });

    $('showOfflineSyncedToggle').addEventListener('change', (e) => {
      state.showOfflineOnMap = Boolean(e.target.checked);
      applySyncedDevicesToTopology();
      renderAll();
    });

    $('r1SyncForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const errEl = $('r1SyncError');
      const saveBtn = $('saveR1SyncBtn');
      const host = $('r1SyncHost').value.trim();
      const username = $('r1SyncUser').value.trim();
      const password = $('r1SyncPass').value;
      const autoSync = Boolean($('r1SyncAuto').checked);

      if (!host || !NL.isValidHost(host)) {
        errEl.textContent = `Invalid Router 1 IP/host: "${host}"`;
        errEl.classList.remove('hidden');
        return;
      }
      if (!username) {
        errEl.textContent = 'Admin username is required.';
        errEl.classList.remove('hidden');
        return;
      }

      errEl.classList.add('hidden');
      saveBtn.disabled = true;
      saveBtn.textContent = 'Syncing...';

      try {
        const res = await fetch('/api/router1-sync/config', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ host, username, password, autoSync, testNow: true }),
        });
        const data = await res.json();
        if (!res.ok) {
          throw new Error(data?.error || `HTTP ${res.status}`);
        }
        state.r1SyncStatus = data.status;
        if (data.syncResult) {
          state.r1SyncedDevices = Array.isArray(data.syncResult.devices) ? data.syncResult.devices : [];
          state.r1SyncSummary = data.syncResult.summary || null;
        }
        closeModals();
        applySyncedDevicesToTopology();
        renderAll();
        await scanNodes();
        showToast('Router 1 sync saved & updated!');
      } catch (err) {
        errEl.textContent = err.message;
        errEl.classList.remove('hidden');
      } finally {
        saveBtn.disabled = false;
        saveBtn.textContent = 'Save & Sync Now';
      }
    });
    $('refreshIntervalSelect').addEventListener('change', (e) => {
      updateAutoRefresh(Number(e.target.value));
      showToast(state.refreshMs ? `Auto-refresh set to every ${state.refreshMs / 1000}s.` : 'Auto-refresh paused.');
    });

    // Export JSON
    $('exportBtn').addEventListener('click', () => {
      const blob = new Blob([JSON.stringify(state.topology, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'homenet-wiring-config.json';
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      showToast('Exported homenet-wiring-config.json');
    });

    // Import JSON
    $('importBtn').addEventListener('click', () => $('importFileInput').click());
    $('importFileInput').addEventListener('change', async (e) => {
      const file = e.target.files?.[0];
      e.target.value = '';
      if (!file) return;
      try {
        const text = await file.text();
        const parsed = JSON.parse(text);
        const check = NL.validateTopology(parsed);
        if (!check.valid) {
          showToast(`Invalid config: ${check.errors[0]}`);
          return;
        }
        state.topology = ensureRouter3WdsMetadata(parsed);
        state.telemetry = {};
        state.history = {};
        state.selectedNodeId = parsed.nodes[0]?.id || 'router-1';
        $('deviceEditForm').dataset.boundNodeId = '';
        await persistTopology();
        addLog(`Imported network configuration from ${file.name}.`, 'ok');
        showToast('Configuration imported.');
        renderAll();
        await scanNodes();
      } catch {
        showToast('Failed to parse JSON file.');
      }
    });

    // Reset to Wired AP 3-router baseline (R1 .1 -> R2 .250 -> R3 .251)
    $('resetBtn').addEventListener('click', async () => {
      if (!window.confirm('Reset all IPs and custom ports back to your Wired AP 3-router wiring (R1 .1 → R2 .250 → R3 .251)?')) return;
      state.topology = NL.createWiredApTopology();
      state.telemetry = {};
      state.history = {};
      state.probeResults = [];
      state.focusRouterId = '';
      state.selectedNodeId = 'router-1';
      $('deviceEditForm').dataset.boundNodeId = '';
      applySyncedDevicesToTopology();
      await persistTopology();
      addLog('Restored Wired AP 3-router wiring baseline (R1 .1 -> R2 .250 -> R3 .251).', 'warn');
      showToast('Wiring restored to Wired AP baseline.');
      renderAll();
      await scanNodes();
    });

    // Clear log
    $('clearLogBtn').addEventListener('click', () => {
      state.logs = [];
      renderEventLog();
    });

    // Modals close / open
    $('closePortModalBtn').addEventListener('click', closeModals);
    $('cancelPortModalBtn').addEventListener('click', closeModals);
    $('closeAgentModalBtn').addEventListener('click', closeModals);
    $('closeAgentModalFooterBtn').addEventListener('click', closeModals);
    $('modeBadgeBtn').addEventListener('click', () => {
      if (state.mode === 'viewer-readonly') return;
      $('agentModalBackdrop').classList.remove('hidden');
    });
    $('openAgentHelpBtn').addEventListener('click', () => $('agentModalBackdrop').classList.remove('hidden'));
    $('recheckAgentBtn').addEventListener('click', async () => {
      const ok = await checkLiveAgent();
      showToast(ok ? 'Connected to Live ICMP Ping Agent!' : 'Live Agent not detected on this origin.');
      if (ok) {
        closeModals();
        await refreshArpDiscovery(false);
        await scanNodes();
      }
    });

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') closeModals();
    });

    [$('portModalBackdrop'), $('agentModalBackdrop'), $('r1SyncModalBackdrop'), $('shareViewerModalBackdrop')].forEach((backdrop) => {
      backdrop.addEventListener('click', (e) => {
        if (e.target === backdrop) closeModals();
      });
    });
  }

  // Bootstrap
  async function init() {
    initTheme();
    bindEvents();
    await checkLiveAgent();
    if (state.mode === 'viewer-readonly') {
      addLog('Connected in hardened Public Read-Only Viewer mode.', 'ok');
      renderAll();
      updateAutoRefresh(Number($('refreshIntervalSelect').value));
      await fetchViewerSnapshot();
      return;
    }
    await loadInitialTopology();
    addLog(
      state.mode === 'live-agent'
        ? 'Dashboard initialized in Live ICMP Ping Agent mode.'
        : 'Dashboard initialized in Standalone Browser Mode (open via server.mjs for real ICMP pings).',
      state.mode === 'live-agent' ? 'ok' : 'warn'
    );
    renderAll();
    updateAutoRefresh(Number($('refreshIntervalSelect').value));
    await Promise.all([refreshArpDiscovery(false), syncRouter1Clients(false)]);
    await scanNodes();
  }

  document.addEventListener('DOMContentLoaded', init);
})();
