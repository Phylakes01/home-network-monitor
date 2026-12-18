import { isValidHost } from './server-utils.mjs';

/**
 * Safely decodes Huawei ONT `\xNN` escape sequences without using eval.
 */
export function decodeHuaweiEscapes(value = '') {
  if (typeof value !== 'string') return '';
  return value.replace(/\\x([0-9a-fA-F]{2})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
}

function splitQuotedArgs(rawArgs) {
  const args = [];
  const regex = /"((?:[^"\\]|\\.)*)"/g;
  let match;
  while ((match = regex.exec(rawArgs)) !== null) {
    args.push(decodeHuaweiEscapes(match[1]));
  }
  return args;
}

function normalizeMac(mac = '') {
  const clean = String(mac || '').trim().toLowerCase().replace(/-/g, ':');
  return /^[0-9a-f]{2}(:[0-9a-f]{2}){5}$/.test(clean) ? clean : '';
}

function cleanDisplayValue(val = '') {
  const trimmed = String(val || '').trim();
  if (!trimmed || trimmed === '--' || trimmed === '-') return '';
  return trimmed;
}

/**
 * Parses `/html/bbsp/common/GetLanUserDevInfo.asp` output from Huawei ONTs
 * and returns deduplicated wired and wireless clients, even before DHCP completes.
 */
export function parseHuaweiLanUserDevInfo(rawText = '') {
  if (typeof rawText !== 'string' || !rawText) return [];

  // Map MAC -> Wi-Fi mode (e.g. 11ax, 11ac, 11bgn) from stWifiWorkingMode entries
  const wifiModeByMac = new Map();
  const wifiRegex = /new\s+stWifiWorkingMode\(([^)]*)\)/g;
  let wifiMatch;
  while ((wifiMatch = wifiRegex.exec(rawText)) !== null) {
    const args = splitQuotedArgs(wifiMatch[1]);
    // (domain, WifiMode, IPAddress, MacAddress)
    const wifiMode = cleanDisplayValue(args[1]);
    const mac = normalizeMac(args[3]);
    if (mac && wifiMode) {
      wifiModeByMac.set(mac, wifiMode);
    }
  }

  // Extract only the first `new Array(...)` block so the `if/else` fallback branch does not duplicate entries
  const firstArrayMatch = /new\s+Array\(\s*(new\s+USERDevice\([\s\S]*?),\s*null\s*\)/i.exec(rawText);
  const devSection = firstArrayMatch ? firstArrayMatch[1] : rawText;

  const devRegex = /new\s+USERDevice\(((?:"(?:[^"\\]|\\.)*"|[^")])*)\)/g;
  const seenKeys = new Set();
  const devices = [];
  let devMatch;

  while ((devMatch = devRegex.exec(devSection)) !== null) {
    const args = splitQuotedArgs(devMatch[1]);
    if (args.length < 11) continue;

    const domain = args[0] || '';
    const address = cleanDisplayValue(args[1]);
    const mac = normalizeMac(args[2]);
    const rawPort = cleanDisplayValue(args[3]);
    const port = rawPort === 'LAN0' || rawPort === 'SSID0' ? '' : rawPort;
    const ipType = cleanDisplayValue(args[4]) || 'DHCP';
    const devType = cleanDisplayValue(args[5]);
    const status = cleanDisplayValue(args[6]) || 'Offline';
    const medium = cleanDisplayValue(args[7]).toUpperCase();
    const portType = /^(WIFI|WLAN|WI-FI)$/.test(medium) || /^SSID/i.test(port) ? 'WIFI'
      : /^(ETH|ETHERNET|LAN)$/.test(medium) || /^LAN/i.test(port) ? 'ETH' : 'UNKNOWN';
    const duration = cleanDisplayValue(args[8]);
    const hostName = cleanDisplayValue(args[9]);
    const ip = address !== '0.0.0.0' && isValidHost(address) ? address : '';
    const userDevAlias = cleanDisplayValue(args[13]);
    const leaseRemainingSec = Number(args[15]) || 0;

    if (!mac && !ip) continue;

    const dedupeKey = [mac, ip, status].join('|');
    if (seenKeys.has(dedupeKey)) continue;
    seenKeys.add(dedupeKey);

    const online = status.toLowerCase() === 'online';
    const wifiMode = mac ? wifiModeByMac.get(mac) || '' : '';
    const name = userDevAlias || hostName || devType || ip;

    devices.push({
      domain,
      name,
      hostName,
      userDevAlias,
      devType,
      ip,
      mac,
      port,
      portType,
      ipType,
      status: online ? 'Online' : 'Offline',
      online,
      duration,
      leaseRemainingSec,
      wifiMode: portType === 'WIFI' ? wifiMode : '',
      rssi: null,
      rxRate: null,
      txRate: null,
      snr: null,
    });
  }

  return devices;
}

/**
 * Parses `/html/amp/wlaninfo/getassociateddeviceinfo.asp` output from Huawei ONTs
 * and returns a Map keyed by normalized MAC -> { rssi, rxRate, txRate, snr, workingMode }.
 */
export function parseHuaweiAssociatedDevices(rawText = '', clients = null) {
  const result = new Map();
  if (typeof rawText !== 'string' || !rawText) return result;

  const assocRegex = /new\s+stAssociatedDevice\(([^)]*)\)/g;
  let match;
  while ((match = assocRegex.exec(rawText)) !== null) {
    const args = splitQuotedArgs(match[1]);
    if (args.length < 10) continue;

    const mac = normalizeMac(args[1]);
    if (!mac) continue;

    const toNumOrNull = (val) => {
      const cleaned = cleanDisplayValue(val);
      if (!cleaned) return null;
      const num = Number(cleaned);
      return Number.isFinite(num) ? num : null;
    };

    if (clients) {
      const radio = /WLANConfiguration\.(\d+)\./i.exec(args[0]);
      const address = cleanDisplayValue(args[13]);
      clients.push({ mac, ip: address !== '0.0.0.0' && isValidHost(address) ? address : '',
        name: cleanDisplayValue(args[14]), port: radio ? 'SSID' + radio[1] : '',
        portType: 'WIFI', status: 'Online', online: true });
    }
    result.set(mac, {
      rssi: toNumOrNull(args[5]),
      rxRate: toNumOrNull(args[3]),
      txRate: toNumOrNull(args[4]),
      snr: toNumOrNull(args[7]),
      workingMode: cleanDisplayValue(args[9]),
    });
  }

  return result;
}

async function fetchWithTimeout(url, options = {}, timeoutMs = 6000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Authenticates to a Huawei ONT (Router 1) via `/asp/GetRandCount.asp` + `/login.cgi`,
 * fetches `/html/bbsp/common/GetLanUserDevInfo.asp`, logs out cleanly, and returns parsed clients.
 */
export async function fetchRouter1Devices({ host, username, password, timeoutMs = 6000 } = {}) {
  const cleanHost = String(host || '').trim();
  const cleanUser = String(username || '').trim();
  const rawPass = String(password ?? '');

  if (!isValidHost(cleanHost)) {
    throw new Error(`Invalid Router 1 host: "${cleanHost}"`);
  }
  if (!cleanUser || !rawPass) {
    throw new Error('Router 1 username and password are required.');
  }

  const baseUrl = `http://${cleanHost}`;
  let sessionCookie = '';

  try {
    const tokenRes = await fetchWithTimeout(`${baseUrl}/asp/GetRandCount.asp`, { method: 'POST' }, timeoutMs);
    if (!tokenRes.ok) {
      throw new Error(`Router 1 token request failed (HTTP ${tokenRes.status})`);
    }
    const token = (await tokenRes.text()).trim();
    if (!token || token.length < 8) {
      throw new Error('Router 1 returned an invalid login token.');
    }

    const form = new URLSearchParams({
      UserName: cleanUser,
      PassWord: Buffer.from(rawPass, 'utf8').toString('base64'),
      Language: 'english',
      'x.X_HW_Token': token,
    });

    const loginRes = await fetchWithTimeout(
      `${baseUrl}/login.cgi`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          Cookie: 'Cookie=body:Language:english:id=-1',
        },
        body: form.toString(),
        redirect: 'manual',
      },
      timeoutMs
    );

    const setCookie = loginRes.headers.get('set-cookie') || '';
    const firstSegment = setCookie.split(';')[0].trim();
    if (!firstSegment || !firstSegment.includes('sid=')) {
      throw new Error('Router 1 login failed — verify username/password or close other active admin sessions.');
    }
    sessionCookie = firstSegment;

    const devRes = await fetchWithTimeout(
      `${baseUrl}/html/bbsp/common/GetLanUserDevInfo.asp`,
      {
        method: 'GET',
        headers: { Cookie: sessionCookie },
      },
      timeoutMs
    );
    if (!devRes.ok) {
      throw new Error(`Failed to fetch Router 1 device list (HTTP ${devRes.status})`);
    }

    const rawText = await devRes.text();
    const devices = parseHuaweiLanUserDevInfo(rawText);
    // An expired session sometimes returns the login page with HTTP 200.
    if (!devices.length && !/new\s+Array\(\s*null\s*\)|UserDevices\s*=\s*\[\s*(?:null)?\s*\]/i.test(rawText)) {
      throw new Error('Router 1 returned an invalid device list.');
    }

    try {
      const assocRes = await fetchWithTimeout(
        `${baseUrl}/html/amp/wlaninfo/getassociateddeviceinfo.asp`,
        {
          method: 'GET',
          headers: { Cookie: sessionCookie },
        },
        timeoutMs
      );
      if (assocRes.ok) {
        const assocRaw = await assocRes.text();
        const associated = [];
        const assocMap = parseHuaweiAssociatedDevices(assocRaw, associated);
        for (const station of associated) {
          const live = devices.find(d => d.online && d.mac === station.mac);
          if (!live) devices.push(station);
          else {
            live.associated = true;
            live.ip ||= station.ip;
            live.name ||= station.name;
            live.portType = 'WIFI';
            live.port = station.port || live.port;
          }
        }
        for (const dev of devices) {
          const assoc = dev.mac ? assocMap.get(dev.mac) : null;
          if (!assoc) continue;
          dev.associated = true;
          dev.rssi = assoc.rssi;
          dev.rxRate = assoc.rxRate;
          dev.txRate = assoc.txRate;
          dev.snr = assoc.snr;
          if (!dev.wifiMode && assoc.workingMode && dev.portType === 'WIFI') {
            dev.wifiMode = assoc.workingMode;
          }
        }
      }
    } catch {
      // Optional RSSI enrichment; basic client sync still succeeds without it
    }

    const online = devices.filter((d) => d.online).length;
    const wifi = devices.filter((d) => d.portType === 'WIFI');
    const wired = devices.filter((d) => d.portType === 'ETH');

    return {
      ok: true,
      host: cleanHost,
      syncedAt: new Date().toISOString(),
      summary: {
        total: devices.length,
        online,
        wifiOnline: wifi.filter((d) => d.online).length,
        wifiTotal: wifi.length,
        wiredOnline: wired.filter((d) => d.online).length,
        wiredTotal: wired.length,
      },
      devices,
    };
  } finally {
    if (sessionCookie) {
      await fetchWithTimeout(
        `${baseUrl}/logout.cgi`,
        {
          method: 'POST',
          headers: { Cookie: sessionCookie },
        },
        2000
      ).catch(() => {});
    }
  }
}
