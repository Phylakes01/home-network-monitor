import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const NetworkLogic = require('./network-logic.js');

export const { isValidHost, validateTopology } = NetworkLogic;

export function buildPingArgs(host, platform = process.platform, timeoutMs = 1500) {
  if (!isValidHost(host)) {
    throw new Error(`Invalid host: ${host}`);
  }
  const safeTimeout = Math.max(300, Math.min(5000, Math.round(timeoutMs)));
  if (platform === 'win32') {
    return ['-n', '1', '-w', String(safeTimeout), host];
  }
  if (platform === 'darwin') {
    // macOS -W is in milliseconds
    return ['-c', '1', '-W', String(safeTimeout), host];
  }
  // Linux -W is in seconds (minimum 1)
  const seconds = Math.max(1, Math.ceil(safeTimeout / 1000));
  return ['-c', '1', '-W', String(seconds), host];
}

/**
 * Parses ping stdout/stderr carefully, including Windows quirks where
 * "Destination host unreachable" or "General failure" can still exit with code 0.
 */
export function parsePingOutput(stdout = '', stderr = '', exitCode = 0, platform = process.platform) {
  const combined = `${stdout || ''}\n${stderr || ''}`;
  const lower = combined.toLowerCase();

  if (lower.includes('unable to contact ip driver') || lower.includes('general failure')) {
    return { alive: false, latencyMs: null, ttl: null, reason: 'ICMP driver unavailable / General failure' };
  }
  if (lower.includes('destination host unreachable') || lower.includes('destination net unreachable')) {
    return { alive: false, latencyMs: null, ttl: null, reason: 'Destination host unreachable' };
  }
  if (lower.includes('request timed out') || lower.includes('100% loss') || lower.includes('100.0% packet loss') || lower.includes('100% packet loss')) {
    return { alive: false, latencyMs: null, ttl: null, reason: 'Request timed out' };
  }
  if (
    lower.includes('could not find host') ||
    lower.includes('unknown host') ||
    lower.includes('name or service not known') ||
    lower.includes('cannot resolve')
  ) {
    return { alive: false, latencyMs: null, ttl: null, reason: 'Host could not be resolved' };
  }

  // Windows success patterns:
  // "Reply from 192.168.1.1: bytes=32 time=2ms TTL=64"
  // "Reply from 127.0.0.1: bytes=32 time<1ms TTL=128"
  // IPv6 Windows: "Reply from ::1: time<1ms"
  const ttlMatch = /\bttl=(\d+)/i.exec(combined);
  const ttl = ttlMatch ? Number(ttlMatch[1]) : null;

  const lessThanOneMatch = /\btime\s*<\s*1\s*ms/i.exec(combined);
  if (lessThanOneMatch && exitCode === 0) {
    return { alive: true, latencyMs: 0.5, ttl, reason: null };
  }

  const timeMatch = /\btime[=:]\s*(\d+(?:\.\d+)?)\s*ms/i.exec(combined);
  if (timeMatch && exitCode === 0) {
    const latencyMs = Math.round(Number(timeMatch[1]) * 10) / 10;
    return { alive: true, latencyMs, ttl, reason: null };
  }

  // Locale-agnostic fallback for non-English ping replies (e.g., Zeit=4ms, Zeit<1ms)
  if (exitCode === 0 && /<\s*1\s*ms\b/i.test(combined)) {
    return { alive: true, latencyMs: 0.5, ttl, reason: null };
  }
  const genericMsMatch = /[=:]\s*(\d+(?:\.\d+)?)\s*ms\b/i.exec(combined);
  if (exitCode === 0 && genericMsMatch) {
    const latencyMs = Math.round(Number(genericMsMatch[1]) * 10) / 10;
    return { alive: true, latencyMs, ttl, reason: null };
  }

  // Fallback for localized Windows/Unix output where Received = 1 or 0% loss with exitCode 0
  if (exitCode === 0 && (/\b0%\s+(?:packet\s+)?loss\b/i.test(combined) || /bytes from/i.test(combined))) {
    return { alive: true, latencyMs: 1, ttl, reason: null };
  }

  return {
    alive: false,
    latencyMs: null,
    ttl: null,
    reason: exitCode !== 0 ? 'No reply' : 'Unrecognized ping output',
  };
}

/**
 * Parses `route PRINT 0.0.0.0` output on Windows and returns the lowest-metric
 * active default route's gateway and interface IP.
 */
export function parseWindowsRouteTable(output = '') {
  if (typeof output !== 'string' || !output) return null;

  // Focus on Active Routes section before Persistent Routes
  const persistentIdx = output.search(/Persistent Routes:/i);
  const activeSection = persistentIdx >= 0 ? output.slice(0, persistentIdx) : output;

  const regex = /^\s*0\.0\.0\.0\s+0\.0\.0\.0\s+(\d{1,3}(?:\.\d{1,3}){3})\s+(\d{1,3}(?:\.\d{1,3}){3})\s+(\d+)/gm;
  let best = null;
  let match;
  while ((match = regex.exec(activeSection)) !== null) {
    const gatewayIp = match[1];
    const interfaceIp = match[2];
    const metric = Number(match[3]);
    if (!isValidHost(gatewayIp) || !isValidHost(interfaceIp)) continue;
    if (!best || metric < best.metric) {
      best = { gatewayIp, interfaceIp, metric };
    }
  }
  return best;
}

const VIRTUAL_ADAPTER_REGEX = /virtualbox|vmware|hyper-v|vethernet|docker|wsl|tailscale|zerotier|hamachi|loopback/i;

function ipv4ToUint32(ip) {
  if (typeof ip !== 'string') return null;
  const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(ip.trim());
  if (!match) return null;
  let value = 0;
  for (let i = 1; i <= 4; i++) {
    const part = match[i];
    if (part.length > 1 && part.startsWith('0')) return null;
    const num = Number(part);
    if (!Number.isInteger(num) || num < 0 || num > 255) return null;
    value = ((value << 8) | num) >>> 0;
  }
  return value;
}

/**
 * Checks whether two IPv4 addresses belong to the same subnet under the given netmask.
 */
export function isSameIpv4Subnet(ipA, ipB, netmask = '255.255.255.0') {
  const a = ipv4ToUint32(ipA);
  const b = ipv4ToUint32(ipB);
  const mask = ipv4ToUint32(netmask);
  if (a === null || b === null || mask === null) return false;
  return ((a & mask) >>> 0) === ((b & mask) >>> 0);
}

/**
 * Selects the primary physical PC IPv4 interface matching the gateway subnet when possible,
 * ignoring virtual adapters when physical NICs exist, and returns any secondary IPs on that same NIC.
 */
export function selectPrimaryPcInterface(ipv4Interfaces = [], gatewayIp = null, routeInterfaceIp = null) {
  if (!Array.isArray(ipv4Interfaces) || ipv4Interfaces.length === 0) {
    return { pcIp: null, adapterName: null, secondaryPcIps: [] };
  }

  const physical = ipv4Interfaces.filter((iface) => iface && !VIRTUAL_ADAPTER_REGEX.test(iface.name || ''));
  const candidates = physical.length > 0 ? physical : ipv4Interfaces;

  let chosen = null;
  if (gatewayIp) {
    chosen = candidates.find((iface) =>
      isSameIpv4Subnet(iface.address, gatewayIp, iface.netmask || '255.255.255.0')
    );
  }
  if (!chosen && routeInterfaceIp) {
    chosen = candidates.find((iface) => iface.address === routeInterfaceIp);
  }
  if (!chosen) {
    chosen = candidates[0] || ipv4Interfaces[0];
  }

  const pcIp = chosen?.address || null;
  const adapterName = chosen?.name || null;
  const secondaryPcIps = [];
  if (adapterName) {
    const seen = new Set(pcIp ? [pcIp] : []);
    for (const iface of ipv4Interfaces) {
      if (iface && iface.name === adapterName && iface.address && !seen.has(iface.address)) {
        seen.add(iface.address);
        secondaryPcIps.push(iface.address);
      }
    }
  }

  return { pcIp, adapterName, secondaryPcIps };
}

/**
 * Parses `ipconfig` / `ipconfig /all` output on Windows and returns the adapter that holds
 * an active IPv4 Default Gateway along with its IPv4 addresses.
 */
export function parseWindowsIpconfig(output = '') {
  if (typeof output !== 'string' || !output) return null;

  const lines = output.split(/\r?\n/);
  const adapters = [];
  let current = null;

  for (const line of lines) {
    if (/^\S.*:\s*$/.test(line) && !/^Windows IP Configuration/i.test(line)) {
      current = {
        adapterName: line.replace(/:\s*$/, '').trim(),
        ipv4Addresses: [],
        gatewayIp: null,
      };
      adapters.push(current);
      continue;
    }
    if (!current) continue;

    const ipv4Match = /IPv4 Address[^:]*:\s*(\d{1,3}(?:\.\d{1,3}){3})/i.exec(line);
    if (ipv4Match && isValidHost(ipv4Match[1])) {
      current.ipv4Addresses.push(ipv4Match[1]);
      continue;
    }

    const gwMatch = /Default Gateway[^:]*:\s*(\d{1,3}(?:\.\d{1,3}){3})/i.exec(line);
    if (gwMatch && isValidHost(gwMatch[1])) {
      current.gatewayIp = gwMatch[1];
    }
  }

  const withGateway = adapters.find((a) => Boolean(a.gatewayIp));
  return withGateway || null;
}

function isMulticastOrBroadcastIp(ip) {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n))) return true;
  if (parts[0] >= 224 && parts[0] <= 239) return true; // Multicast
  if (ip === '255.255.255.255' || parts[3] === 255) return true; // Broadcast
  return false;
}

/**
 * Parses Windows or Unix `arp -a` output and returns deduplicated unicast LAN neighbors.
 */
export function parseArpTable(output = '') {
  if (typeof output !== 'string' || !output) return [];

  const results = [];
  const seenIps = new Set();
  let currentInterfaceIp = null;

  for (const rawLine of output.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;

    const ifaceMatch = /^Interface:\s*(\d{1,3}(?:\.\d{1,3}){3})\b/i.exec(line);
    if (ifaceMatch) {
      currentInterfaceIp = ifaceMatch[1];
      continue;
    }

    // Windows: 192.168.100.1  02-11-22-33-44-01  dynamic
    const winMatch = /^(\d{1,3}(?:\.\d{1,3}){3})\s+([0-9a-fA-F]{2}(?:[:-][0-9a-fA-F]{2}){5})\s+(\S+)/.exec(line);
    if (winMatch) {
      const ip = winMatch[1];
      const mac = winMatch[2].toLowerCase().replace(/:/g, '-');
      const type = winMatch[3].toLowerCase();
      if (
        isValidHost(ip) &&
        !isMulticastOrBroadcastIp(ip) &&
        mac !== 'ff-ff-ff-ff-ff-ff' &&
        !mac.startsWith('01-00-5e-') &&
        !seenIps.has(ip)
      ) {
        seenIps.add(ip);
        results.push({ ip, mac, type, interfaceIp: currentInterfaceIp });
      }
      continue;
    }

    // Unix: ? (192.168.100.1) at 02:11:22:33:44:01 [ether] on eth0
    const unixMatch = /\((\d{1,3}(?:\.\d{1,3}){3})\)\s+at\s+([0-9a-fA-F]{1,2}(?::[0-9a-fA-F]{1,2}){5})/i.exec(line);
    if (unixMatch) {
      const ip = unixMatch[1];
      const mac = unixMatch[2]
        .split(':')
        .map((b) => b.padStart(2, '0').toLowerCase())
        .join('-');
      if (
        isValidHost(ip) &&
        !isMulticastOrBroadcastIp(ip) &&
        mac !== 'ff-ff-ff-ff-ff-ff' &&
        !mac.startsWith('01-00-5e-') &&
        !seenIps.has(ip)
      ) {
        seenIps.add(ip);
        results.push({ ip, mac, type: 'dynamic', interfaceIp: currentInterfaceIp });
      }
    }
  }

  return results;
}

const ALLOWED_STATIC_FILES = new Map([
  ['/', 'index.html'],
  ['/index.html', 'index.html'],
  ['/styles.css', 'styles.css'],
  ['/coverage.css', 'coverage.css'],
  ['/location-fix.js', 'location-fix.js'],
  ['/coverage.js', 'coverage.js'],
  ['/vendor/leaflet/leaflet.css', 'vendor/leaflet/leaflet.css'],
  ['/vendor/leaflet/leaflet.js', 'vendor/leaflet/leaflet.js'],
  ['/network-logic.js', 'network-logic.js'],
  ['/inventory.js', 'inventory.js'],
  ['/app.js', 'app.js'],
]);

export function safeResolveStaticPath(rootDir, requestPathname) {
  let cleanPath;
  try {
    cleanPath = decodeURIComponent(requestPathname || '/');
  } catch {
    return null;
  }
  const mapped = ALLOWED_STATIC_FILES.get(cleanPath);
  if (!mapped) return null;

  const resolvedRoot = path.resolve(rootDir);
  const fullPath = path.resolve(resolvedRoot, mapped);
  if (!fullPath.startsWith(resolvedRoot + path.sep) && fullPath !== resolvedRoot) {
    return null;
  }
  return fullPath;
}
