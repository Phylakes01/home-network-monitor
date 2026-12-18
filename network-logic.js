(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.NetworkLogic = factory();
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const SCHEMA_VERSION = 6;

  function clone(obj) {
    return JSON.parse(JSON.stringify(obj));
  }

  /**
   * Strictly validates an IPv4 address, IPv6 address, or RFC-compliant hostname.
   * Used both client-side and server-side to prevent invalid input or command injection.
   */
  function isValidHost(host) {
    if (typeof host !== 'string') return false;
    const trimmed = host.trim();
    if (!trimmed || trimmed.length > 253) return false;
    // Reject whitespace, leading hyphen, or shell metacharacters immediately
    if (/[\s;&|`$<>\\'"()!{}\[\]*?~#]/.test(trimmed)) return false;
    if (trimmed.startsWith('-')) return false;

    // Check IPv4
    const ipv4Match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(trimmed);
    if (ipv4Match) {
      for (let i = 1; i <= 4; i++) {
        const part = ipv4Match[i];
        if (part.length > 1 && part.startsWith('0')) return false;
        const num = Number(part);
        if (!Number.isInteger(num) || num < 0 || num > 255) return false;
      }
      return true;
    }

    // Reject all-numeric dotted strings that failed IPv4 (e.g., 999.1.1.1 or 1.2.3)
    if (/^[\d.]+$/.test(trimmed)) return false;

    // Check IPv6 (basic strict hex + colon format, including ::1)
    if (trimmed.includes(':')) {
      if (!/^[0-9a-fA-F:]+$/.test(trimmed)) return false;
      const doubleColons = (trimmed.match(/::/g) || []).length;
      if (doubleColons > 1) return false;
      const groups = trimmed.split(':').filter(Boolean);
      if (groups.length > 8) return false;
      if (doubleColons === 0 && trimmed.split(':').length !== 8) return false;
      return groups.every((g) => g.length >= 1 && g.length <= 4);
    }

    // Check RFC 1123 hostname
    const labels = trimmed.split('.');
    if (labels.some((l) => l.length === 0 || l.length > 63)) return false;
    return labels.every((l) => /^[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?$/.test(l));
  }

  function createDefaultTopology() {
    return {
      version: SCHEMA_VERSION,
      name: 'Home 3-Router Network',
      stpProtection: {
        enabled: false,
        mode: 'rstp',
        rootBridgeId: 'router-1',
      },
      iconOverrides: {},
      nodes: [
        {
          id: 'internet',
          name: 'Internet (ISP)',
          shortName: 'Internet',
          type: 'internet',
          icon: 'internet',
          location: 'WAN / Upstream',
          ip: '1.1.1.1',
          ipPlaceholder: '1.1.1.1 or 8.8.8.8',
          notes: 'External connectivity probe (Cloudflare DNS by default).',
          core: true,
          highLatencyMs: 150,
        },
        {
          id: 'router-1',
          name: 'Router 1 (Main Router)',
          shortName: 'Router 1',
          type: 'router',
          icon: 'router',
          role: 'Main Gateway',
          location: '1st Floor / Main',
          ip: '192.168.100.1',
          ipPlaceholder: 'e.g. 192.168.100.1 (Default Gateway)',
          notes: 'Primary ISP gateway router (192.168.100.1) feeding 2nd Floor Router 2 (LAN 1) and TV Plus (LAN 2).',
          core: true,
          highLatencyMs: 40,
          ports: [
            {
              id: 'wan',
              label: 'WAN',
              sublabel: 'ISP',
              role: 'wan',
              connectedTo: 'internet',
              connectedPort: 'isp',
              description: 'ISP / Fiber Modem Uplink',
              core: true,
            },
            {
              id: 'lan1',
              label: 'LAN 1',
              role: 'lan',
              connectedTo: 'router-2',
              connectedPort: 'lan1',
              description: '2nd Floor Router 2',
              core: true,
            },
            {
              id: 'lan2',
              label: 'LAN 2',
              role: 'lan',
              connectedTo: 'tv-plus',
              connectedPort: 'eth0',
              description: 'TV Plus',
              core: true,
            },
            {
              id: 'lan3',
              label: 'LAN 3',
              role: 'lan',
              connectedTo: null,
              connectedPort: null,
              description: 'Blank',
              core: false,
            },
            {
              id: 'lan4',
              label: 'LAN 4',
              role: 'lan',
              connectedTo: null,
              connectedPort: null,
              description: 'Blank',
              core: false,
            },
          ],
        },
        {
          id: 'tv-plus',
          name: 'TV Plus',
          shortName: 'TV Plus',
          type: 'media',
          icon: 'tv-plus',
          role: 'ABS-CBN TVplus Receiver',
          location: '1st Floor (Router 1 LAN 2)',
          ip: '192.168.100.2',
          ipPlaceholder: 'e.g. 192.168.100.2 (confirmed)',
          notes: 'Confirmed IP: 192.168.100.2 (connected to Router 1 LAN 2).',
          core: true,
          highLatencyMs: 60,
        },
        {
          id: 'router-2',
          name: 'Router 2 (2nd Floor)',
          shortName: 'Router 2',
          type: 'router',
          icon: 'router',
          role: '2nd Floor Distribution',
          location: '2nd Floor',
          ip: '192.168.1.2',
          wifiBroadcastOff: true,
          ipPlaceholder: 'e.g. 192.168.1.2 (confirmed)',
          notes:
            'Confirmed gateway/admin page: http://192.168.1.2/ (reachable via PC secondary IP 192.168.1.50). Wired LAN 1 <-> Router 1 LAN 1 (LAN-to-LAN). Wi-Fi broadcast is OFF; feeds PC on LAN 2 and Router 3 (192.168.1.1) on LAN 3.',
          core: true,
          highLatencyMs: 50,
          ports: [
            {
              id: 'lan1',
              label: 'LAN 1',
              sublabel: 'Uplink',
              role: 'lan-uplink',
              connectedTo: 'router-1',
              connectedPort: 'lan1',
              description: 'Main Router (Router 1)',
              core: true,
            },
            {
              id: 'lan2',
              label: 'LAN 2',
              role: 'lan',
              connectedTo: 'pc',
              connectedPort: 'eth0',
              description: 'PC',
              core: true,
            },
            {
              id: 'lan3',
              label: 'LAN 3',
              role: 'lan',
              connectedTo: 'router-3',
              connectedPort: 'lan1-wan',
              description: 'Router 3',
              core: true,
            },
            {
              id: 'lan4',
              label: 'LAN 4',
              role: 'lan',
              connectedTo: null,
              connectedPort: null,
              description: 'Blank',
              core: false,
            },
          ],
        },
        {
          id: 'pc',
          name: 'PC',
          shortName: 'PC',
          type: 'pc',
          icon: 'pc',
          role: 'Desktop Workstation',
          location: '2nd Floor (Router 2 LAN 2)',
          ip: '192.168.100.80',
          secondaryIps: ['192.168.1.50'],
          ipPlaceholder: 'e.g. 192.168.100.80 (secondary: 192.168.1.50)',
          notes: 'Connected to Router 2 LAN 2 (Realtek PCIe GbE). Static IPs: 192.168.100.80 (Router 1 subnet) and 192.168.1.50 (Router 2 192.168.1.2 / Router 3 192.168.1.1 subnet).',
          core: true,
          highLatencyMs: 30,
        },
        {
          id: 'router-3',
          name: 'Router 3 (3rd Router)',
          shortName: 'Router 3',
          type: 'router',
          icon: 'router',
          role: 'WDS Wireless Bridge / Wi-Fi Booster',
          location: 'Downstream of Router 2',
          ip: '192.168.1.1',
          ipPlaceholder: 'e.g. 192.168.1.1 (confirmed) or 192.168.100.3',
          notes:
            'Confirmed gateway/admin page: http://192.168.1.1/ (reachable via PC secondary IP 192.168.1.50). Plugged into Router 2 LAN 3 via LAN 1 (labeled WAN underneath) with WDS Bridging enabled to boost Router 1 Wi-Fi. LAN 2–4 are blank.',
          core: true,
          highLatencyMs: 60,
          wanComboWarning: true,
          wdsBridging: {
            enabled: true,
            targetNodeId: 'router-1',
          },
          ports: [
            {
              id: 'lan1-wan',
              label: 'LAN 1',
              sublabel: 'WAN',
              role: 'wan-combo',
              connectedTo: 'router-2',
              connectedPort: 'lan3',
              description: 'Connected to Router 2 LAN 3 (labeled WAN underneath · WDS Bridging ON)',
              warning: 'wan-port-uplink',
              core: true,
            },
            {
              id: 'lan2',
              label: 'LAN 2',
              role: 'lan',
              connectedTo: null,
              connectedPort: null,
              description: 'Blank',
              core: false,
            },
            {
              id: 'lan3',
              label: 'LAN 3',
              role: 'lan',
              connectedTo: null,
              connectedPort: null,
              description: 'Blank',
              core: false,
            },
            {
              id: 'lan4',
              label: 'LAN 4',
              role: 'lan',
              connectedTo: null,
              connectedPort: null,
              description: 'Blank',
              core: false,
            },
          ],
        },
      ],
      links: [
        {
          id: 'link-isp-r1',
          from: 'internet',
          fromPort: 'ISP',
          to: 'router-1',
          toPort: 'WAN',
          kind: 'wan',
          label: 'ISP -> WAN',
        },
        {
          id: 'link-r1-r2',
          from: 'router-1',
          fromPort: 'LAN 1',
          to: 'router-2',
          toPort: 'LAN 1',
          kind: 'lan-to-lan',
          label: 'LAN 1 <-> LAN 1',
        },
        {
          id: 'link-r1-tv',
          from: 'router-1',
          fromPort: 'LAN 2',
          to: 'tv-plus',
          toPort: 'ETH',
          kind: 'device',
          label: 'LAN 2 -> TV Plus',
        },
        {
          id: 'link-r2-pc',
          from: 'router-2',
          fromPort: 'LAN 2',
          to: 'pc',
          toPort: 'ETH',
          kind: 'device',
          label: 'LAN 2 -> PC',
        },
        {
          id: 'link-r2-r3',
          from: 'router-2',
          fromPort: 'LAN 3',
          to: 'router-3',
          toPort: 'LAN 1 / WAN',
          kind: 'wan-caution',
          label: 'LAN 3 -> LAN 1 (WAN)',
        },
      ],
    };
  }

  /**
   * Returns the updated flat Wired AP topology (R1 192.168.100.1 -> R2 192.168.100.250 -> R3 192.168.100.251).
   * Used as the UI baseline and Reset target while keeping createDefaultTopology() intact for legacy fixtures.
   */
  function createWiredApTopology() {
    return {
      version: SCHEMA_VERSION,
      name: 'Home 3-Router Network (Wired AP)',
      stpProtection: {
        enabled: false,
        mode: 'rstp',
        rootBridgeId: 'router-1',
      },
      iconOverrides: {},
      nodes: [
        {
          id: 'internet',
          name: 'Internet (ISP)',
          shortName: 'Internet',
          type: 'internet',
          icon: 'internet',
          location: 'WAN / Upstream',
          ip: '1.1.1.1',
          ipPlaceholder: '1.1.1.1 or 8.8.8.8',
          notes: 'External connectivity probe (Cloudflare DNS by default).',
          core: true,
          highLatencyMs: 150,
        },
        {
          id: 'router-1',
          name: 'Router 1 (Main Router)',
          shortName: 'Router 1',
          type: 'router',
          icon: 'router',
          role: 'Main Gateway / DHCP Server',
          location: '1st Floor / Main',
          ip: '192.168.100.1',
          mac: '02:11:22:33:44:01',
          ipPlaceholder: 'e.g. 192.168.100.1 (Default Gateway)',
          notes:
            'Huawei EG8041X6-10 primary ISP gateway (192.168.100.1). DHCP pool: 192.168.100.2–192.168.100.200 (reserving .201–.254 for static APs/switches). 2.4G SSID: HomeWiFi (Ch 1), 5G: HomeWiFi-5G. Feeds Router 2 (LAN 1) and TV Plus (LAN 2).',
          core: true,
          highLatencyMs: 40,
          ports: [
            {
              id: 'wan',
              label: 'WAN',
              sublabel: 'ISP',
              role: 'wan',
              connectedTo: 'internet',
              connectedPort: 'isp',
              description: 'ISP / Fiber Modem Uplink',
              core: true,
            },
            {
              id: 'lan1',
              label: 'LAN 1',
              role: 'lan',
              connectedTo: 'router-2',
              connectedPort: 'lan1',
              description: '2nd Floor Router 2 (192.168.100.250)',
              core: true,
            },
            {
              id: 'lan2',
              label: 'LAN 2',
              role: 'lan',
              connectedTo: 'tv-plus',
              connectedPort: 'eth0',
              description: 'TV Plus',
              core: true,
            },
            {
              id: 'lan3',
              label: 'LAN 3',
              role: 'lan',
              connectedTo: null,
              connectedPort: null,
              description: 'Blank',
              core: false,
            },
            {
              id: 'lan4',
              label: 'LAN 4',
              role: 'lan',
              connectedTo: null,
              connectedPort: null,
              description: 'Blank',
              core: false,
            },
          ],
        },
        {
          id: 'tv-plus',
          name: 'TV Plus',
          shortName: 'TV Plus',
          type: 'media',
          icon: 'tv-plus',
          role: 'Media Receiver',
          location: 'TV PLUS (Router 1 LAN 2)',
          ip: '192.168.100.2',
          mac: '02:11:22:33:44:02',
          ipPlaceholder: 'e.g. 192.168.100.2 (confirmed)',
          notes:
            'Connected to Router 1 LAN 2 (DHCP lease 192.168.100.2). Previous conflict with Router 2 cleared after moving Router 2 to 192.168.100.250.',
          core: true,
          highLatencyMs: 60,
        },
        {
          id: 'router-2',
          name: 'Router 2 (2nd Floor)',
          shortName: 'Router 2',
          type: 'router',
          icon: 'router',
          role: 'Wired Switch / Distribution Bridge',
          location: '2nd Floor',
          ip: '192.168.100.250',
          mac: '02:11:22:33:44:03',
          wifiBroadcastOff: true,
          ipPlaceholder: 'e.g. 192.168.100.250 (confirmed)',
          notes:
            'FiberHome HG6245D admin page: http://192.168.100.250/ (flat R1 subnet, DHCP OFF, DHCPv6 OFF, stale GPON WAN disabled, Wi-Fi OFF). Wired LAN 1 <-> Router 1 LAN 1; feeds PC on LAN 2 and Router 3 Wired AP (192.168.100.251) on LAN 3.',
          core: true,
          highLatencyMs: 50,
          ports: [
            {
              id: 'lan1',
              label: 'LAN 1',
              sublabel: 'Uplink',
              role: 'lan-uplink',
              connectedTo: 'router-1',
              connectedPort: 'lan1',
              description: 'Main Router (Router 1)',
              core: true,
            },
            {
              id: 'lan2',
              label: 'LAN 2',
              role: 'lan',
              connectedTo: 'pc',
              connectedPort: 'eth0',
              description: 'PC',
              core: true,
            },
            {
              id: 'lan3',
              label: 'LAN 3',
              role: 'lan',
              connectedTo: 'router-3',
              connectedPort: 'lan1',
              description: 'Router 3 Wired AP (192.168.100.251)',
              core: true,
            },
            {
              id: 'lan4',
              label: 'LAN 4',
              role: 'lan',
              connectedTo: null,
              connectedPort: null,
              description: 'Blank',
              core: false,
            },
            {
              id: 'usb',
              label: 'USB',
              sublabel: 'USB 2.0',
              role: 'usb',
              connectedTo: null,
              connectedPort: null,
              description: 'Blank',
              core: false,
            },
          ],
        },
        {
          id: 'pc',
          name: 'PC',
          shortName: 'PC',
          type: 'pc',
          icon: 'pc',
          role: 'Desktop Workstation',
          location: '2nd Floor (Router 2 LAN 2)',
          ip: '192.168.100.80',
          mac: '02:11:22:33:44:04',
          secondaryMacs: ['02:11:22:33:44:05'],
          secondaryIps: ['192.168.1.50'],
          ipPlaceholder: 'e.g. 192.168.100.80',
          notes:
            'Connected to Router 2 LAN 2 (Realtek PCIe GbE). Primary static IP: 192.168.100.80 on Router 1 flat subnet (reaches R1 .1, R2 .250, and R3 .251 directly).',
          core: true,
          highLatencyMs: 30,
        },
        {
          id: 'router-3',
          name: 'Router 3 (Wired AP)',
          shortName: 'Router 3',
          type: 'router',
          icon: 'router',
          role: 'Wired AP (Router 1 Extension)',
          location: 'Downstream of Router 2',
          ip: '192.168.100.251',
          mac: '02:11:22:33:44:06',
          secondaryMacs: ['02:11:22:33:44:07', '02:11:22:33:44:08'],
          ipPlaceholder: 'e.g. 192.168.100.251 (Wired AP)',
          notes:
            'Mercusys MW325R configured as Wired Access Point of Router 1 (http://192.168.100.251/). WDS Bridging OFF, DHCP Server OFF, WAN isolated (10.255.255.2), SSID HomeWiFi on Ch 11 (non-overlapping with R1 Ch 1). Connect Router 2 LAN 3 cable into Router 3 LAN 1 (not WAN) for flat 192.168.100.x wired backhaul.',
          core: true,
          highLatencyMs: 60,
          wanComboWarning: false,
          apMode: true,
          wdsBridging: {
            enabled: false,
            targetNodeId: 'router-1',
          },
          ports: [
            {
              id: 'lan1',
              label: 'LAN 1',
              sublabel: 'Uplink',
              role: 'lan-uplink',
              connectedTo: 'router-2',
              connectedPort: 'lan3',
              description: 'Wired AP Uplink <-> Router 2 LAN 3',
              core: true,
            },
            {
              id: 'lan2',
              label: 'LAN 2',
              role: 'lan',
              connectedTo: null,
              connectedPort: null,
              description: 'Blank',
              core: false,
            },
            {
              id: 'lan3',
              label: 'LAN 3',
              role: 'lan',
              connectedTo: null,
              connectedPort: null,
              description: 'Blank',
              core: false,
            },
          ],
        },
      ],
      links: [
        {
          id: 'link-isp-r1',
          from: 'internet',
          fromPort: 'ISP',
          to: 'router-1',
          toPort: 'WAN',
          kind: 'wan',
          label: 'ISP -> WAN',
        },
        {
          id: 'link-r1-r2',
          from: 'router-1',
          fromPort: 'LAN 1',
          to: 'router-2',
          toPort: 'LAN 1',
          kind: 'lan-to-lan',
          label: 'LAN 1 <-> LAN 1',
        },
        {
          id: 'link-r1-tv',
          from: 'router-1',
          fromPort: 'LAN 2',
          to: 'tv-plus',
          toPort: 'ETH',
          kind: 'device',
          label: 'LAN 2 -> TV Plus',
        },
        {
          id: 'link-r2-pc',
          from: 'router-2',
          fromPort: 'LAN 2',
          to: 'pc',
          toPort: 'ETH',
          kind: 'device',
          label: 'LAN 2 -> PC',
        },
        {
          id: 'link-r2-r3',
          from: 'router-2',
          fromPort: 'LAN 3',
          to: 'router-3',
          toPort: 'LAN 1',
          kind: 'lan-to-lan',
          label: 'LAN 3 <-> LAN 1 (Wired AP)',
        },
      ],
    };
  }

  function validateTopology(config) {
    const errors = [];
    if (!config || typeof config !== 'object') {
      return { valid: false, errors: ['Config must be an object.'] };
    }
    if (!Array.isArray(config.nodes) || config.nodes.length === 0) {
      errors.push('Config must contain a non-empty nodes array.');
    }
    if (!Array.isArray(config.links)) {
      errors.push('Config must contain a links array.');
    }
    if (errors.length > 0) return { valid: false, errors };

    const nodeIds = new Set();
    for (const node of config.nodes) {
      if (!node || typeof node !== 'object') {
        errors.push('Every node must be an object.');
        continue;
      }
      if (typeof node.id !== 'string' || !node.id.trim()) {
        errors.push('Every node must have a non-empty string id.');
      } else if (nodeIds.has(node.id)) {
        errors.push(`Duplicate node id: ${node.id}`);
      } else {
        nodeIds.add(node.id);
      }
      if (typeof node.name !== 'string' || !node.name.trim()) {
        errors.push(`Node ${node.id || '(unknown)'} must have a non-empty name.`);
      }
      if (node.ip && typeof node.ip === 'string' && node.ip.trim() !== '' && !isValidHost(node.ip)) {
        errors.push(`Node ${node.id} has an invalid IP/host: "${node.ip}"`);
      }
    }

    for (const link of config.links) {
      if (!link || typeof link !== 'object') {
        errors.push('Every link must be an object.');
        continue;
      }
      if (!nodeIds.has(link.from) || !nodeIds.has(link.to)) {
        errors.push(`Link ${link.id || '(unknown)'} references missing node (${link.from} -> ${link.to}).`);
      }
    }

    return { valid: errors.length === 0, errors };
  }

  function computePortSummary(topology) {
    const routers = (topology.nodes || []).filter((n) => n.type === 'router' && Array.isArray(n.ports));
    let totalLan = 0;
    let usedLan = 0;
    let freeLan = 0;
    const perRouter = [];

    for (const router of routers) {
      const lanPorts = router.ports.filter((p) => p.role !== 'wan' && p.role !== 'usb');
      const used = lanPorts.filter((p) => Boolean(p.connectedTo)).length;
      const free = lanPorts.length - used;
      totalLan += lanPorts.length;
      usedLan += used;
      freeLan += free;
      perRouter.push({
        id: router.id,
        name: router.name,
        totalLan: lanPorts.length,
        usedLan: used,
        freeLan: free,
      });
    }

    return { totalLan, usedLan, freeLan, perRouter };
  }

  /**
   * Given a failed node ID, computes which devices lose connectivity to the upstream root ('internet').
   */
  function computeDownstreamImpact(topology, failedNodeId) {
    const nodes = topology.nodes || [];
    const links = topology.links || [];
    const nodeMap = new Map(nodes.map((n) => [n.id, n]));

    if (!nodeMap.has(failedNodeId)) {
      return {
        failedNodeId,
        affectedIds: [],
        unaffectedIds: nodes.map((n) => n.id),
        scope: 'none',
      };
    }

    if (failedNodeId === 'internet') {
      const allLocal = nodes.filter((n) => n.id !== 'internet').map((n) => n.id);
      return {
        failedNodeId,
        affectedIds: allLocal,
        unaffectedIds: [],
        scope: 'wan-outage',
      };
    }

    // Build undirected adjacency list excluding failedNodeId
    const adj = new Map();
    for (const n of nodes) {
      if (n.id !== failedNodeId) adj.set(n.id, []);
    }
    for (const link of links) {
      if (link.from === failedNodeId || link.to === failedNodeId) continue;
      if (adj.has(link.from) && adj.has(link.to)) {
        adj.get(link.from).push(link.to);
        adj.get(link.to).push(link.from);
      }
    }
    // Include active wireless WDS bridge paths so WDS-bridged routers accurately reflect upstream reachability
    for (const n of nodes) {
      const targetId = n.wdsBridging?.enabled ? n.wdsBridging.targetNodeId : null;
      if (!targetId || n.id === failedNodeId || targetId === failedNodeId) continue;
      if (adj.has(n.id) && adj.has(targetId)) {
        adj.get(n.id).push(targetId);
        adj.get(targetId).push(n.id);
      }
    }

    // BFS from 'internet' (or fallback to 'router-1' if no internet node)
    const rootId = adj.has('internet') ? 'internet' : adj.has('router-1') ? 'router-1' : null;
    const reachable = new Set();
    if (rootId) {
      const queue = [rootId];
      reachable.add(rootId);
      while (queue.length > 0) {
        const curr = queue.shift();
        for (const next of adj.get(curr) || []) {
          if (!reachable.has(next)) {
            reachable.add(next);
            queue.push(next);
          }
        }
      }
    }

    const affectedIds = [];
    const unaffectedIds = [];
    for (const n of nodes) {
      if (n.id === failedNodeId) continue;
      if (reachable.has(n.id)) {
        unaffectedIds.push(n.id);
      } else {
        affectedIds.push(n.id);
      }
    }

    return {
      failedNodeId,
      affectedIds,
      unaffectedIds,
      scope: affectedIds.length > 0 ? 'cascade' : 'isolated',
    };
  }

  /**
   * Evaluates Layer-2 Spanning Tree Protocol (IEEE 802.1w RSTP) across all router bridges.
   * Wired Ethernet links (path cost 19) take priority over WDS Wi-Fi bridges (cost 100);
   * redundant cycle-forming links are held in BLOCKING (Alternate) state when STP is enabled,
   * and automatically fail over to FORWARDING if the primary wired path goes offline.
   */
  function evaluateStpState(topology, telemetry = {}) {
    const stpCfg = topology?.stpProtection || {};
    const stpEnabled = Boolean(stpCfg.enabled);
    const rootBridgeId = stpCfg.rootBridgeId || 'router-1';
    const nodes = topology?.nodes || [];
    const links = topology?.links || [];
    const routerMap = new Map(nodes.filter((n) => n.type === 'router').map((n) => [n.id, n]));

    const rawEdges = [];
    for (const link of links) {
      if (!link || !routerMap.has(link.from) || !routerMap.has(link.to)) continue;
      if (link.from === link.to) continue;
      rawEdges.push({
        id: link.id,
        from: link.from,
        to: link.to,
        medium: 'wired',
        cost: 19,
        wdsNodeId: null,
      });
    }

    for (const node of routerMap.values()) {
      const targetId = node.wdsBridging?.enabled ? node.wdsBridging.targetNodeId : null;
      if (!targetId || !routerMap.has(targetId) || node.id === targetId) continue;
      rawEdges.push({
        id: `wds-${node.id}-${targetId}`,
        from: node.id,
        to: targetId,
        medium: 'wds',
        cost: 100,
        wdsNodeId: node.id,
      });
    }

    const isNodeExplicitlyDown = (nodeId) => {
      const tel = telemetry?.[nodeId];
      return Boolean(tel && tel.alive === false);
    };

    const activeEdges = [];
    const downEdges = [];
    for (const edge of rawEdges) {
      if (isNodeExplicitlyDown(edge.from) || isNodeExplicitlyDown(edge.to)) {
        downEdges.push({ ...edge, state: 'DOWN', role: 'LINK DOWN' });
      } else {
        activeEdges.push(edge);
      }
    }

    // Kruskal MST ordered by path cost ascending, preferring direct Root Bridge uplinks on ties
    activeEdges.sort((a, b) => {
      if (a.cost !== b.cost) return a.cost - b.cost;
      const aRoot = a.from === rootBridgeId || a.to === rootBridgeId ? 0 : 1;
      const bRoot = b.from === rootBridgeId || b.to === rootBridgeId ? 0 : 1;
      return aRoot - bRoot;
    });

    const parent = new Map();
    for (const id of routerMap.keys()) parent.set(id, id);
    const find = (x) => {
      let cur = x;
      while (parent.get(cur) !== cur) {
        parent.set(cur, parent.get(parent.get(cur)));
        cur = parent.get(cur);
      }
      return cur;
    };
    const union = (a, b) => {
      const ra = find(a);
      const rb = find(b);
      if (ra === rb) return false;
      parent.set(rb, ra);
      return true;
    };

    const evaluatedEdges = [...downEdges];
    const blockedEdgeIds = [];
    const blockedWdsNodeIds = [];
    let hasPhysicalLoop = false;

    for (const edge of activeEdges) {
      const merged = union(edge.from, edge.to);
      if (merged) {
        evaluatedEdges.push({ ...edge, state: 'FORWARDING', role: 'ROOT/DESIGNATED' });
      } else {
        hasPhysicalLoop = true;
        if (stpEnabled) {
          blockedEdgeIds.push(edge.id);
          if (edge.wdsNodeId) blockedWdsNodeIds.push(edge.wdsNodeId);
          evaluatedEdges.push({ ...edge, state: 'BLOCKING', role: 'ALTERNATE (BLK)' });
        } else {
          evaluatedEdges.push({ ...edge, state: 'LOOP_RISK', role: 'UNBLOCKED LOOP' });
        }
      }
    }

    const wiredDown = downEdges.some((e) => e.medium === 'wired');
    const wdsForwarding = evaluatedEdges.some((e) => e.medium === 'wds' && e.state === 'FORWARDING');
    const loopPrevented = hasPhysicalLoop && stpEnabled && blockedEdgeIds.length > 0;
    const activeLoopRisk = hasPhysicalLoop && !stpEnabled;

    return {
      enabled: stpEnabled,
      mode: 'RSTP (802.1w)',
      rootBridgeId,
      hasPhysicalLoop,
      loopPrevented,
      activeLoopRisk,
      failoverActive: stpEnabled && wiredDown && wdsForwarding,
      blockedEdgeIds,
      blockedWdsNodeIds,
      edges: evaluatedEdges,
    };
  }

  /**
   * Enables/configures STP Loop Prevention (RSTP) and optionally marks Router 3 as
   * Access Point (AP) Mode so both WDS loop risk and WAN Double-NAT cautions are resolved.
   */
  function applyStpLoopPrevention(topology, options = {}) {
    const next = clone(topology);
    const enabled = options.enabled !== undefined ? Boolean(options.enabled) : true;
    const rootBridgeId = options.rootBridgeId || next.stpProtection?.rootBridgeId || 'router-1';
    next.stpProtection = {
      enabled,
      mode: 'rstp',
      rootBridgeId,
    };

    if (options.enableApModeOnR3 !== undefined) {
      const r3 = (next.nodes || []).find((n) => n.id === 'router-3');
      if (r3) {
        r3.apMode = Boolean(options.enableApModeOnR3);
      }
    }

    return next;
  }

  function evaluateWiringDiagnostics(topology) {
    const findings = [];
    const nodes = topology.nodes || [];
    const links = topology.links || [];
    const stp = evaluateStpState(topology);

    // 0. Check WDS Bridging + Wired Uplink conflict (or active STP loop guard)
    for (const node of nodes) {
      if (!node.wdsBridging?.enabled) continue;
      const wiredUplink = Array.isArray(node.ports)
        ? node.ports.find(
            (p) => p.connectedTo && (p.role === 'wan-combo' || p.role === 'wan' || p.role === 'lan-uplink')
          )
        : null;
      const targetNode = nodes.find((n) => n.id === node.wdsBridging.targetNodeId);
      const targetLabel = targetNode?.shortName || 'Router 1';
      const targetIp = (targetNode?.ip || '').trim();
      const targetMatch = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(targetIp);
      const suggestedR3Ip = targetMatch ? `${targetMatch[1]}.${targetMatch[2]}.${targetMatch[3]}.3` : '192.168.100.3';

      if (wiredUplink) {
        if (stp.enabled && stp.blockedWdsNodeIds.includes(node.id)) {
          findings.push({
            id: `stp-loop-prevented-${node.id}`,
            severity: 'info',
            nodeId: node.id,
            portId: wiredUplink.id,
            title: `STP Loop Prevention Active: ${node.shortName || node.name} WDS Blocked (Standby Failover)`,
            detail:
              `IEEE 802.1w RSTP elected ${targetLabel} as Root Bridge. Traffic forwards over the faster Ethernet path (cost 19), while the redundant WDS Wi-Fi bridge (cost 100) is held in Alternate/Blocking (BLK) state to prevent Layer-2 broadcast storms — automatically failing over only if the wired uplink drops.`,
            recommendation:
              `Apply this on your physical routers too: on ${node.shortName || node.name}, either keep the LAN 3 cable with WDS OFF (Access Point Mode, DHCP OFF), or enable STP/Loopback Detection on your bridges.`,
          });
        } else {
          findings.push({
            id: `wds-wired-conflict-${node.id}`,
          severity: 'warning',
          nodeId: node.id,
          portId: wiredUplink.id,
          title: `${node.shortName || node.name}: WDS Bridging ON + LAN 3 Cable (Loop & Visibility Risk)`,
          detail:
            `${node.shortName || node.name} has WDS Bridging enabled to ${targetLabel} while also wired to Router 2 (LAN 3) via its ${wiredUplink.label} (${wiredUplink.sublabel || 'WAN'}) port. In WDS mode, routers operate as a Layer-2 wireless bridge—often disabling/NAT-isolating the WAN port or keeping a hidden/conflicting LAN IP (e.g., 192.168.0.1 or conflicting 192.168.1.1)—which is why it does not show up in ARP/ping. Running both Ethernet and WDS to the same LAN also risks a Layer-2 switching loop.`,
          recommendation:
            `Recommended (wired backhaul, fastest & stable): Turn OFF WDS Bridging on ${node.shortName || node.name}, keep the LAN 3 cable, set ${node.shortName || node.name} to Access Point (AP) Mode with DHCP off and a static IP like ${suggestedR3Ip}. Or for pure wireless WDS: unplug the LAN 3 cable and assign ${suggestedR3Ip} with DHCP off.`,
        });
        }
      } else {
        findings.push({
          id: `wds-wireless-only-${node.id}`,
          severity: 'info',
          nodeId: node.id,
          title: `${node.shortName || node.name}: Wireless WDS Bridge to ${targetLabel}`,
          detail:
            `${node.shortName || node.name} is configured as a wireless WDS bridge to ${targetLabel}. Transparent L2 bridges only appear in ARP/ping when configured with a reachable static IP on ${targetLabel}'s subnet.`,
          recommendation:
            `Set ${node.shortName || node.name}'s LAN IP to ${suggestedR3Ip} with DHCP disabled so your PC can ping and manage it directly.`,
        });
      }
    }

    // 1. Check WAN-combo port uplink (Router 3 LAN 1 / WAN)
    for (const node of nodes) {
      if (!Array.isArray(node.ports)) continue;
      for (const port of node.ports) {
        if (port.role === 'wan-combo' && port.connectedTo) {
          if (node.apMode) {
            findings.push({
              id: `ap-mode-ok-${node.id}`,
              severity: 'info',
              nodeId: node.id,
              portId: port.id,
              title: `${node.shortName || node.name}: Access Point (AP) Mode Active (${port.label} / ${port.sublabel || 'WAN'} Bridged)`,
              detail:
                `${node.shortName || node.name} is tracked in Access Point (AP) Mode so its ${port.label} (${port.sublabel || 'WAN'}) port bridges directly without Double NAT or WAN firewall blocks.`,
              recommendation:
                'Confirm DHCP Server is disabled on your physical Router 3 admin page and its static LAN IP sits on the same flat subnet as Router 1 (e.g. 192.168.100.3).',
            });
          } else {
            findings.push({
              id: `wan-combo-${node.id}-${port.id}`,
              severity: 'warning',
              nodeId: node.id,
              portId: port.id,
              title: `${node.shortName || node.name}: Uplink plugged into ${port.label} (${port.sublabel || 'WAN'})`,
              detail:
                'The cable from Router 2 (LAN 3) goes into the port labeled WAN underneath to boost Router 1 Wi-Fi broadcast. If Router 3 is in default Router Mode, the WAN firewall blocks inbound ping/admin access and creates Double NAT; if WDS is ON, the WAN port may be disabled or cause a loop.',
              recommendation:
                'Turn OFF WDS Bridging and set Router 3 to Access Point (AP) Mode (with DHCP off) so Wi-Fi clients stay on Router 1\'s 192.168.100.x network—or move the cable to Router 3 LAN 2 with DHCP disabled.',
            });
          }
        }
      }
    }

    // 2. Check LAN-to-LAN router links (Router 1 LAN 1 <-> Router 2 LAN 1)
    for (const link of links) {
      if (link.kind === 'lan-to-lan') {
        const fromNode = nodes.find((n) => n.id === link.from);
        const toNode = nodes.find((n) => n.id === link.to);
        const fromIp = (fromNode?.ip || '').trim();
        const toIp = (toNode?.ip || '').trim();
        const fromParts = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(fromIp);
        const toParts = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(toIp);
        const suggestedIp = fromParts ? `${fromParts[1]}.${fromParts[2]}.${fromParts[3]}.2` : '192.168.1.2';

        const sameSubnet =
          Boolean(fromParts && toParts) &&
          `${fromParts[1]}.${fromParts[2]}.${fromParts[3]}` === `${toParts[1]}.${toParts[2]}.${toParts[3]}`;

        findings.push({
          id: `lan-to-lan-${link.id}`,
          severity: 'info',
          nodeId: link.to,
          title: `LAN-to-LAN Cascade: ${fromNode?.shortName || link.from} (${link.fromPort}) <-> ${toNode?.shortName || link.to} (${link.toPort})`,
          detail:
            'Connecting two routers LAN-to-LAN creates one flat local network (ideal for sharing files/printers and avoiding Double NAT), as long as only Router 1 runs the DHCP server.',
          recommendation: sameSubnet
            ? `${toNode?.shortName || 'Downstream router'} (${toIp}) is already on the same flat ${fromParts[1]}.${fromParts[2]}.${fromParts[3]}.x subnet with no Double NAT. Confirm DHCP Server remains disabled on ${toNode?.shortName || 'this device'}.`
            : `Confirm that ${toNode?.shortName || 'Router 2'} has DHCP disabled and uses a static LAN IP outside Router 1's DHCP pool (e.g., ${suggestedIp}).`,
        });

        if (fromParts && toParts) {
          const fromPrefix = `${fromParts[1]}.${fromParts[2]}.${fromParts[3]}`;
          const toPrefix = `${toParts[1]}.${toParts[2]}.${toParts[3]}`;
          if (fromPrefix !== toPrefix) {
            findings.push({
              id: `cross-subnet-${link.id}`,
              severity: 'info',
              nodeId: link.to,
              title: `Cross-Subnet LAN Link: ${fromPrefix}.x <-> ${toPrefix}.x`,
              detail: `${fromNode?.shortName || link.from} (${fromIp}) and ${toNode?.shortName || link.to} (${toIp}) are on different /24 subnets (${fromPrefix}.x vs ${toPrefix}.x).`,
              recommendation: `Devices need a secondary static IP on ${toPrefix}.x (such as your PC's 192.168.1.50) to reach ${toNode?.shortName || 'Router 2'}'s admin page, unless ${toNode?.shortName || 'Router 2'} is moved to ${suggestedIp} with DHCP disabled.`,
            });
          }
        }
      }
    }

    // 2b. Check Router 2 missing IP / active DHCP + Wi-Fi off misconception
    const r2 = nodes.find((n) => n.id === 'router-2');
    if (r2 && !(r2.ip || '').trim()) {
      findings.push({
        id: 'router-2-missing-ip-dhcp',
        severity: 'warning',
        nodeId: 'router-2',
        title: 'Router 2: IP Not Visible (Wi-Fi OFF, Default Gateway/DHCP Active)',
        detail:
          'Turning off Wi-Fi broadcasting on Router 2 does not delete its wired LAN IP. Because its default gateway/DHCP was not turned off on a LAN-to-LAN link, Router 2 is likely either at 192.168.100.100 (seen in ARP), on a different factory subnet (e.g., 192.168.0.1 / 192.168.1.254), or conflicting with Router 3 on 192.168.1.1.',
        recommendation:
          'Try opening http://192.168.100.250/ first. If that is not Router 2, temporarily unplug Router 2 LAN 1 and LAN 3 (leaving only your PC on LAN 2), switch PC Ethernet to DHCP briefly, and run ipconfig—the Default Gateway shown is Router 2\'s exact IP. Then disable DHCP on Router 2 and set its static LAN IP to 192.168.100.250 (outside Router 1\'s DHCP pool so it never conflicts with TV Plus at 192.168.100.2).',
      });
    }

    // 3. Check duplicate IPs (ignore USB peripherals like NAS/printers hosted on their parent router's own IP)
    const nodesById = new Map(nodes.map((n) => [n.id, n]));
    const isUsbHostedOnParentIp = (node) => {
      const nodeIp = (node?.ip || '').trim();
      if (!nodeIp || !node?.parentRouterId) return false;
      const parent = nodesById.get(node.parentRouterId);
      if (!parent || (parent.ip || '').trim() !== nodeIp) return false;
      const parentPort = Array.isArray(parent.ports)
        ? parent.ports.find((p) => p.id === node.parentPortId)
        : null;
      return parentPort?.role === 'usb' || node.parentPortId === 'usb';
    };

    const ipOwners = new Map();
    for (const node of nodes) {
      const ip = (node.ip || '').trim();
      if (!ip || isUsbHostedOnParentIp(node)) continue;
      if (!ipOwners.has(ip)) ipOwners.set(ip, []);
      ipOwners.get(ip).push(node);
    }
    for (const [ip, owners] of ipOwners.entries()) {
      if (owners.length > 1) {
        findings.push({
          id: `dup-ip-${ip}`,
          severity: 'warning',
          nodeId: owners[0].id,
          title: `Duplicate IP Address Detected: ${ip}`,
          detail: `Multiple devices share the same configured IP (${owners.map((o) => o.shortName || o.name).join(', ')}).`,
          recommendation: 'Assign each device its real, unique IP address in the Device Inspector so monitoring results stay accurate.',
        });
      }
    }

    // 4. Unconfigured IPs info
    const unconfigured = nodes.filter((n) => !(n.ip || '').trim());
    if (unconfigured.length > 0) {
      findings.push({
        id: 'unconfigured-ips',
        severity: 'info',
        nodeId: unconfigured[0].id,
        title: `${unconfigured.length} Device(s) Without IP Configured`,
        detail: `${unconfigured.map((n) => n.shortName || n.name).join(', ')} currently have no IP set, so they are tracked physically in your wiring map without active ping checks.`,
        recommendation: 'Click any device on the topology or router backplate to enter its LAN IP from Router 1\'s DHCP client list.',
      });
    }

    return findings;
  }

  function classifyLatency(latencyMs, alive, hasIp, highLatencyMs = 80) {
    if (!hasIp) return 'unconfigured';
    if (alive === null || alive === undefined) return 'unknown';
    if (!alive) return 'offline';
    if (typeof latencyMs === 'number' && latencyMs >= highLatencyMs) return 'degraded';
    return 'online';
  }

  function calculateDeviceStats(history) {
    if (!Array.isArray(history) || history.length === 0) {
      return {
        samples: 0,
        onlineCount: 0,
        packetLossPct: 0,
        avgMs: null,
        minMs: null,
        maxMs: null,
        jitterMs: null,
      };
    }

    let onlineCount = 0;
    const latencies = [];
    for (const entry of history) {
      if (entry && entry.alive) {
        onlineCount++;
        if (typeof entry.latencyMs === 'number' && Number.isFinite(entry.latencyMs)) {
          latencies.push(entry.latencyMs);
        }
      }
    }

    const packetLossPct = Math.round(((history.length - onlineCount) / history.length) * 100);
    if (latencies.length === 0) {
      return {
        samples: history.length,
        onlineCount,
        packetLossPct,
        avgMs: null,
        minMs: null,
        maxMs: null,
        jitterMs: null,
      };
    }

    const sum = latencies.reduce((a, b) => a + b, 0);
    const avgMs = Math.round((sum / latencies.length) * 10) / 10;
    const minMs = Math.min(...latencies);
    const maxMs = Math.max(...latencies);

    let jitterMs = 0;
    if (latencies.length > 1) {
      let diffSum = 0;
      for (let i = 1; i < latencies.length; i++) {
        diffSum += Math.abs(latencies[i] - latencies[i - 1]);
      }
      jitterMs = Math.round((diffSum / (latencies.length - 1)) * 10) / 10;
    }

    return {
      samples: history.length,
      onlineCount,
      packetLossPct,
      avgMs,
      minMs,
      maxMs,
      jitterMs,
    };
  }

  function addDeviceToPort(topology, routerId, portId, deviceInput) {
    const next = clone(topology);
    const router = next.nodes.find((n) => n.id === routerId && n.type === 'router');
    if (!router || !Array.isArray(router.ports)) {
      throw new Error(`Router "${routerId}" not found.`);
    }
    const port = router.ports.find((p) => p.id === portId);
    if (!port) {
      throw new Error(`Port "${portId}" not found on ${routerId}.`);
    }
    if (port.connectedTo) {
      throw new Error(`Port ${port.label} on ${router.shortName || router.name} is already occupied.`);
    }

    const name = String(deviceInput?.name || '').trim();
    if (!name) {
      throw new Error('Device name is required.');
    }
    const ip = String(deviceInput?.ip || '').trim();
    if (ip && !isValidHost(ip)) {
      throw new Error(`Invalid IP or hostname: "${ip}"`);
    }

    const slug = name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 24) || 'device';
    let newId = `custom-${routerId}-${portId}-${slug}`;
    let counter = 1;
    while (next.nodes.some((n) => n.id === newId)) {
      newId = `custom-${routerId}-${portId}-${slug}-${counter++}`;
    }

    const allowedTypes = [
      'pc',
      'phone',
      'router',
      'switch',
      'tv-box',
      'tv-plus',
      'media',
      'laptop',
      'console',
      'camera',
      'printer',
      'storage',
      'ap',
      'device',
    ];
    const deviceType = allowedTypes.includes(deviceInput?.type) ? deviceInput.type : 'device';
    const resolvedIcon = isValidIconId(deviceInput?.icon)
      ? deviceInput.icon
      : resolveNodeIcon({ id: newId, name, type: deviceType });
    const isUsbPort = port.role === 'usb';

    const newNode = {
      id: newId,
      name,
      shortName: name.length > 16 ? name.slice(0, 15) + '…' : name,
      type: deviceType,
      icon: resolvedIcon,
      role: deviceInput?.role || getIconMeta(resolvedIcon).description || (isUsbPort ? 'USB Device' : 'Wired Device'),
      location: `${router.shortName || router.name} ${port.label}`,
      ip,
      ipPlaceholder: isUsbPort ? 'Optional IP (e.g. Router 2 192.168.100.250)' : 'Optional IP (e.g. 192.168.1.x)',
      notes: String(deviceInput?.notes || '').trim() || `Connected to ${router.name} ${port.label}.`,
      core: false,
      highLatencyMs: 60,
      parentRouterId: routerId,
      parentPortId: portId,
    };

    next.nodes.push(newNode);
    port.connectedTo = newId;
    port.connectedPort = isUsbPort ? 'usb0' : 'eth0';
    port.description = name;

    next.links.push({
      id: `link-${routerId}-${portId}-${newId}`,
      from: routerId,
      fromPort: port.label,
      to: newId,
      toPort: isUsbPort ? 'USB' : 'ETH',
      kind: 'device',
      label: `${port.label} -> ${name}`,
      custom: true,
    });

    return { topology: next, newNode };
  }

  function removeDeviceFromPort(topology, routerId, portId) {
    const next = clone(topology);
    const router = next.nodes.find((n) => n.id === routerId && n.type === 'router');
    if (!router || !Array.isArray(router.ports)) {
      throw new Error(`Router "${routerId}" not found.`);
    }
    const port = router.ports.find((p) => p.id === portId);
    if (!port) {
      throw new Error(`Port "${portId}" not found on ${routerId}.`);
    }
    if (port.core) {
      throw new Error(`Core wiring port ${port.label} cannot be unplugged. Use Reset to Default or edit device details.`);
    }
    if (!port.connectedTo) {
      return next;
    }

    const targetId = port.connectedTo;
    const targetNode = next.nodes.find((n) => n.id === targetId);
    if (targetNode && targetNode.core) {
      throw new Error(`Core device ${targetNode.name} cannot be deleted.`);
    }

    next.nodes = next.nodes.filter((n) => n.id !== targetId);
    next.links = next.links.filter((l) => l.from !== targetId && l.to !== targetId);
    port.connectedTo = null;
    port.connectedPort = null;
    port.description = 'Blank';

    return next;
  }

  /**
   * Adds a wireless client (e.g. a mobile Phone connected to Router 1 Wi-Fi) directly
   * onto a router node without consuming a physical RJ45 LAN port.
   */
  function addWirelessDeviceToRouter(topology, routerId, deviceInput = {}) {
    const next = clone(topology);
    const router = (next.nodes || []).find((n) => n.id === routerId && n.type === 'router');
    if (!router) {
      throw new Error(`Router "${routerId}" not found.`);
    }

    const name = String(deviceInput.name || '').trim();
    if (!name) {
      throw new Error('Device name is required.');
    }

    const cleanIp = String(deviceInput.ip || '').trim();
    if (cleanIp && !isValidHost(cleanIp)) {
      throw new Error(`Invalid IP or hostname: "${cleanIp}"`);
    }

    const rawMac = String(deviceInput.mac || '').trim().toLowerCase().replace(/-/g, ':');
    const cleanMac = /^[0-9a-f]{2}(:[0-9a-f]{2}){5}$/.test(rawMac) ? rawMac : '';

    if (cleanIp) {
      const conflictNode = (next.nodes || []).find(
        (n) => !n.syncedFromRouter1 && n.ip && n.ip.trim() === cleanIp
      );
      if (conflictNode) {
        throw new Error(`IP ${cleanIp} is already assigned to ${conflictNode.name}.`);
      }
    }

    const baseSlug = name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'phone';
    let nodeId = `wifi-${baseSlug}`;
    let counter = 1;
    while ((next.nodes || []).some((n) => n.id === nodeId)) {
      nodeId = `wifi-${baseSlug}-${counter++}`;
    }

    const shortName = name.length > 16 ? name.slice(0, 15) + '…' : name;
    const type = String(deviceInput.type || 'phone').trim() || 'phone';
    const portLabel = String(deviceInput.portLabel || 'Wi-Fi').trim() || 'Wi-Fi';
    const icon = isValidIconId(deviceInput.icon)
      ? deviceInput.icon
      : resolveNodeIcon({ name, type, mac: cleanMac, ip: cleanIp }, next.iconOverrides || null);

    const newNode = {
      id: nodeId,
      name,
      shortName,
      type,
      icon,
      role:
        type === 'phone'
          ? `Phone / Mobile (${router.shortName || router.name} Wi-Fi)`
          : `Wi-Fi Device (${router.shortName || router.name})`,
      location: `${router.name} · ${portLabel}`,
      ip: cleanIp,
      mac: cleanMac,
      ipPlaceholder: cleanIp || 'e.g. 192.168.100.x',
      notes: String(deviceInput.notes || '').trim() || `Wireless client connected to ${router.name} (${portLabel}).`,
      core: false,
      highLatencyMs: 80,
      parentRouterId: routerId,
      parentPortId: null,
      connectionMedium: 'wifi',
      manualWireless: true,
    };

    next.nodes.push(newNode);
    next.links.push({
      id: `link-wifi-${nodeId}`,
      from: routerId,
      fromPort: portLabel,
      to: nodeId,
      toPort: 'WLAN',
      kind: 'wifi',
      label: `${portLabel} -> ${shortName}`,
      custom: true,
    });

    return { topology: next, newNode };
  }

  /**
   * Removes a manually added wireless client (such as a Phone) and its topology link.
   */
  function removeWirelessDevice(topology, nodeId) {
    const next = clone(topology);
    const targetNode = (next.nodes || []).find((n) => n.id === nodeId);
    if (!targetNode) return next;
    if (targetNode.core) {
      throw new Error(`Core device ${targetNode.name} cannot be deleted.`);
    }
    next.nodes = next.nodes.filter((n) => n.id !== nodeId);
    next.links = next.links.filter((l) => l.from !== nodeId && l.to !== nodeId);
    return next;
  }

  const KNOWN_CORE_MACS = new Map([
    ['02:11:22:33:44:01', 'router-1'],
    ['02:11:22:33:44:02', 'tv-plus'],
    ['02:11:22:33:44:03', 'router-2'],
    ['02:11:22:33:44:04', 'pc'],
    ['02:11:22:33:44:05', 'pc'],
    ['02:11:22:33:44:06', 'router-3'],
    ['02:11:22:33:44:07', 'router-3'],
    ['02:11:22:33:44:08', 'router-3'],
  ]);

  function normalizeMac(mac) {
    return String(mac || '').trim().toLowerCase().replace(/-/g, ':');
  }

  /**
   * Matches a synced/discovered LAN client to an existing topology node,
   * prioritizing known core hardware MACs and explicit MACs/secondaryMacs before IP matches
   * so MAC-identified core devices (PC, TV Plus, Router 3) never mis-bind by stale IP.
   */
  function findMatchingTopologyNode(topology, device) {
    if (!topology || !Array.isArray(topology.nodes) || !device || typeof device !== 'object') {
      return null;
    }
    const cleanMac = normalizeMac(device.mac);
    const cleanIp = String(device.ip || '').trim();

    if (cleanMac && KNOWN_CORE_MACS.has(cleanMac)) {
      const coreId = KNOWN_CORE_MACS.get(cleanMac);
      const coreNode = topology.nodes.find((n) => n.id === coreId);
      if (coreNode) return coreNode;
    }

    if (cleanMac) {
      const macMatch = topology.nodes.find((n) => {
        if (n.mac && normalizeMac(n.mac) === cleanMac) return true;
        if (Array.isArray(n.secondaryMacs)) {
          return n.secondaryMacs.some((sec) => normalizeMac(sec) === cleanMac);
        }
        return false;
      });
      if (macMatch) return macMatch;
    }

    if (cleanIp) {
      const ipMatch = topology.nodes.find((n) => {
        if ((n.ip || '').trim() === cleanIp) return true;
        if (Array.isArray(n.secondaryIps)) {
          return n.secondaryIps.some((sec) => String(sec || '').trim() === cleanIp);
        }
        return false;
      });
      if (ipMatch) return ipMatch;
    }

    return null;
  }

  /**
   * Merges live Router 1 wired & wireless client devices into the topology without
   * duplicating existing core/manual devices, keeping synced nodes ephemeral.
   */
  function mergeRouter1SyncedDevices(topology, syncedDevices = [], options = {}) {
    const includeOffline = Boolean(options.includeOffline);
    const next = clone(topology);
    next.nodes = (next.nodes || []).filter((n) => !n.syncedFromRouter1);
    next.links = (next.links || []).filter((l) => !l.syncedFromRouter1);

    if (!Array.isArray(syncedDevices) || syncedDevices.length === 0) {
      return next;
    }

    const existingIps = new Set();
    const existingMacs = new Set();
    for (const node of next.nodes) {
      const ip = (node.ip || '').trim();
      if (ip) existingIps.add(ip);
      if (Array.isArray(node.secondaryIps)) {
        for (const sec of node.secondaryIps) {
          const clean = String(sec || '').trim();
          if (clean) existingIps.add(clean);
        }
      }
      if (node.mac) {
        existingMacs.add(String(node.mac).trim().toLowerCase().replace(/-/g, ':'));
      }
      if (Array.isArray(node.secondaryMacs)) {
        for (const secMac of node.secondaryMacs) {
          const cleanSec = normalizeMac(secMac);
          if (cleanSec) existingMacs.add(cleanSec);
        }
      }
    }

    const r2Node = next.nodes.find((n) => n.id === 'router-2');
    const r3Node = next.nodes.find((n) => n.id === 'router-3');
    const r3WiredApActive = Boolean(
      r3Node?.apMode && !r3Node?.wdsBridging?.enabled && r2Node?.wifiBroadcastOff
    );

    const seenNewIds = new Set();
    const clientNodes = new Map();
    const reportedParents = [];
    for (const dev of syncedDevices) {
      if (!dev || (!dev.ip && !dev.mac)) continue;
      if (dev.wiringId) {
        clientNodes.set(dev.id, dev.wiringId);
        continue;
      }
      if (!includeOffline && !dev.online) continue;

      const cleanIp = String(dev.ip || '').trim();
      const cleanMac = String(dev.mac || '').trim().toLowerCase().replace(/-/g, ':');
      if (existingIps.has(cleanIp) && !dev.path) continue;
      if (cleanMac && (existingMacs.has(cleanMac) || KNOWN_CORE_MACS.has(cleanMac))) continue;

      const rawKey = (cleanMac || cleanIp).replace(/[^a-z0-9]+/gi, '-').replace(/^-+|-+$/g, '');
      let nodeId = `r1-sync-${rawKey}`;
      let counter = 1;
      while (seenNewIds.has(nodeId) || next.nodes.some((n) => n.id === nodeId)) {
        nodeId = `r1-sync-${rawKey}-${counter++}`;
      }
      seenNewIds.add(nodeId);
      if (dev.id) clientNodes.set(dev.id, nodeId);
      if (dev.parent) reportedParents.push([nodeId, dev.parent]);

      const isWifi = String(dev.portType || '').toUpperCase() === 'WIFI';
      const fullName = String(dev.name || cleanIp || 'Unnamed device').trim() || 'Unnamed device';
      const shortName = fullName.length > 16 ? fullName.slice(0, 15) + '…' : fullName;
      const portLabel = String(dev.port || (isWifi ? 'Wi-Fi' : 'LAN')).trim();
      const wifiMode = String(dev.wifiMode || '').trim();
      const iconOverrides = options.iconOverrides || next.iconOverrides || null;
      const candidateNode = {
        id: nodeId,
        name: fullName,
        type: isWifi ? 'wifi-client' : 'device',
        mac: cleanMac,
        ip: cleanIp,
        syncedFromRouter1: true,
      };
      const resolvedIcon = resolveNodeIcon(candidateNode, iconOverrides);

      const isLan1Port = !isWifi && portLabel.toUpperCase() === 'LAN1';
      const isMobileClient =
        resolvedIcon === 'phone' ||
        /android|iphone|ipad|ios|galaxy|pixel|oppo|vivo|xiaomi|redmi|poco|realme|huawei|samsung|mobile|phone/i.test(
          `${dev.devType || ''} ${fullName} ${dev.hostName || ''}`
        );
      const roamedToRouter3 = Boolean(!dev.path && r3WiredApActive && isLan1Port && isMobileClient);

      const rssiVal = typeof dev.rssi === 'number' && Number.isFinite(dev.rssi) ? dev.rssi : null;
      const rxRateVal = typeof dev.rxRate === 'number' && Number.isFinite(dev.rxRate) ? dev.rxRate : null;
      const txRateVal = typeof dev.txRate === 'number' && Number.isFinite(dev.txRate) ? dev.txRate : null;
      const snrVal = typeof dev.snr === 'number' && Number.isFinite(dev.snr) ? dev.snr : null;

      const signalNote =
        rssiVal !== null
          ? `, Signal ${rssiVal} dBm${rssiVal <= -75 ? ' (weak — eligible to roam to Router 3)' : ''}`
          : '';

      if (roamedToRouter3) {
        next.nodes.push({
          id: nodeId,
          name: fullName,
          shortName,
          type: 'wifi-client',
          icon: resolvedIcon,
          role: 'Wi-Fi Client (Router 3 AP)',
          location: 'Router 3 · Wi-Fi (Roamed)',
          ip: cleanIp,
          mac: cleanMac,
          ipPlaceholder: cleanIp,
          notes: `Auto-detected on Router 1 LAN 1 (roamed via Router 3 Wired AP, MAC ${cleanMac || 'n/a'}).`,
          core: false,
          highLatencyMs: 80,
          parentRouterId: 'router-3',
          syncedFromRouter1: true,
          roamedToRouter3: true,
          connectionMedium: 'wifi',
          syncedPort: portLabel,
          wifiMode: '',
          rssi: rssiVal,
          rxRate: rxRateVal,
          txRate: txRateVal,
          snr: snrVal,
          routerReportedOnline: Boolean(dev.online),
          connectionDuration: dev.duration || '',
        });

        next.links.push({
          id: `link-r3-sync-${nodeId}`,
          from: 'router-3',
          fromPort: 'Wi-Fi',
          to: nodeId,
          toPort: 'WLAN',
          kind: 'wifi',
          label: 'R3 Wi-Fi · Roamed',
          syncedFromRouter1: true,
        });
      } else {
        next.nodes.push({
          id: nodeId,
          name: fullName,
          shortName,
          type: isWifi ? 'wifi-client' : 'device',
          icon: resolvedIcon,
          role: isWifi ? 'Wi-Fi Client (Router 1)' : 'Wired Client (Router 1)',
          location: `Router 1 · ${portLabel}${wifiMode ? ` (${wifiMode})` : ''}`,
          ip: cleanIp,
          mac: cleanMac,
          ipPlaceholder: cleanIp,
          notes: (dev.path === 'Connection path unknown' ? dev.path + '. ' : '') + `Auto-synced from Router 1 (${isWifi ? 'Wireless' : 'Wired'} ${portLabel}${
            wifiMode ? `, ${wifiMode}` : ''
          }${signalNote}, MAC ${cleanMac || 'n/a'}).`,
          core: false,
          highLatencyMs: isWifi ? 80 : 40,
          parentRouterId: 'router-1',
          syncedFromRouter1: true,
          roamedToRouter3: false,
          connectionMedium: isWifi ? 'wifi' : 'wired',
          syncedPort: portLabel,
          wifiMode,
          rssi: rssiVal,
          rxRate: rxRateVal,
          txRate: txRateVal,
          snr: snrVal,
          routerReportedOnline: Boolean(dev.online),
          connectionDuration: dev.duration || '',
        });

        next.links.push({
          id: `link-r1-sync-${nodeId}`,
          from: 'router-1',
          fromPort: portLabel,
          to: nodeId,
          toPort: isWifi ? wifiMode || 'WLAN' : 'ETH',
          kind: isWifi ? 'wifi' : 'device',
          label: isWifi ? `${portLabel}${wifiMode ? ` · ${wifiMode}` : ''}` : `${portLabel} -> ${shortName}`,
          syncedFromRouter1: true,
        });
      }
    }

    // The current inventory supplies verified upstream IDs. Resolve them after both
    // endpoints exist, including when a child precedes its switch in the report.
    for (const [id, parent] of reportedParents) {
      const host = clientNodes.get(parent);
      if (!host || host === id) continue;
      next.nodes.find(n => n.id === id).parentRouterId = host;
      next.links.find(l => l.to === id).from = host;
    }
    return next;
  }

  /**
   * Computes non-overlapping SVG coordinates for the 3-router topology plus any
   * custom devices wired into blank ports and auto-synced Router 1 clients.
   */
  function computeTopologyLayout(topology) {
    const nodes = topology.nodes || [];
    const coreIds = new Set(['internet', 'router-1', 'tv-plus', 'router-2', 'pc', 'router-3']);
    const customNodes = nodes.filter((n) => !coreIds.has(n.id));
    const r1LeftWing = customNodes.filter(
      (n) => n.parentRouterId === 'router-1' && (n.syncedFromRouter1 || n.connectionMedium === 'wifi')
    );
    const r1Custom = customNodes.filter(
      (n) => n.parentRouterId === 'router-1' && !n.syncedFromRouter1 && n.connectionMedium !== 'wifi'
    );
    const r2Custom = customNodes.filter((n) => n.parentRouterId === 'router-2');
    const r3Custom = customNodes.filter((n) => n.parentRouterId === 'router-3');
    const otherCustom = customNodes.filter(
      (n) => n.parentRouterId !== 'router-1' && n.parentRouterId !== 'router-2' && n.parentRouterId !== 'router-3'
    );

    const positions = {};
    const useCompact =
      r1Custom.length <= 1 && r2Custom.length === 0 && r3Custom.length <= 1 && otherCustom.length === 0;

    if (useCompact) {
      const cardW = 224;
      const cardH = 90;
      const syncedCols = r1LeftWing.length > 0 ? Math.ceil(r1LeftWing.length / 6) : 0;
      const shiftX = syncedCols === 0 ? 0 : syncedCols === 1 ? 260 : 260 + (syncedCols - 1) * 244;
      const width = 940 + shiftX;

      r1LeftWing.forEach((n, idx) => {
        const col = Math.floor(idx / 6);
        const row = idx % 6;
        positions[n.id] = { x: 126 + col * 244, y: 70 + row * 108 };
      });

      positions['internet'] = { x: 430 + shiftX, y: 60 };
      positions['router-1'] = { x: 430 + shiftX, y: 240 };

      if (r1Custom.length === 1) {
        positions['tv-plus'] = { x: 135 + shiftX, y: 430 };
        positions[r1Custom[0].id] = { x: 385 + shiftX, y: 430 };
        positions['router-2'] = { x: 650 + shiftX, y: 430 };
      } else {
        positions['tv-plus'] = { x: 165 + shiftX, y: 430 };
        positions['router-2'] = { x: 560 + shiftX, y: 430 };
      }

      positions['pc'] = { x: 240 + shiftX, y: 620 };
      positions['router-3'] = { x: 610 + shiftX, y: 620 };

      if (r3Custom.length === 1) {
        positions[r3Custom[0].id] = { x: 610 + shiftX, y: 790 };
      }

      const syncedHeight = r1LeftWing.length > 0 ? 70 + Math.min(r1LeftWing.length, 6) * 108 + 20 : 0;
      const baseHeight = r3Custom.length > 0 ? 865 : 700;
      const height = Math.max(baseHeight, syncedHeight);
      return { positions, width, height, cardW, cardH };
    }

    const cardW = 220;
    const cardH = 86;
    const syncedCols = r1LeftWing.length > 0 ? Math.ceil(r1LeftWing.length / 6) : 0;
    const shiftX = syncedCols === 0 ? 0 : syncedCols === 1 ? 250 : 250 + (syncedCols - 1) * 240;
    const width = 1120 + shiftX;

    r1LeftWing.forEach((n, idx) => {
      const col = Math.floor(idx / 6);
      const row = idx % 6;
      positions[n.id] = { x: 126 + col * 240, y: 70 + row * 106 };
    });

    positions['internet'] = { x: 560 + shiftX, y: 58 };
    positions['router-1'] = { x: 560 + shiftX, y: 192 };

    // Tier 2 (y = 356): TV Plus, Router 1 custom ports, Router 2
    if (r1Custom.length >= 2) {
      positions['tv-plus'] = { x: 120 + shiftX, y: 356 };
      positions[r1Custom[0].id] = { x: 360 + shiftX, y: 356 };
      positions[r1Custom[1].id] = { x: 600 + shiftX, y: 356 };
      positions['router-2'] = { x: 850 + shiftX, y: 356 };
      r1Custom.slice(2).forEach((n, idx) => {
        positions[n.id] = { x: 130 + shiftX + idx * 240, y: 682 };
      });
    } else if (r1Custom.length === 1) {
      positions['tv-plus'] = { x: 160 + shiftX, y: 356 };
      positions[r1Custom[0].id] = { x: 420 + shiftX, y: 356 };
      positions['router-2'] = { x: 740 + shiftX, y: 356 };
    } else {
      positions['tv-plus'] = { x: 220 + shiftX, y: 356 };
      positions['router-2'] = { x: 700 + shiftX, y: 356 };
    }

    // Tier 3 (y = 524): PC, Router 2 custom port (LAN 4), Router 3
    if (r2Custom.length >= 1) {
      positions['pc'] = { x: 360 + shiftX, y: 524 };
      positions[r2Custom[0].id] = { x: 610 + shiftX, y: 524 };
      positions['router-3'] = { x: 865 + shiftX, y: 524 };
      r2Custom.slice(1).forEach((n, idx) => {
        positions[n.id] = { x: 130 + shiftX + idx * 240, y: 682 };
      });
    } else {
      positions['pc'] = { x: 480 + shiftX, y: 524 };
      positions['router-3'] = { x: 860 + shiftX, y: 524 };
    }

    // Tier 4 (y = 682): Router 3 custom devices (LAN 2, LAN 3, LAN 4)
    if (r3Custom.length === 1) {
      positions[r3Custom[0].id] = { x: 860 + shiftX, y: 682 };
    } else if (r3Custom.length === 2) {
      positions[r3Custom[0].id] = { x: 720 + shiftX, y: 682 };
      positions[r3Custom[1].id] = { x: 970 + shiftX, y: 682 };
    } else if (r3Custom.length >= 3) {
      r3Custom.forEach((n, idx) => {
        positions[n.id] = { x: 500 + shiftX + idx * 245, y: 682 };
      });
    }

    // Fallback row for any extra imported nodes without known parentRouterId
    let extraRowUsed = false;
    otherCustom.forEach((n, idx) => {
      extraRowUsed = true;
      positions[n.id] = { x: 130 + shiftX + (idx % 4) * 245, y: 682 + Math.floor(idx / 4) * 110 };
    });

    const hasTier4 = r3Custom.length > 0 || r1Custom.length > 2 || r2Custom.length > 1 || extraRowUsed;
    const syncedHeight = r1LeftWing.length > 0 ? 70 + Math.min(r1LeftWing.length, 6) * 106 + 20 : 0;
    const height = Math.max(hasTier4 ? 752 : 596, syncedHeight);

    return { positions, width, height, cardW, cardH };
  }

  function isValidIpv4(host) {
    if (typeof host !== 'string') return false;
    const trimmed = host.trim();
    const ipv4Match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(trimmed);
    if (!ipv4Match) return false;
    for (let i = 1; i <= 4; i++) {
      const part = ipv4Match[i];
      if (part.length > 1 && part.startsWith('0')) return false;
      const num = Number(part);
      if (!Number.isInteger(num) || num < 0 || num > 255) return false;
    }
    return true;
  }

  /**
   * Matches live ARP neighbor entries against configured nodes (including secondary IPs)
   * so unmapped hosts (e.g., 192.168.100.100) stand out as candidates for Router 3 or TV Plus.
   */
  function classifyArpNeighbors(topology, arpNeighbors = []) {
    if (!Array.isArray(arpNeighbors)) return [];
    const nodes = topology?.nodes || [];
    const ipToNode = new Map();
    const macToNode = new Map();

    for (const node of nodes) {
      const primary = (node.ip || '').trim();
      if (primary) ipToNode.set(primary, node);
      if (Array.isArray(node.secondaryIps)) {
        for (const sec of node.secondaryIps) {
          const clean = String(sec || '').trim();
          if (clean && !ipToNode.has(clean)) ipToNode.set(clean, node);
        }
      }
      if (node.mac) {
        const cleanMac = String(node.mac).trim().toLowerCase().replace(/-/g, ':');
        if (cleanMac && !macToNode.has(cleanMac)) macToNode.set(cleanMac, node);
      }
    }

    return arpNeighbors
      .filter((entry) => entry && typeof entry.ip === 'string' && isValidIpv4(entry.ip))
      .map((entry) => {
        const cleanIp = entry.ip.trim();
        const rawMac = String(entry.mac || '').trim().toLowerCase().replace(/-/g, ':');
        const matched = ipToNode.get(cleanIp) || (rawMac ? macToNode.get(rawMac) : null) || null;
        return {
          ip: cleanIp,
          mac: entry.mac || 'unknown',
          type: entry.type || 'dynamic',
          interfaceIp: entry.interfaceIp || null,
          matchedNodeId: matched ? matched.id : null,
          matchedNodeName: matched ? matched.name : null,
          status: matched ? 'mapped' : 'unmapped',
        };
      });
  }

  /**
   * Returns a deduplicated list of candidate IPs to probe when locating a hidden Router 3
   * (unmapped ARP neighbors first, then common router/AP management IPs on Router 1 / Router 2 / default subnets).
   */
  function getRouter3ProbeCandidates(topology, arpNeighbors = []) {
    const nodes = topology?.nodes || [];
    const assigned = new Set();
    for (const n of nodes) {
      const ip = (n.ip || '').trim();
      if (ip) assigned.add(ip);
      if (Array.isArray(n.secondaryIps)) {
        for (const sec of n.secondaryIps) {
          const clean = String(sec || '').trim();
          if (clean) assigned.add(clean);
        }
      }
    }

    const candidates = [];
    const seen = new Set();
    const pushCandidate = (ip, source) => {
      if (!ip || !isValidIpv4(ip) || seen.has(ip) || assigned.has(ip)) return;
      seen.add(ip);
      candidates.push({ ip, source });
    };

    // 1. Unmapped ARP neighbors first (highest likelihood of being alive on the LAN)
    for (const entry of arpNeighbors || []) {
      if (entry?.ip) pushCandidate(entry.ip.trim(), 'ARP Neighbor');
    }

    // 2. Router 1 subnet common AP/router IPs (including .250/.251 static AP reservations)
    const r1Ip = (nodes.find((n) => n.id === 'router-1')?.ip || '').trim();
    const r1Match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(r1Ip);
    const r1Prefix = r1Match ? `${r1Match[1]}.${r1Match[2]}.${r1Match[3]}` : '192.168.100';
    for (const lastOctet of [250, 251, 254, 2, 3, 100]) {
      pushCandidate(`${r1Prefix}.${lastOctet}`, 'Router 1 Subnet');
    }

    // 3. Secondary router subnet (if different) & legacy 192.168.1.x subnet common IPs
    const r2Ip = (nodes.find((n) => n.id === 'router-2')?.ip || '').trim();
    const r2Match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(r2Ip);
    const r2Prefix = r2Match ? `${r2Match[1]}.${r2Match[2]}.${r2Match[3]}` : null;
    if (r2Prefix && r2Prefix !== r1Prefix) {
      for (const lastOctet of [1, 2, 254]) {
        pushCandidate(`${r2Prefix}.${lastOctet}`, `${r2Prefix}.x Subnet`);
      }
    }
    if (r1Prefix !== '192.168.1' && r2Prefix !== '192.168.1') {
      for (const lastOctet of [1, 2, 254]) {
        pushCandidate(`192.168.1.${lastOctet}`, '192.168.1.x Subnet');
      }
    }

    // 4. Common consumer router factory defaults (TP-Link / Tenda / D-Link / Huawei)
    pushCandidate('192.168.0.1', 'Common Default');
    pushCandidate('192.168.0.254', 'Common Default');
    pushCandidate('192.168.2.1', 'Common Default');
    pushCandidate('192.168.8.1', 'Common Default');

    return candidates.slice(0, 12);
  }

  /* ==========================================================================
     3D & Animated Device Icon System
     ========================================================================== */
  const DEVICE_ICON_CATALOG = [
    { id: 'router', label: 'Router', shortLabel: 'Router', badge: 'RTR', description: '3D Wi-Fi Router' },
    { id: 'pc', label: 'PC', shortLabel: 'PC', badge: 'PC', description: 'Desktop Workstation' },
    { id: 'tv-plus', label: 'ABS-CBN TVplus', shortLabel: 'TVplus', badge: 'TV+', description: 'ABS-CBN TVplus Receiver' },
    { id: 'phone', label: 'Phone', shortLabel: 'Phone', badge: 'PHN', description: 'Smartphone / Mobile' },
    { id: 'switch', label: 'Switch', shortLabel: 'Switch', badge: 'SW', description: 'Ethernet Network Switch' },
    { id: 'tv-box', label: 'TV Box', shortLabel: 'TV Box', badge: 'BOX', description: 'Smart TV / Media Box' },
    { id: 'laptop', label: 'Laptop', shortLabel: 'Laptop', badge: 'LAP', description: 'Laptop / Notebook' },
    { id: 'internet', label: 'Internet', shortLabel: 'WAN', badge: 'ISP', description: 'Internet / ISP Uplink' },
    { id: 'camera', label: 'Camera', shortLabel: 'CCTV', badge: 'CAM', description: 'IP Camera / NVR' },
    { id: 'console', label: 'Console', shortLabel: 'Game', badge: 'CON', description: 'Game Console' },
    { id: 'printer', label: 'Printer', shortLabel: 'Printer', badge: 'PRT', description: 'USB / Network Printer' },
    { id: 'storage', label: 'Storage', shortLabel: 'Storage', badge: 'NAS', description: 'USB Drive / NAS Storage' },
    { id: 'device', label: 'Device', shortLabel: 'Device', badge: 'DEV', description: 'Network Device' },
  ];

  const DEVICE_ICON_MAP = new Map(DEVICE_ICON_CATALOG.map((item) => [item.id, item]));

  function isValidIconId(iconId) {
    return typeof iconId === 'string' && DEVICE_ICON_MAP.has(iconId);
  }

  function getIconMeta(iconId) {
    return DEVICE_ICON_MAP.get(iconId) || DEVICE_ICON_MAP.get('device');
  }

  function getSyncedIconOverrideKey(nodeOrDevice) {
    if (!nodeOrDevice || typeof nodeOrDevice !== 'object') return null;
    const rawMac = String(nodeOrDevice.mac || '').trim().toLowerCase().replace(/-/g, ':');
    if (rawMac && /^[0-9a-f]{2}(?::[0-9a-f]{2}){5}$/.test(rawMac)) {
      return `mac:${rawMac}`;
    }
    const rawId = String(nodeOrDevice.id || '').trim();
    if (rawId) return `id:${rawId}`;
    const rawIp = String(nodeOrDevice.ip || '').trim();
    if (rawIp) return `ip:${rawIp}`;
    return null;
  }

  function resolveNodeIcon(node, iconOverrides = null) {
    if (!node || typeof node !== 'object') return 'device';

    if (isValidIconId(node.icon)) {
      return node.icon;
    }

    if (iconOverrides && typeof iconOverrides === 'object') {
      const macKey = getSyncedIconOverrideKey({ mac: node.mac });
      if (macKey && isValidIconId(iconOverrides[macKey])) return iconOverrides[macKey];
      const idKey = node.id ? `id:${node.id}` : null;
      if (idKey && isValidIconId(iconOverrides[idKey])) return iconOverrides[idKey];
      if (node.id && isValidIconId(iconOverrides[node.id])) return iconOverrides[node.id];
      const ipKey = node.ip ? `ip:${String(node.ip).trim()}` : null;
      if (ipKey && isValidIconId(iconOverrides[ipKey])) return iconOverrides[ipKey];
    }

    const id = String(node.id || '').toLowerCase();
    const name = String(node.name || '').toLowerCase();
    const type = String(node.type || '').toLowerCase();

    if (id === 'tv-plus') return 'tv-plus';
    if (id === 'internet' || type === 'internet') return 'internet';
    if (type === 'router') return 'router';
    if (type === 'switch') return 'switch';
    if (type === 'pc') return 'pc';
    if (type === 'phone') return 'phone';
    if (type === 'tv-box') return 'tv-box';
    if (type === 'tv-plus') return 'tv-plus';
    if (type === 'laptop') return 'laptop';
    if (type === 'camera') return 'camera';
    if (type === 'console') return 'console';
    if (type === 'printer') return 'printer';
    if (type === 'storage') return 'storage';
    if (type === 'ap') return 'switch';

    if (/tv\s*plus|tvplus|abs-?cbn/.test(name)) return 'tv-plus';
    if (/android\s*tv|smart\s*tv|mi\s*box|tv\s*box|chromecast|roku|firestick|\btv\b|set-?top|media\s*box/.test(name)) {
      return 'tv-box';
    }
    if (/ps4|ps5|playstation|xbox|nintendo/.test(name)) return 'console';
    if (/printer|epson|canon|brother|hp\s*laser|hp\s*deskjet|hp\s*ink|pixma|deskjet|laserjet/.test(name)) return 'printer';
    if (/storage|\bnas\b|synology|qnap|usb\s*drive|flash\s*drive|hard\s*drive|\bhdd\b|\bssd\b|samba|smb/.test(name)) return 'storage';
    if (/\bswitch\b|ethernet\s*hub/.test(name)) return 'switch';
    if (/router|gateway|modem|huawei|tp-link|tenda|mercusys|mw\d{3}|mikrotik|asus\s*rt|d-link|netgear|linksys|totolink|ubiquiti|unifi|ruijie/.test(name)) {
      return 'router';
    }
    if (/cctv|\bcam\b|camera|nvr|dvr|hikvision|dahua|tapo/.test(name)) return 'camera';
    if (/macbook|laptop|notebook|thinkpad/.test(name)) return 'laptop';
    if (/desktop|workstation|\bpc\b|windows|^win-[a-z0-9]/.test(name)) return 'pc';
    if (/iphone|android|galaxy|redmi|poco|vivo|oppo|realme|xiaomi|pixel|phone|samsung|tecno|infinix|oneplus|honor|ipad|tablet/.test(name)) {
      return 'phone';
    }

    if (type === 'media') return 'tv-box';
    if (type === 'wifi-client') return 'phone';
    return 'device';
  }

  function setNodeIconInTopology(topology, nodeId, iconId) {
    if (!isValidIconId(iconId)) {
      throw new Error(`Invalid device icon: "${iconId}"`);
    }
    const next = clone(topology);
    const node = (next.nodes || []).find((n) => n.id === nodeId);
    if (!node) {
      throw new Error(`Device "${nodeId}" not found.`);
    }
    node.icon = iconId;
    if (!next.iconOverrides || typeof next.iconOverrides !== 'object') {
      next.iconOverrides = {};
    }
    if (node.syncedFromRouter1) {
      const key = getSyncedIconOverrideKey(node);
      if (key) {
        next.iconOverrides[key] = iconId;
      }
      if (!node.mac && node.ip) {
        next.iconOverrides[`ip:${String(node.ip).trim()}`] = iconId;
      }
    }
    return { topology: next, node, iconId };
  }

  let _iconUidSeq = 0;

  function sanitizeUid(uid) {
    const clean = String(uid || `di-${++_iconUidSeq}`).replace(/[^a-zA-Z0-9_-]/g, '');
    return clean || `di-${++_iconUidSeq}`;
  }

  /**
   * Returns inner SVG markup (designed for a 64x64 coordinate space) for rich 3D & animated device icons.
   * Safe for embedding inside both #topologySvg (<g>) and standalone <svg> elements.
   */
  function renderDeviceIconArtwork(iconId, options = {}) {
    const validId = isValidIconId(iconId) ? iconId : 'device';
    const uid = sanitizeUid(options.uid);
    const status = options.status || 'online';
    const isOffline = status === 'offline';
    const isDegraded = status === 'degraded';
    const wifiOff = validId === 'router' && Boolean(options.wifiOff);
    const powerLedColor = isOffline ? '#ef4444' : isDegraded ? '#f59e0b' : '#22c55e';
    const accentLedColor = isOffline ? '#991b1b' : '#38bdf8';
    const stateClasses = [
      'di-icon',
      `di-kind-${validId}`,
      isOffline ? 'di-offline' : 'di-active',
      wifiOff ? 'di-wifi-off' : '',
    ]
      .filter(Boolean)
      .join(' ');

    if (validId === 'router') {
      return `
        <g class="${stateClasses}">
          <defs>
            <linearGradient id="${uid}-top" x1="0" y1="0" x2="1" y2="1">
              <stop offset="0%" stop-color="#94a3b8" />
              <stop offset="55%" stop-color="#475569" />
              <stop offset="100%" stop-color="#334155" />
            </linearGradient>
            <linearGradient id="${uid}-front" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stop-color="#1e293b" />
              <stop offset="100%" stop-color="#0f172a" />
            </linearGradient>
            <linearGradient id="${uid}-ant" x1="0" y1="0" x2="1" y2="0">
              <stop offset="0%" stop-color="#64748b" />
              <stop offset="50%" stop-color="#e2e8f0" />
              <stop offset="100%" stop-color="#334155" />
            </linearGradient>
          </defs>
          <ellipse cx="32" cy="56.5" rx="23" ry="4.2" fill="#0f172a" opacity="0.22" />
          <g class="di-wifi-group">
            <path class="di-wifi-wave di-wave-1" d="M 24.5 22.5 A 10.5 10.5 0 0 1 39.5 22.5" fill="none" stroke="${isOffline ? '#64748b' : '#0ea5e9'}" stroke-width="2.5" stroke-linecap="round" />
            <path class="di-wifi-wave di-wave-2" d="M 19.5 17 A 17 17 0 0 1 44.5 17" fill="none" stroke="${isOffline ? '#64748b' : '#38bdf8'}" stroke-width="2.3" stroke-linecap="round" />
            <path class="di-wifi-wave di-wave-3" d="M 14.8 11.6 A 23.5 23.5 0 0 1 49.2 11.6" fill="none" stroke="${isOffline ? '#64748b' : '#7dd3fc'}" stroke-width="2" stroke-linecap="round" />
          </g>
          <g class="di-float-body">
            <!-- 3D Dual Tapered Antennas + Center Fin -->
            <path d="M 15.5 34.5 L 11.2 13.5 C 11 12.2 12.8 11.8 13.4 13 L 18.8 34.5 Z" fill="url(#${uid}-ant)" />
            <ellipse cx="17.1" cy="34.5" rx="3" ry="1.4" fill="#1e293b" />
            <path d="M 48.5 34.5 L 52.8 13.5 C 53 12.2 51.2 11.8 50.6 13 L 45.2 34.5 Z" fill="url(#${uid}-ant)" />
            <ellipse cx="46.9" cy="34.5" rx="3" ry="1.4" fill="#1e293b" />
            <path d="M 30.8 33.2 L 31.3 24.2 C 31.4 23.3 32.6 23.3 32.7 24.2 L 33.2 33.2 Z" fill="url(#${uid}-ant)" />
            <!-- 3D Perspective Top Deck -->
            <path d="M 12 33 L 52 33 L 58.5 42.5 L 5.5 42.5 Z" fill="url(#${uid}-top)" stroke="#64748b" stroke-width="0.9" stroke-linejoin="round" />
            <path d="M 13.5 34.2 L 50.5 34.2" stroke="#f1f5f9" stroke-width="1.2" stroke-opacity="0.72" stroke-linecap="round" />
            <!-- Cooling Vents -->
            <path d="M 22 36.8 L 42 36.8 M 20 39.2 L 44 39.2" stroke="#0f172a" stroke-width="1.15" stroke-opacity="0.45" stroke-linecap="round" />
            <!-- 3D Front Bezel Face -->
            <rect x="5.5" y="42.2" width="53" height="11.5" rx="2.5" fill="url(#${uid}-front)" stroke="#475569" stroke-width="0.9" />
            <line x1="7" y1="43" x2="57" y2="43" stroke="#94a3b8" stroke-opacity="0.5" stroke-width="0.85" />
            <rect x="10" y="45" width="44" height="5.8" rx="2.4" fill="#020617" opacity="0.82" />
            <!-- Animated Front LEDs -->
            <circle cx="15" cy="47.9" r="1.9" fill="${powerLedColor}" />
            <circle class="di-led di-led-1" cx="22.5" cy="47.9" r="1.65" fill="${accentLedColor}" />
            <circle class="di-led di-led-2" cx="29.5" cy="47.9" r="1.55" fill="#4ade80" />
            <circle class="di-led di-led-3" cx="36" cy="47.9" r="1.55" fill="#4ade80" />
            <circle class="di-led di-led-4" cx="42.5" cy="47.9" r="1.55" fill="#f59e0b" />
            <circle class="di-led di-led-2" cx="49" cy="47.9" r="1.55" fill="${wifiOff ? '#475569' : '#a78bfa'}" />
            <!-- Rubber Feet -->
            <rect x="10" y="53.5" width="6" height="1.8" rx="0.9" fill="#0f172a" />
            <rect x="48" y="53.5" width="6" height="1.8" rx="0.9" fill="#0f172a" />
          </g>
        </g>
      `;
    }

    if (validId === 'tv-plus') {
      return `
        <g class="${stateClasses}">
          <defs>
            <linearGradient id="${uid}-top" x1="0" y1="0" x2="1" y2="1">
              <stop offset="0%" stop-color="#3f3f46" />
              <stop offset="48%" stop-color="#18181b" />
              <stop offset="100%" stop-color="#09090b" />
            </linearGradient>
            <linearGradient id="${uid}-front" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stop-color="#27272a" />
              <stop offset="100%" stop-color="#09090b" />
            </linearGradient>
            <linearGradient id="${uid}-sheen" x1="0" y1="0" x2="1" y2="0">
              <stop offset="0%" stop-color="#ffffff" stop-opacity="0" />
              <stop offset="50%" stop-color="#ffffff" stop-opacity="0.28" />
              <stop offset="100%" stop-color="#ffffff" stop-opacity="0" />
            </linearGradient>
            <clipPath id="${uid}-topclip">
              <path d="M 11.5 29 L 52.5 29 L 58.5 40.5 L 5.5 40.5 Z" />
            </clipPath>
          </defs>
          <ellipse cx="32" cy="56.5" rx="23.5" ry="4.2" fill="#09090b" opacity="0.28" />
          <!-- Animated Digital Broadcast Signal Waves (ABS-CBN RGB Tricolor) -->
          <g class="di-wifi-group">
            <path class="di-wifi-wave di-wave-1" d="M 41.5 18 A 7.5 7.5 0 0 1 54.5 18" fill="none" stroke="${isOffline ? '#64748b' : '#3b82f6'}" stroke-width="2.2" stroke-linecap="round" />
            <path class="di-wifi-wave di-wave-2" d="M 37.5 13.5 A 13 13 0 0 1 58 13.5" fill="none" stroke="${isOffline ? '#64748b' : '#22c55e'}" stroke-width="2.1" stroke-linecap="round" />
            <path class="di-wifi-wave di-wave-3" d="M 33.5 9.2 A 18.5 18.5 0 0 1 60.5 9.2" fill="none" stroke="${isOffline ? '#64748b' : '#ef4444'}" stroke-width="1.9" stroke-linecap="round" />
          </g>
          <g class="di-float-body">
            <!-- DTT Coaxial Antenna Mast -->
            <rect x="47" y="18.5" width="2.4" height="14" rx="1.2" fill="#94a3b8" />
            <circle cx="48.2" cy="18" r="2.3" fill="${isOffline ? '#94a3b8' : '#38bdf8'}" stroke="#e2e8f0" stroke-width="0.5" />
            <!-- 3D Glossy Black Box Top Deck -->
            <path d="M 11.5 29 L 52.5 29 L 58.5 40.5 L 5.5 40.5 Z" fill="url(#${uid}-top)" stroke="#52525b" stroke-width="0.95" stroke-linejoin="round" />
            <line x1="12.5" y1="29.9" x2="51.5" y2="29.9" stroke="#e4e4e7" stroke-opacity="0.45" stroke-width="0.9" />
            <!-- Glossy Animated Sheen Across Top -->
            <g clip-path="url(#${uid}-topclip)">
              <rect class="di-sheen" x="2" y="27" width="16" height="18" fill="url(#${uid}-sheen)" />
            </g>
            <!-- Iconic ABS-CBN RGB Concentric Rings Emblem on Top -->
            <g class="di-tvplus-emblem" transform="translate(32, 34.8) scale(1, 0.56)">
              <circle cx="0" cy="0" r="9.2" fill="none" stroke="#ef4444" stroke-width="2.4" />
              <circle cx="0" cy="0" r="5.8" fill="none" stroke="#22c55e" stroke-width="2.4" />
              <circle cx="0" cy="0" r="2.8" fill="#3b82f6" />
              <line x1="0" y1="-10.8" x2="0" y2="10.8" stroke="#fafafa" stroke-width="1.8" stroke-linecap="round" opacity="0.95" />
            </g>
            <!-- Front Glossy Bezel Face -->
            <rect x="5.5" y="40.3" width="53" height="13.5" rx="2.5" fill="url(#${uid}-front)" stroke="#52525b" stroke-width="0.95" />
            <line x1="7.5" y1="41.1" x2="56.5" y2="41.1" stroke="#e4e4e7" stroke-opacity="0.38" stroke-width="0.95" />
            <!-- ABS-CBN Tricolor Accent Bar -->
            <rect x="9.5" y="43.3" width="4.6" height="2.1" rx="1" fill="#ef4444" />
            <rect x="14.6" y="43.3" width="4.6" height="2.1" rx="1" fill="#22c55e" />
            <rect x="19.7" y="43.3" width="4.6" height="2.1" rx="1" fill="#3b82f6" />
            <!-- Crisp TV+ Front Logo -->
            <text x="9.5" y="51.8" fill="#fafafa" font-size="7.8" font-weight="800" font-family="Segoe UI, system-ui, sans-serif" letter-spacing="-0.2">TV<tspan fill="#ef4444">+</tspan></text>
            <!-- Front Digital Display Pill + Animated Signal LEDs -->
            <rect x="33.5" y="43.8" width="20.5" height="6.8" rx="2" fill="#020617" stroke="#52525b" stroke-width="0.75" />
            <circle cx="38" cy="47.2" r="1.75" fill="${powerLedColor}" />
            <rect class="di-led di-led-1" x="42.5" y="46.1" width="3.5" height="2.2" rx="0.8" fill="${accentLedColor}" />
            <rect class="di-led di-led-3" x="47.5" y="45.5" width="4.2" height="3.3" rx="0.8" fill="#22c55e" />
          </g>
        </g>
      `;
    }

    if (validId === 'pc') {
      return `
        <g class="${stateClasses}">
          <defs>
            <linearGradient id="${uid}-scr" x1="0" y1="0" x2="1" y2="1">
              <stop offset="0%" stop-color="${isOffline ? '#334155' : '#2563eb'}" />
              <stop offset="55%" stop-color="${isOffline ? '#1e293b' : '#1d4ed8'}" />
              <stop offset="100%" stop-color="#0f172a" />
            </linearGradient>
            <linearGradient id="${uid}-frame" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stop-color="#475569" />
              <stop offset="100%" stop-color="#0f172a" />
            </linearGradient>
            <linearGradient id="${uid}-tower" x1="0" y1="0" x2="1" y2="1">
              <stop offset="0%" stop-color="#334155" />
              <stop offset="100%" stop-color="#0f172a" />
            </linearGradient>
            <clipPath id="${uid}-scrclip">
              <rect x="8.5" y="15.5" width="32" height="21" rx="1.5" />
            </clipPath>
          </defs>
          <ellipse cx="32" cy="57" rx="24.5" ry="3.8" fill="#0f172a" opacity="0.22" />
          <g class="di-float-body">
            <!-- 3D Monitor Extrusion Depth -->
            <rect x="7.5" y="11" width="38" height="28.5" rx="3.2" fill="#94a3b8" />
            <!-- Monitor Front Frame -->
            <rect x="5.5" y="12.5" width="38" height="28" rx="3" fill="url(#${uid}-frame)" stroke="#475569" stroke-width="0.9" />
            <!-- Glowing Screen -->
            <rect x="8.5" y="15.5" width="32" height="21" rx="1.5" fill="url(#${uid}-scr)" />
            <!-- Animated Display Content -->
            <g clip-path="url(#${uid}-scrclip)">
              <rect class="di-scan" x="8.5" y="15.5" width="32" height="5" fill="#93c5fd" opacity="0.22" />
              <rect class="di-led di-led-1" x="11.5" y="20" width="13" height="2.4" rx="1" fill="#93c5fd" />
              <rect class="di-led di-led-2" x="11.5" y="24.4" width="19" height="2.2" rx="1" fill="#bfdbfe" opacity="0.85" />
              <rect class="di-led di-led-3" x="11.5" y="28.6" width="9" height="4.5" rx="1" fill="#38bdf8" />
              <rect class="di-led di-led-4" x="22.5" y="26.8" width="5.5" height="6.3" rx="1" fill="#4ade80" />
              <rect class="di-led di-led-2" x="30" y="28.5" width="7.5" height="4.6" rx="1" fill="#a78bfa" />
            </g>
            <!-- Monitor Power Dot -->
            <circle cx="24.5" cy="38.7" r="1.1" fill="${powerLedColor}" />
            <!-- 3D Neck & Stand -->
            <path d="M 21 40.5 L 28 40.5 L 29.5 49 L 19.5 49 Z" fill="#475569" />
            <path d="M 14.5 49 L 34.5 49 L 37.5 53 L 11.5 53 Z" fill="#64748b" stroke="#334155" stroke-width="0.8" />
            <!-- 3D PC Tower (Right Side) -->
            <path d="M 46.5 18 L 57.5 18 L 60 21 L 46.5 21 Z" fill="#94a3b8" />
            <path d="M 57.5 18 L 60 21 L 60 53 L 57.5 53 Z" fill="#334155" />
            <rect x="46.5" y="21" width="11.5" height="32.5" rx="2" fill="url(#${uid}-tower)" stroke="#475569" stroke-width="0.9" />
            <!-- Tower RGB Strip & Status LEDs -->
            <rect class="di-led di-led-2" x="48.5" y="24.5" width="1.8" height="19" rx="0.9" fill="${accentLedColor}" />
            <circle cx="54.2" cy="26" r="1.6" fill="${powerLedColor}" />
            <circle class="di-led di-led-3" cx="54.2" cy="30.5" r="1.2" fill="#f59e0b" />
            <path d="M 52 36 H 56 M 52 39 H 56 M 52 42 H 56 M 52 45 H 56" stroke="#64748b" stroke-width="1.2" stroke-linecap="round" />
          </g>
        </g>
      `;
    }

    if (validId === 'phone') {
      return `
        <g class="${stateClasses}">
          <defs>
            <linearGradient id="${uid}-pscr" x1="0" y1="0" x2="1" y2="1">
              <stop offset="0%" stop-color="${isOffline ? '#334155' : '#0284c7'}" />
              <stop offset="55%" stop-color="${isOffline ? '#1e293b' : '#4f46e5'}" />
              <stop offset="100%" stop-color="#0f172a" />
            </linearGradient>
            <linearGradient id="${uid}-psheen" x1="0" y1="0" x2="1" y2="0">
              <stop offset="0%" stop-color="#ffffff" stop-opacity="0" />
              <stop offset="50%" stop-color="#ffffff" stop-opacity="0.25" />
              <stop offset="100%" stop-color="#ffffff" stop-opacity="0" />
            </linearGradient>
            <clipPath id="${uid}-pclip">
              <rect x="19.5" y="12" width="20" height="39" rx="3" />
            </clipPath>
          </defs>
          <ellipse cx="31" cy="57.5" rx="14.5" ry="3.4" fill="#0f172a" opacity="0.22" />
          <!-- Animated Wireless Signal Arcs -->
          <g class="di-wifi-group">
            <path class="di-wifi-wave di-wave-1" d="M 45 19 A 7 7 0 0 1 51.5 25.5" fill="none" stroke="${isOffline ? '#64748b' : '#38bdf8'}" stroke-width="2.2" stroke-linecap="round" />
            <path class="di-wifi-wave di-wave-2" d="M 46.5 13.5 A 12 12 0 0 1 56.5 24" fill="none" stroke="${isOffline ? '#64748b' : '#7dd3fc'}" stroke-width="2" stroke-linecap="round" />
          </g>
          <g class="di-float-body">
            <!-- 3D Side Metallic Edge Thickness -->
            <rect x="20" y="9.5" width="24.5" height="45" rx="5.5" fill="#94a3b8" />
            <!-- Main Phone Body -->
            <rect x="17" y="8.5" width="25" height="45.5" rx="5" fill="#18181b" stroke="#52525b" stroke-width="0.95" />
            <!-- Glowing Screen -->
            <rect x="19.5" y="12" width="20" height="39" rx="3" fill="url(#${uid}-pscr)" />
            <!-- Screen Shimmer & App Widgets -->
            <g clip-path="url(#${uid}-pclip)">
              <rect class="di-sheen" x="14" y="11" width="10" height="44" fill="url(#${uid}-psheen)" />
              <rect x="25.5" y="13.5" width="8" height="2.2" rx="1.1" fill="#09090b" />
              <rect class="di-led di-led-1" x="22.5" y="21" width="14" height="5" rx="1.5" fill="#ffffff" opacity="0.25" />
              <rect class="di-led di-led-2" x="22.5" y="28.5" width="6" height="6" rx="1.5" fill="#38bdf8" />
              <rect class="di-led di-led-3" x="30.5" y="28.5" width="6" height="6" rx="1.5" fill="#4ade80" />
              <rect class="di-led di-led-4" x="22.5" y="36.5" width="14" height="3.2" rx="1.2" fill="#e0f2fe" opacity="0.65" />
            </g>
            <!-- Home Bar + Status Indicator -->
            <rect x="25.5" y="48.3" width="8" height="1.5" rx="0.75" fill="#e2e8f0" opacity="0.8" />
            <circle cx="36" cy="14.5" r="1.3" fill="${powerLedColor}" />
          </g>
        </g>
      `;
    }

    if (validId === 'switch') {
      return `
        <g class="${stateClasses}">
          <defs>
            <linearGradient id="${uid}-swtop" x1="0" y1="0" x2="1" y2="1">
              <stop offset="0%" stop-color="#94a3b8" />
              <stop offset="55%" stop-color="#475569" />
              <stop offset="100%" stop-color="#334155" />
            </linearGradient>
            <linearGradient id="${uid}-swfront" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stop-color="#1e293b" />
              <stop offset="100%" stop-color="#0f172a" />
            </linearGradient>
          </defs>
          <ellipse cx="32" cy="54.5" rx="25" ry="4.2" fill="#0f172a" opacity="0.24" />
          <g class="di-float-body">
            <!-- 3D Top Deck -->
            <path d="M 10 21 L 54 21 L 60 34.5 L 4 34.5 Z" fill="url(#${uid}-swtop)" stroke="#64748b" stroke-width="0.9" stroke-linejoin="round" />
            <path d="M 11.5 22.3 L 52.5 22.3" stroke="#f1f5f9" stroke-opacity="0.65" stroke-width="1" stroke-linecap="round" />
            <!-- Switch Bi-Directional Arrows Motif on Top -->
            <path d="M 22 26.2 H 41 M 37.5 23.8 L 41.5 26.2 L 37.5 28.6" fill="none" stroke="#e2e8f0" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" opacity="0.88" />
            <path d="M 42 30.8 H 23 M 26.5 28.4 L 22.5 30.8 L 26.5 33.2" fill="none" stroke="#38bdf8" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" opacity="0.92" />
            <!-- 3D Front Rack Faceplate -->
            <rect x="4" y="34.2" width="56" height="16.5" rx="2.4" fill="url(#${uid}-swfront)" stroke="#475569" stroke-width="0.9" />
            <!-- Power LED -->
            <circle cx="9.2" cy="40" r="1.8" fill="${powerLedColor}" />
            <rect x="7.5" y="44.2" width="3.5" height="3" rx="0.7" fill="#334155" />
            <!-- 5 RJ45 Ports + Animated Chasing Link LEDs -->
            <g>
              <circle class="di-led di-led-1" cx="17.5" cy="38.2" r="1.45" fill="#22c55e" />
              <rect x="14.5" y="41.4" width="6" height="6.2" rx="1" fill="#020617" stroke="#475569" stroke-width="0.7" />
              <line x1="16" y1="45.8" x2="19" y2="45.8" stroke="#f59e0b" stroke-width="1" />

              <circle class="di-led di-led-2" cx="26.2" cy="38.2" r="1.45" fill="#4ade80" />
              <rect x="23.2" y="41.4" width="6" height="6.2" rx="1" fill="#020617" stroke="#475569" stroke-width="0.7" />
              <line x1="24.7" y1="45.8" x2="27.7" y2="45.8" stroke="#f59e0b" stroke-width="1" />

              <circle class="di-led di-led-3" cx="34.9" cy="38.2" r="1.45" fill="#f59e0b" />
              <rect x="31.9" y="41.4" width="6" height="6.2" rx="1" fill="#020617" stroke="#475569" stroke-width="0.7" />
              <line x1="33.4" y1="45.8" x2="36.4" y2="45.8" stroke="#f59e0b" stroke-width="1" />

              <circle class="di-led di-led-4" cx="43.6" cy="38.2" r="1.45" fill="#22c55e" />
              <rect x="40.6" y="41.4" width="6" height="6.2" rx="1" fill="#020617" stroke="#475569" stroke-width="0.7" />
              <line x1="42.1" y1="45.8" x2="45.1" y2="45.8" stroke="#f59e0b" stroke-width="1" />

              <circle class="di-led di-led-1" cx="52.3" cy="38.2" r="1.45" fill="${accentLedColor}" />
              <rect x="49.3" y="41.4" width="6" height="6.2" rx="1" fill="#020617" stroke="#475569" stroke-width="0.7" />
              <line x1="50.8" y1="45.8" x2="53.8" y2="45.8" stroke="#f59e0b" stroke-width="1" />
            </g>
          </g>
        </g>
      `;
    }

    if (validId === 'tv-box') {
      return `
        <g class="${stateClasses}">
          <defs>
            <linearGradient id="${uid}-tbtop" x1="0" y1="0" x2="1" y2="1">
              <stop offset="0%" stop-color="#4f46e5" />
              <stop offset="55%" stop-color="#312e81" />
              <stop offset="100%" stop-color="#1e1b4b" />
            </linearGradient>
            <linearGradient id="${uid}-tbfront" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stop-color="#1e293b" />
              <stop offset="100%" stop-color="#0f172a" />
            </linearGradient>
          </defs>
          <ellipse cx="32" cy="55.5" rx="22" ry="4.2" fill="#0f172a" opacity="0.24" />
          <!-- Animated Streaming Signal Waves -->
          <g class="di-wifi-group">
            <path class="di-wifi-wave di-wave-1" d="M 24 20 A 10 10 0 0 1 40 20" fill="none" stroke="${isOffline ? '#64748b' : '#818cf8'}" stroke-width="2.2" stroke-linecap="round" />
            <path class="di-wifi-wave di-wave-2" d="M 19 14.5 A 16.5 16.5 0 0 1 45 14.5" fill="none" stroke="${isOffline ? '#64748b' : '#38bdf8'}" stroke-width="2" stroke-linecap="round" />
          </g>
          <g class="di-float-body">
            <!-- 3D Rounded Set-Top Streaming Box -->
            <path d="M 14 25 L 50 25 L 57.5 38 L 6.5 38 Z" fill="url(#${uid}-tbtop)" stroke="#6366f1" stroke-width="0.9" stroke-linejoin="round" />
            <path d="M 16 26.4 L 48 26.4" stroke="#c7d2fe" stroke-opacity="0.6" stroke-width="1" stroke-linecap="round" />
            <!-- Glowing Play Emblem on Top -->
            <path class="di-led di-led-2" d="M 28.5 28.5 L 38 31.8 L 28.5 35.1 Z" fill="#f8fafc" />
            <!-- Front Bezel -->
            <rect x="6.5" y="37.8" width="51" height="13" rx="3" fill="url(#${uid}-tbfront)" stroke="#475569" stroke-width="0.9" />
            <!-- Glowing Ambient Underbar -->
            <rect class="di-led di-led-1" x="15" y="48.5" width="34" height="2" rx="1" fill="${accentLedColor}" />
            <!-- Front Status & IR Receiver -->
            <circle cx="13" cy="44" r="1.8" fill="${powerLedColor}" />
            <rect x="23" y="41.8" width="18" height="4.4" rx="1.6" fill="#020617" />
            <text x="32" y="45.2" text-anchor="middle" fill="#38bdf8" font-size="4.4" font-weight="700" font-family="ui-monospace, Consolas, monospace">4K HD</text>
            <circle class="di-led di-led-3" cx="50" cy="44" r="1.4" fill="#a78bfa" />
          </g>
        </g>
      `;
    }

    if (validId === 'internet') {
      return `
        <g class="${stateClasses}">
          <defs>
            <radialGradient id="${uid}-globe" cx="35%" cy="30%" r="70%">
              <stop offset="0%" stop-color="${isOffline ? '#94a3b8' : '#7dd3fc'}" />
              <stop offset="48%" stop-color="${isOffline ? '#475569' : '#2563eb'}" />
              <stop offset="100%" stop-color="#1e1b4b" />
            </radialGradient>
          </defs>
          <ellipse cx="32" cy="56" rx="16" ry="3.4" fill="#0f172a" opacity="0.2" />
          <g class="di-float-body">
            <circle cx="32" cy="31" r="19.5" fill="url(#${uid}-globe)" stroke="#1e3a8a" stroke-width="1" />
            <ellipse cx="32" cy="31" rx="9" ry="19.5" fill="none" stroke="#e0f2fe" stroke-opacity="0.55" stroke-width="1.2" />
            <line x1="12.5" y1="31" x2="51.5" y2="31" stroke="#e0f2fe" stroke-opacity="0.55" stroke-width="1.2" />
            <path d="M 15.5 22 Q 32 27 48.5 22" fill="none" stroke="#e0f2fe" stroke-opacity="0.45" stroke-width="1.1" />
            <path d="M 15.5 40 Q 32 35 48.5 40" fill="none" stroke="#e0f2fe" stroke-opacity="0.45" stroke-width="1.1" />
            <ellipse class="di-orbit-ring" cx="32" cy="31" rx="25" ry="9" transform="rotate(-22 32 31)" fill="none" stroke="${powerLedColor}" stroke-width="1.6" stroke-dasharray="6 5" />
            <circle class="di-led di-led-1" cx="52" cy="23" r="2.6" fill="${powerLedColor}" stroke="#ffffff" stroke-width="0.9" />
          </g>
        </g>
      `;
    }

    if (validId === 'laptop') {
      return `
        <g class="${stateClasses}">
          <defs>
            <linearGradient id="${uid}-lscr" x1="0" y1="0" x2="1" y2="1">
              <stop offset="0%" stop-color="${isOffline ? '#334155' : '#0284c7'}" />
              <stop offset="100%" stop-color="#1e1b4b" />
            </linearGradient>
          </defs>
          <ellipse cx="32" cy="55" rx="24" ry="3.8" fill="#0f172a" opacity="0.2" />
          <g class="di-float-body">
            <rect x="12" y="13" width="40" height="27" rx="3" fill="#1e293b" stroke="#0f172a" stroke-width="1" />
            <rect x="14.5" y="15.5" width="35" height="22" rx="1.5" fill="url(#${uid}-lscr)" />
            <rect class="di-led di-led-1" x="18" y="20" width="14" height="2.4" rx="1" fill="#7dd3fc" />
            <rect class="di-led di-led-2" x="18" y="25" width="22" height="2.4" rx="1" fill="#bae6fd" opacity="0.8" />
            <rect class="di-led di-led-3" x="18" y="30" width="11" height="4" rx="1" fill="#4ade80" />
            <path d="M 11 40.5 L 53 40.5 L 59 50 L 5 50 Z" fill="#94a3b8" stroke="#334155" stroke-width="0.9" stroke-linejoin="round" />
            <rect x="26" y="45" width="12" height="3.2" rx="1" fill="#475569" opacity="0.65" />
            <rect x="5" y="49.5" width="54" height="3" rx="1.5" fill="#475569" />
            <circle cx="51" cy="51" r="1.2" fill="${powerLedColor}" />
          </g>
        </g>
      `;
    }

    if (validId === 'camera') {
      return `
        <g class="${stateClasses}">
          <defs>
            <linearGradient id="${uid}-cam" x1="0" y1="0" x2="1" y2="1">
              <stop offset="0%" stop-color="#e2e8f0" />
              <stop offset="100%" stop-color="#64748b" />
            </linearGradient>
          </defs>
          <ellipse cx="32" cy="56" rx="18" ry="3.6" fill="#0f172a" opacity="0.2" />
          <g class="di-float-body">
            <path d="M 12 24 L 44 16 L 52 34 L 20 42 Z" fill="url(#${uid}-cam)" stroke="#334155" stroke-width="1" stroke-linejoin="round" />
            <ellipse cx="47" cy="25" rx="7.5" ry="9.5" transform="rotate(-14 47 25)" fill="#0f172a" stroke="#475569" stroke-width="1.2" />
            <circle cx="47.5" cy="25" r="4.8" fill="#1e3a8a" />
            <circle class="di-led di-led-1" cx="46" cy="23.5" r="1.6" fill="#38bdf8" />
            <circle class="di-led di-led-2" cx="22" cy="27" r="2.2" fill="#ef4444" />
            <path d="M 24 41 L 24 51 L 14 51" fill="none" stroke="#475569" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round" />
            <rect x="10" y="47" width="6" height="8" rx="1.5" fill="#334155" />
          </g>
        </g>
      `;
    }

    if (validId === 'console') {
      return `
        <g class="${stateClasses}">
          <defs>
            <linearGradient id="${uid}-con" x1="0" y1="0" x2="1" y2="1">
              <stop offset="0%" stop-color="#f8fafc" />
              <stop offset="100%" stop-color="#94a3b8" />
            </linearGradient>
          </defs>
          <ellipse cx="32" cy="56.5" rx="18" ry="3.6" fill="#0f172a" opacity="0.22" />
          <g class="di-float-body">
            <path d="M 20 11 L 44 11 L 47 52 L 17 52 Z" fill="#18181b" stroke="#09090b" stroke-width="1" />
            <path d="M 16 12 Q 21 31 18 52 L 24 52 Q 25 31 23 12 Z" fill="url(#${uid}-con)" />
            <path d="M 48 12 Q 43 31 46 52 L 40 52 Q 39 31 41 12 Z" fill="url(#${uid}-con)" />
            <rect class="di-led di-led-1" x="24.5" y="16" width="2.2" height="29" rx="1.1" fill="${accentLedColor}" />
            <rect class="di-led di-led-2" x="37.3" y="16" width="2.2" height="29" rx="1.1" fill="${accentLedColor}" />
            <ellipse cx="32" cy="52.5" rx="16" ry="2.6" fill="#0f172a" />
            <circle cx="32" cy="48" r="1.7" fill="${powerLedColor}" />
          </g>
        </g>
      `;
    }

    if (validId === 'printer') {
      return `
        <g class="${stateClasses}">
          <defs>
            <linearGradient id="${uid}-prt-body" x1="0" y1="0" x2="1" y2="1">
              <stop offset="0%" stop-color="#475569" />
              <stop offset="100%" stop-color="#1e293b" />
            </linearGradient>
            <linearGradient id="${uid}-prt-top" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stop-color="#94a3b8" />
              <stop offset="100%" stop-color="#64748b" />
            </linearGradient>
          </defs>
          <ellipse cx="32" cy="57" rx="22" ry="3.8" fill="#0f172a" opacity="0.22" />
          <g class="di-float-body">
            <!-- Top Paper Feed Tray & Sheet -->
            <path d="M 19 20 L 21 9 L 43 9 L 45 20 Z" fill="#334155" stroke="#0f172a" stroke-width="1" />
            <rect x="22" y="11" width="20" height="11" rx="1" fill="#f8fafc" stroke="#cbd5e1" stroke-width="0.8" />
            <!-- Main Printer Chassis -->
            <path d="M 9 27 L 15 20 L 49 20 L 55 27 Z" fill="url(#${uid}-prt-top)" stroke="#1e293b" stroke-width="1" stroke-linejoin="round" />
            <rect x="9" y="27" width="46" height="18" rx="3" fill="url(#${uid}-prt-body)" stroke="#0f172a" stroke-width="1.1" />
            <!-- Control Panel & Status LEDs -->
            <rect x="38" y="30" width="13" height="5" rx="1.5" fill="#0f172a" />
            <circle cx="41.5" cy="32.5" r="1.4" fill="${powerLedColor}" />
            <circle class="di-led di-led-1" cx="46.5" cy="32.5" r="1.4" fill="${accentLedColor}" />
            <!-- Front Paper Exit Tray & Printed Page -->
            <rect x="17" y="38" width="30" height="4" rx="1" fill="#0f172a" />
            <path d="M 20 40 L 44 40 L 46 53 L 18 53 Z" fill="#f8fafc" stroke="#cbd5e1" stroke-width="0.9" />
            <line x1="23" y1="44" x2="41" y2="44" stroke="#94a3b8" stroke-width="1.3" stroke-linecap="round" />
            <line x1="23" y1="48" x2="36" y2="48" stroke="#cbd5e1" stroke-width="1.3" stroke-linecap="round" />
          </g>
        </g>
      `;
    }

    if (validId === 'storage') {
      return `
        <g class="${stateClasses}">
          <defs>
            <linearGradient id="${uid}-nas-top" x1="0" y1="0" x2="1" y2="1">
              <stop offset="0%" stop-color="#94a3b8" />
              <stop offset="100%" stop-color="#475569" />
            </linearGradient>
            <linearGradient id="${uid}-nas-front" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stop-color="#334155" />
              <stop offset="100%" stop-color="#0f172a" />
            </linearGradient>
          </defs>
          <ellipse cx="32" cy="57" rx="20" ry="3.8" fill="#0f172a" opacity="0.22" />
          <g class="di-float-body">
            <!-- 3D NAS / Storage Tower -->
            <polygon points="15,17 24,11 49,11 40,17" fill="url(#${uid}-nas-top)" stroke="#1e293b" stroke-width="1" stroke-linejoin="round" />
            <polygon points="40,17 49,11 49,47 40,53" fill="#1e293b" stroke="#0f172a" stroke-width="1" stroke-linejoin="round" />
            <rect x="15" y="17" width="25" height="36" rx="2.5" fill="url(#${uid}-nas-front)" stroke="#0f172a" stroke-width="1.1" />
            <!-- Dual Drive Bays -->
            <rect x="18.5" y="21" width="8" height="23" rx="1.2" fill="#18181b" stroke="#475569" stroke-width="0.9" />
            <rect x="28.5" y="21" width="8" height="23" rx="1.2" fill="#18181b" stroke="#475569" stroke-width="0.9" />
            <line x1="20.5" y1="25" x2="24.5" y2="25" stroke="#64748b" stroke-width="1.2" stroke-linecap="round" />
            <line x1="20.5" y1="29" x2="24.5" y2="29" stroke="#64748b" stroke-width="1.2" stroke-linecap="round" />
            <line x1="30.5" y1="25" x2="34.5" y2="25" stroke="#64748b" stroke-width="1.2" stroke-linecap="round" />
            <line x1="30.5" y1="29" x2="34.5" y2="29" stroke="#64748b" stroke-width="1.2" stroke-linecap="round" />
            <!-- Drive Activity & Power LEDs -->
            <circle class="di-led di-led-1" cx="22.5" cy="40" r="1.4" fill="${accentLedColor}" />
            <circle class="di-led di-led-2" cx="32.5" cy="40" r="1.4" fill="${accentLedColor}" />
            <circle cx="27.5" cy="48.5" r="1.7" fill="${powerLedColor}" />
          </g>
        </g>
      `;
    }

    // Default: 3D Smart Network Device Cube
    return `
      <g class="${stateClasses}">
        <defs>
          <linearGradient id="${uid}-dtop" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0%" stop-color="#94a3b8" />
            <stop offset="100%" stop-color="#475569" />
          </linearGradient>
        </defs>
        <ellipse cx="32" cy="56" rx="19" ry="4" fill="#0f172a" opacity="0.22" />
        <g class="di-float-body">
          <polygon points="32,12 54,23 32,34 10,23" fill="url(#${uid}-dtop)" stroke="#1e293b" stroke-width="1" stroke-linejoin="round" />
          <polygon points="10,23 32,34 32,53 10,42" fill="#1e293b" stroke="#0f172a" stroke-width="1" stroke-linejoin="round" />
          <polygon points="54,23 32,34 32,53 54,42" fill="#334155" stroke="#0f172a" stroke-width="1" stroke-linejoin="round" />
          <ellipse class="di-led di-led-1" cx="32" cy="23" rx="7" ry="3.5" fill="none" stroke="${accentLedColor}" stroke-width="2" />
          <circle cx="21" cy="39" r="2.1" fill="${powerLedColor}" />
          <circle class="di-led di-led-2" cx="43" cy="39" r="1.9" fill="${accentLedColor}" />
        </g>
      </g>
    `;
  }

  /**
   * Renders a standalone inline <svg> element wrapping the 3D animated device icon.
   */
  function renderDeviceIconSvg(iconId, options = {}) {
    const size = Number(options.size) || 36;
    const className = options.className ? ` ${String(options.className).replace(/"/g, '')}` : '';
    const artwork = renderDeviceIconArtwork(iconId, options);
    return `<svg class="di-svg${className}" viewBox="0 0 64 64" width="${size}" height="${size}" overflow="hidden" aria-hidden="true">${artwork}</svg>`;
  }

  return {
    SCHEMA_VERSION,
    DEVICE_ICON_CATALOG,
    isValidHost,
    isValidIconId,
    getIconMeta,
    getSyncedIconOverrideKey,
    findMatchingTopologyNode,
    resolveNodeIcon,
    setNodeIconInTopology,
    renderDeviceIconArtwork,
    renderDeviceIconSvg,
    createDefaultTopology,
    createWiredApTopology,
    validateTopology,
    computePortSummary,
    computeDownstreamImpact,
    evaluateStpState,
    applyStpLoopPrevention,
    evaluateWiringDiagnostics,
    classifyLatency,
    calculateDeviceStats,
    addDeviceToPort,
    removeDeviceFromPort,
    addWirelessDeviceToRouter,
    removeWirelessDevice,
    mergeRouter1SyncedDevices,
    computeTopologyLayout,
    classifyArpNeighbors,
    getRouter3ProbeCandidates,
  };
});
