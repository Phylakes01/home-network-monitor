import crypto from 'node:crypto';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const NL = require('./network-logic.js');

export const VIEWER_COOKIE_NAME = 'viewer_session';

export const VIEWER_SECURITY_HEADERS = Object.freeze({
  'Content-Security-Policy':
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'; object-src 'none'",
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Permissions-Policy': 'geolocation=(), microphone=(), camera=(), payment=(), usb=()',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'X-Robots-Tag': 'noindex, nofollow, noarchive',
});

export function generateShareToken() {
  return crypto.randomBytes(24).toString('base64url');
}

export function deriveSessionCookieValue(shareToken) {
  if (typeof shareToken !== 'string' || shareToken.length < 16) {
    return '';
  }
  return crypto
    .createHmac('sha256', shareToken)
    .update('homenet-viewer-session-v1')
    .digest('base64url');
}

export function timingSafeTokenEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || !a || !b) {
    return false;
  }
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) {
    return false;
  }
  return crypto.timingSafeEqual(bufA, bufB);
}

export function parseCookies(cookieHeader = '') {
  const cookies = {};
  if (typeof cookieHeader !== 'string' || !cookieHeader) {
    return cookies;
  }
  const pairs = cookieHeader.split(';');
  for (const pair of pairs) {
    const eqIdx = pair.indexOf('=');
    if (eqIdx <= 0) continue;
    const key = pair.slice(0, eqIdx).trim();
    const rawVal = pair.slice(eqIdx + 1).trim();
    if (!key) continue;
    try {
      cookies[key] = decodeURIComponent(rawVal);
    } catch {
      cookies[key] = rawVal;
    }
  }
  return cookies;
}

export function isViewerRequestAuthorized(req, shareToken) {
  if (!req || !shareToken) return false;
  const expected = deriveSessionCookieValue(shareToken);
  if (!expected) return false;
  const cookies = parseCookies(req.headers?.cookie || '');
  const provided = cookies[VIEWER_COOKIE_NAME] || '';
  return timingSafeTokenEqual(provided, expected);
}

export function getClientIp(req) {
  const remote = String(req?.socket?.remoteAddress || 'unknown').trim();
  const isLoopback =
    remote === '127.0.0.1' ||
    remote === '::1' ||
    remote === '::ffff:127.0.0.1';
  if (isLoopback) {
    const cfIp = req?.headers?.['cf-connecting-ip'];
    if (typeof cfIp === 'string' && cfIp.trim()) {
      return cfIp.split(',')[0].trim();
    }
  }
  return remote || 'unknown';
}

export function createRateLimiter({ windowMs = 60000, maxRequests = 60, maxTrackedIps = 5000 } = {}) {
  const hits = new Map();

  function evictIfNeeded(now) {
    if (hits.size < maxTrackedIps) return;
    for (const [ip, entry] of hits.entries()) {
      if (now - entry.windowStart >= windowMs) {
        hits.delete(ip);
      }
    }
    while (hits.size >= maxTrackedIps) {
      const oldestKey = hits.keys().next().value;
      if (oldestKey === undefined) break;
      hits.delete(oldestKey);
    }
  }

  return {
    check(clientIp, now = Date.now()) {
      const key = String(clientIp || 'unknown');
      let entry = hits.get(key);
      if (!entry || now - entry.windowStart >= windowMs) {
        evictIfNeeded(now);
        entry = { windowStart: now, count: 0 };
        hits.set(key, entry);
      }
      entry.count += 1;
      const remaining = Math.max(0, maxRequests - entry.count);
      const resetMs = Math.max(0, windowMs - (now - entry.windowStart));
      const retryAfterSec = Math.max(1, Math.ceil(resetMs / 1000));
      return {
        allowed: entry.count <= maxRequests,
        remaining,
        retryAfterSec,
      };
    },
  };
}

export function redactSensitiveText(text = '') {
  if (typeof text !== 'string' || !text) return '';
  return text
    .replace(/https?:\/\/(?:\d{1,3}\.){3}\d{1,3}(?::\d+)?(?:\/\S*)?/gi, '[hidden]')
    .replace(/\b(?:\d{1,3}\.){3}\d{1,3}\b/g, '[hidden]')
    .replace(/\b(?:[0-9a-f]{2}[:-]){5}[0-9a-f]{2}\b/gi, '[hidden]');
}

const CORE_NODE_SUBTITLES = {
  internet: 'ISP Uplink',
  'router-1': 'Main Gateway',
  'router-2': '2nd Floor LAN',
  'router-3': '3rd Floor Router',
  'tv-plus': 'Media Receiver',
  pc: 'Host Workstation',
};

const CORE_NODE_NAMES = {
  internet: 'Internet',
  'router-1': 'Router 1',
  'router-2': 'Router 2',
  'router-3': 'Router 3',
  'tv-plus': 'TV Plus',
  pc: 'PC',
};

function getAnonymousClientName(nodeOrDev, counters) {
  const icon = String(nodeOrDev?.icon || '').toLowerCase();
  const type = String(nodeOrDev?.type || '').toLowerCase();
  const isWifi =
    String(nodeOrDev?.connectionMedium || '').toLowerCase() === 'wifi' ||
    String(nodeOrDev?.portType || '').toUpperCase() === 'WIFI' ||
    type === 'wifi-client' ||
    type === 'phone';

  if (type === 'phone' || icon === 'phone') {
    counters.phone += 1;
    return `Phone ${counters.phone}`;
  }
  if (isWifi) {
    counters.wifi += 1;
    return `Wi-Fi Device ${counters.wifi}`;
  }
  counters.wired += 1;
  return `LAN Device ${counters.wired}`;
}

/**
 * Strips all private IP addresses, MAC addresses, real device hostnames, and notes
 * before sending topology + telemetry to the public read-only viewer endpoint.
 */
export function sanitizeSnapshotForViewer({
  topology,
  telemetryByNodeId = {},
  syncedDevices = [],
  syncedAt = null,
  scannedAt = null,
} = {}) {
  const sourceTopo = topology && typeof topology === 'object' ? topology : NL.createDefaultTopology();
  const iconOverrides = sourceTopo.iconOverrides || null;
  const idMap = new Map();
  const counters = { phone: 0, wifi: 0, wired: 0, node: 0 };

  const sanitizedNodes = [];
  for (const node of sourceTopo.nodes || []) {
    if (!node || !node.id) continue;
    const isCore = Boolean(CORE_NODE_NAMES[node.id]);
    const mappedId = isCore ? node.id : `viewer-client-${++counters.node}`;
    idMap.set(node.id, mappedId);

    const resolvedIcon = NL.resolveNodeIcon(node, iconOverrides);
    const hasConfiguredIp = Boolean((node.ip || '').trim() || node.hasConfiguredIp);

    let safeName;
    let safeShortName;
    let publicSubtitle;

    if (isCore) {
      safeName = CORE_NODE_NAMES[node.id];
      safeShortName = CORE_NODE_NAMES[node.id];
      publicSubtitle =
        node.id === 'router-3' && node.apMode && !node.wdsBridging?.enabled
          ? 'Wired AP'
          : CORE_NODE_SUBTITLES[node.id];
    } else {
      const anonName = getAnonymousClientName({ ...node, icon: resolvedIcon }, counters);
      safeName = anonName;
      safeShortName = anonName;
      publicSubtitle =
        node.roamedToRouter3
          ? 'Router 3 Wi-Fi (Roamed)'
          : node.connectionMedium === 'wifi' || node.type === 'wifi-client'
          ? `Wi-Fi Client${node.wifiMode ? ` · ${node.wifiMode}` : ''}`
          : 'Wired Device';
    }

    const sanitizedNode = {
      id: mappedId,
      name: safeName,
      shortName: safeShortName,
      type: node.type || 'device',
      icon: resolvedIcon,
      role: publicSubtitle,
      location: 'Home LAN (Protected)',
      publicSubtitle,
      hasConfiguredIp,
      ip: '',
      secondaryIps: [],
      mac: '',
      ipPlaceholder: '',
      notes: '',
      core: Boolean(node.core),
      highLatencyMs: Number(node.highLatencyMs) || 80,
      parentRouterId: node.parentRouterId ? idMap.get(node.parentRouterId) || node.parentRouterId : undefined,
      parentPortId: node.parentPortId || null,
      connectionMedium: node.connectionMedium || undefined,
      syncedFromRouter1: Boolean(node.syncedFromRouter1),
      roamedToRouter3: Boolean(node.roamedToRouter3),
      manualWireless: Boolean(node.manualWireless),
      wifiMode: node.wifiMode || '',
      wifiBroadcastOff: Boolean(node.wifiBroadcastOff),
      wanComboWarning: Boolean(node.wanComboWarning),
      apMode: Boolean(node.apMode),
      wdsBridging: node.wdsBridging ? { ...node.wdsBridging } : undefined,
      routerReportedOnline: node.routerReportedOnline,
    };

    if (Array.isArray(node.ports)) {
      sanitizedNode.ports = node.ports.map((p) => ({
        id: p.id,
        label: p.label,
        role: p.role,
        sublabel: p.sublabel || '',
        connectedTo: p.connectedTo ? idMap.get(p.connectedTo) || p.connectedTo : null,
        connectedPort: p.connectedPort || null,
        core: Boolean(p.core),
        description: p.connectedTo ? 'Connected' : 'Available',
      }));
    }

    sanitizedNodes.push(sanitizedNode);
  }

  // Second pass to guarantee parentRouterId and port.connectedTo point strictly to mapped IDs
  const nodeById = new Map(sanitizedNodes.map((n) => [n.id, n]));
  for (const node of sanitizedNodes) {
    if (node.parentRouterId && idMap.has(node.parentRouterId)) {
      node.parentRouterId = idMap.get(node.parentRouterId);
    }
    if (Array.isArray(node.ports)) {
      for (const port of node.ports) {
        if (port.connectedTo && idMap.has(port.connectedTo)) {
          port.connectedTo = idMap.get(port.connectedTo);
        }
      }
    }
  }

  const sanitizedLinks = [];
  for (const link of sourceTopo.links || []) {
    if (!link) continue;
    const fromId = idMap.get(link.from);
    const toId = idMap.get(link.to);
    if (!fromId || !toId) continue;

    const toNode = nodeById.get(toId);
    let safeLabel = '';
    if (link.kind === 'wifi') {
      if (fromId === 'router-3') {
        safeLabel = 'R3 Wi-Fi · Roamed';
      } else {
        const wifiModeTag = toNode?.wifiMode ? ` · ${toNode.wifiMode}` : '';
        safeLabel = `Wi-Fi${wifiModeTag}`;
      }
    } else if (link.syncedFromRouter1) {
      safeLabel = `LAN -> ${toNode?.shortName || 'Device'}`;
    } else if (link.custom && toNode) {
      safeLabel = `${redactSensitiveText(link.fromPort || 'LAN')} -> ${toNode.shortName}`;
    } else {
      safeLabel = redactSensitiveText(link.label || `${link.fromPort || ''} -> ${link.toPort || ''}`);
    }

    sanitizedLinks.push({
      id: link.syncedFromRouter1 ? `link-viewer-${toId}` : link.id,
      from: fromId,
      fromPort:
        link.kind === 'wifi'
          ? 'Wi-Fi'
          : link.syncedFromRouter1
          ? 'LAN'
          : redactSensitiveText(link.fromPort || ''),
      to: toId,
      toPort: link.kind === 'wifi' ? 'WLAN' : redactSensitiveText(link.toPort || ''),
      kind: link.kind || 'lan',
      label: safeLabel,
      syncedFromRouter1: Boolean(link.syncedFromRouter1),
      custom: Boolean(link.custom),
    });
  }

  const sanitizedTelemetry = {};
  for (const [rawId, tel] of Object.entries(telemetryByNodeId || {})) {
    const mappedId = idMap.get(rawId);
    if (!mappedId || !tel || typeof tel !== 'object') continue;
    sanitizedTelemetry[mappedId] = {
      alive: Boolean(tel.alive),
      latencyMs: typeof tel.latencyMs === 'number' ? tel.latencyMs : null,
      checkedAt: tel.checkedAt || null,
      status: tel.status || null,
    };
  }

  // Anonymized live client rows for the read-only Router 1 Clients tab
  const roamedMacs = new Set();
  const roamedIps = new Set();
  for (const node of sourceTopo.nodes || []) {
    if (!node || !node.roamedToRouter3) continue;
    if (node.mac) roamedMacs.add(String(node.mac).trim().toLowerCase().replace(/-/g, ':'));
    if (node.ip) roamedIps.add(String(node.ip).trim());
  }
  const r2SrcNode = (sourceTopo.nodes || []).find((n) => n.id === 'router-2');
  const r3SrcNode = (sourceTopo.nodes || []).find((n) => n.id === 'router-3');
  const r3WiredApActive = Boolean(
    r3SrcNode?.apMode && !r3SrcNode?.wdsBridging?.enabled && r2SrcNode?.wifiBroadcastOff
  );

  const clientCounters = { phone: 0, wifi: 0, wired: 0 };
  const sanitizedClients = [];
  for (let i = 0; i < (syncedDevices || []).length; i++) {
    const dev = syncedDevices[i];
    if (!dev || !dev.online) continue;
    const cleanMac = String(dev.mac || '').trim().toLowerCase().replace(/-/g, ':');
    const cleanIp = String(dev.ip || '').trim();
    const isWifiRaw = String(dev.portType || '').toUpperCase() === 'WIFI';
    const guessedIcon = NL.resolveNodeIcon(
      { name: dev.name, type: isWifiRaw ? 'wifi-client' : 'device', mac: '', ip: '' },
      null
    );
    const isLan1Port = !isWifiRaw && String(dev.port || '').trim().toUpperCase() === 'LAN1';
    const isMobileDev =
      guessedIcon === 'phone' ||
      /android|iphone|ipad|ios|galaxy|pixel|oppo|vivo|xiaomi|redmi|poco|realme|huawei|samsung|mobile|phone/i.test(
        `${dev.devType || ''} ${dev.name || ''} ${dev.hostName || ''}`
      );
    const isRoamedToR3 = Boolean(
      (cleanMac && roamedMacs.has(cleanMac)) ||
        (cleanIp && roamedIps.has(cleanIp)) ||
        (r3WiredApActive && isLan1Port && isMobileDev)
    );
    const isWifi = isWifiRaw || isRoamedToR3;
    const anonName = getAnonymousClientName(
      { portType: isWifi ? 'WIFI' : dev.portType, connectionMedium: isWifi ? 'wifi' : 'wired', icon: guessedIcon },
      clientCounters
    );
    const matched = NL.findMatchingTopologyNode(sourceTopo, dev);
    sanitizedClients.push({
      topologyId: matched && !matched.syncedFromRouter1 ? idMap.get(matched.id) : undefined,
      id: `viewer-r1-row-${i + 1}`,
      name: anonName,
      icon: guessedIcon,
      portType: isWifi ? 'WIFI' : 'ETH',
      port: isRoamedToR3 ? 'Router 3 Wi-Fi (Roamed)' : isWifi ? 'Wi-Fi' : 'LAN',
      roamedToRouter3: isRoamedToR3,
      wifiMode: isWifi && !isRoamedToR3 && dev.wifiMode ? String(dev.wifiMode) : '',
      online: true,
      status: 'Online',
      duration: '',
      ip: 'Protected',
      mac: 'Hidden',
    });
  }

  const onlineTotal = sanitizedClients.length;
  const wifiOnline = sanitizedClients.filter((c) => c.portType === 'WIFI').length;
  const wiredOnline = sanitizedClients.filter((c) => c.portType === 'ETH').length;

  return {
    ok: true,
    mode: 'viewer-readonly',
    scannedAt: scannedAt || new Date().toISOString(),
    syncedAt: syncedAt || null,
    summary: {
      total: onlineTotal,
      online: onlineTotal,
      wifiOnline,
      wifiTotal: wifiOnline,
      wiredOnline,
      wiredTotal: wiredOnline,
    },
    topology: {
      schemaVersion: sourceTopo.schemaVersion || NL.SCHEMA_VERSION,
      stpProtection: sourceTopo.stpProtection
        ? {
            enabled: Boolean(sourceTopo.stpProtection.enabled),
            mode: sourceTopo.stpProtection.mode || 'rstp',
            rootBridgeId: 'router-1',
          }
        : { enabled: false, mode: 'rstp', rootBridgeId: 'router-1' },
      iconOverrides: {},
      nodes: sanitizedNodes,
      links: sanitizedLinks,
    },
    telemetry: sanitizedTelemetry,
    syncedClients: sanitizedClients,
  };
}
