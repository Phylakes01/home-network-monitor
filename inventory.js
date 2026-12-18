(function () {
  'use strict';

  function macKey(value) {
    const key = String(value || '').trim().toLowerCase().replaceAll('-', ':');
    return /^[0-9a-f]{2}(:[0-9a-f]{2}){5}$/.test(key) && key !== '00:00:00:00:00:00' ? key : '';
  }

  // A LAN port identifies an uplink. It cannot establish which downstream AP serves a client.
  function inventory(records) {
    const devices = new Map();
    for (const record of records) {
      if (!record || !(record.online ?? record.status === 'Online')) continue;
      const id = macKey(record.mac) || record.id || record.ip || record.domain;
      if (!id || devices.has(id)) continue;
      const medium = record.portType === 'WIFI' ? 'Wi-Fi' : record.portType === 'ETH' ? 'Wired' : 'Unknown';
      const name = record.name || record.hostName || record.devType || 'Unnamed device';
      devices.set(id, { ...record, id, name, medium, parent: null });
    }
    const aliases = new Map(records.filter(r => r?.id).map(r => [r.id, macKey(r.mac) || r.id]));
    for (const device of devices.values()) {
      const upstream = macKey(device.parentMac || device.apMac || device.switchMac) ||
        aliases.get(device.parentId) || device.parentId;
      if (devices.has(upstream) && upstream !== device.id) device.parent = upstream;
      const direct = device.associated || device.direct === true ||
        (device.medium === 'Wi-Fi' && /^SSID[1-9]\d*$/i.test(device.port));
      device.path = !upstream && direct ? 'Router 1' : 'Connection path unknown';
    }
    // Only draw an explicit parent relationship when its full chain is acyclic.
    for (const device of devices.values()) {
      if (!device.parent) continue;
      const seen = new Set([device.id]);
      let next = device.parent;
      while (next && !seen.has(next)) {
        seen.add(next);
        next = devices.get(next).parent;
      }
      if (next) device.invalid = true;
    }
    for (const device of devices.values()) {
      if (device.invalid) device.parent = null;
      if (device.parent) device.path = 'Via ' + devices.get(device.parent).name;
    }
    return [...devices.values()].sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
  }

  // Match each saved unit at most once. A USB drive can share the host router's IP.
  function withWiring(topology, active) {
    const clients = active.map(d => ({ ...d }));
    if (!Array.isArray(topology?.nodes) || !Array.isArray(topology.links)) return clients;
    const saved = topology.nodes.filter(n => n?.id && !n.syncedFromRouter1);
    const links = new Map();
    for (const l of topology.links) {
      if (l.syncedFromRouter1 || l.blocked) continue;
      const wan = l.from === 'internet' && l.to === 'router-1';
      const id = wan ? l.from : l.to;
      if (id !== 'router-1' && !links.has(id)) links.set(id, { ...l, upstream: wan ? l.to : l.from });
    }
    const fixed = saved.filter(n => links.has(n.id) && n.id !== 'router-1');
    const claimed = new Set();
    const units = new Map();
    for (const n of fixed) {
      const link = links.get(n.id);
      const usb = n.parentPortId === 'usb' || link.fromPort === 'USB';
      const macs = [n.mac, ...(n.secondaryMacs || [])].map(macKey).filter(Boolean);
      const ips = [n.ip, ...(n.secondaryIps || [])].filter(Boolean);
      const candidates = clients.filter(d => !claimed.has(d.id));
      let live;
      if (!usb && n.id !== 'internet') {
        live = candidates.find(d => d.topologyId === n.id || macs.includes(macKey(d.mac)));
        live ||= candidates.find(d => !d.topologyId && ips.includes(d.ip) &&
          (!macs.length || !macKey(d.mac)));
      }
      const name = n.type === 'storage' && usb && (!n.ip || /^nas storage$/i.test(n.shortName))
        ? 'NAS Storage' : n.shortName || n.name;
      const medium = usb ? 'USB' : link.kind === 'wifi' ? 'Wi-Fi' : n.id === 'internet' ? 'WAN' : 'Wired';
      const unit = live || { id: n.id, name, medium, ip: n.ip, mac: n.mac, configuredOnly: true };
      if (live) claimed.add(live.id);
      Object.assign(unit, { wiringId: n.id, wiringName: name, type: n.type, icon: n.icon, usb });
      units.set(n.id, unit);
    }
    for (const [id, unit] of units) {
      const link = links.get(id);
      const parent = units.get(link.upstream);
      if (unit.parent || (unit.associated && parent)) continue;
      if (!parent && link.upstream !== 'router-1') continue;
      unit.parent = parent?.id || null;
      if (unit.usb && !unit.ip) unit.ip = parent?.ip;
      const host = parent?.wiringName || 'Router 1';
      unit.path = id === 'internet' ? 'Router 1 WAN' : 'Via ' + host;
      unit.wiringPort = id === 'internet' ? 'WAN' : link.fromPort;
      if (link.toPort && link.toPort !== 'ETH' && link.toPort !== 'USB' && id !== 'internet') {
        unit.wiringPort += ' → ' + link.toPort;
      }
    }
    const nodes = [...units.values(), ...clients.filter(d => !claimed.has(d.id))];
    const byId = new Map(nodes.map(n => [n.id, n]));
    for (const node of nodes) {
      // A redundant cable or an inconsistent live parent must not create a layout cycle.
      const seen = new Set([node.id]);
      let parent = node.parent;
      while (parent && !seen.has(parent)) {
        seen.add(parent);
        parent = byId.get(parent)?.parent;
      }
      if (parent) {
        node.parent = null;
        node.path = 'Connection path unknown';
        node.wiringPort = null;
      }
    }
    return nodes;
  }

  // Keep the original WAN → R1 → R2 → PC, USB storage and R3 tiers.
  function wiredLayout(nodes, children, width, height) {
    const roots = nodes.filter(n => !n.parent);
    const top = roots.filter(n => n.wiringId === 'internet' || !n.wiringId || n.medium === 'Wi-Fi');
    const bottom = roots.filter(n => !top.includes(n));
    const wan = top.find(n => n.wiringId === 'internet');
    if (wan) {
      top.splice(top.indexOf(wan), 1);
      top.splice(Math.ceil(top.length / 2), 0, wan);
    }
    const r2 = nodes.find(n => n.wiringId === 'router-2');
    if (r2) children.get(r2.id).sort((a, b) => Number(a.wiringId === 'router-3') - Number(b.wiringId === 'router-3'));
    const sizes = new Map();
    function measure(group, level = 0) {
      let columns = 0, depth = level;
      for (const n of group) {
        const branch = measure(children.get(n.id), level + 1);
        sizes.set(n.id, branch.columns);
        columns += branch.columns;
        depth = Math.max(depth, branch.depth);
      }
      return { columns: Math.max(1, columns), depth };
    }
    const upper = measure(top), lower = measure(bottom);
    const rows = upper.depth + lower.depth + 1;
    const columns = Math.max(upper.columns, lower.columns);
    const compact = width < 600;
    width = Math.max(width, columns * (compact ? 78 : 144));
    height = Math.max(height, rows * (compact ? 111 : 126));
    const step = Math.min(height / rows, 185);
    const center = [width / 2, height / 2 + (upper.depth - lower.depth) * step / 2 - (compact ? 14 : 23)];
    const positions = new Map();
    function place(group, direction, pitch, start, level = 1) {
      for (const n of group) {
        const size = pitch * sizes.get(n.id);
        positions.set(n.id, [start + size / 2, center[1] + direction * level * step]);
        place(children.get(n.id), direction, pitch, start, level + 1);
        start += size;
      }
    }
    for (const [group, span, direction] of [[top, upper, -1], [bottom, lower, 1]]) {
      const pitch = Math.min(width / span.columns, 268);
      place(group, direction, pitch, (width - span.columns * pitch) / 2);
    }
    if (wan && upper.depth === 1 && top.length % 2 === 0 && width >= (top.length + 1) * (compact ? 78 : 144)) {
      const stepX = Math.min(width / (top.length + 1), 260);
      const middle = top.indexOf(wan);
      top.forEach((n, i) => positions.get(n.id)[0] = center[0] + (i - middle) * stepX);
    }
    return { positions, center, width, height, compact, vertical: true };
  }

  // Balance complete subtrees on either side of Router 1. Reserve a row per leaf.
  function layout(devices, width, height) {
    const children = new Map(devices.map(d => [d.id, []]));
    for (const d of devices) if (d.parent) children.get(d.parent).push(d);
    if (devices.some(d => d.wiringId)) return wiredLayout(devices, children, width, height);
    const branches = [[], []], rows = [0, 0], sizes = new Map();
    let depth = 1;
    function measure(d, level) {
      depth = Math.max(depth, level);
      const size = Math.max(1, children.get(d.id).reduce((sum, c) => sum + measure(c, level + 1), 0));
      sizes.set(d.id, size);
      return size;
    }
    for (const root of devices.filter(d => !d.parent)) {
      const side = rows[0] <= rows[1] ? 0 : 1;
      branches[side].push(root);
      rows[side] += measure(root, 1);
    }
    const vertical = width < 560;
    const across = Math.max(vertical ? height : width, (2 * depth + 1) * (vertical ? 142 : 180));
    const along = Math.max(vertical ? width : height, Math.max(...rows) * (vertical ? 160 : 136) + (vertical ? 0 : 38));
    const step = Math.min(vertical ? 176 : 320, across / (2 * depth + 1));
    const positions = new Map();
    function place(nodes, side, level, start, rowSize) {
      for (const node of nodes) {
        const space = sizes.get(node.id) * rowSize;
        const x = across / 2 + (side ? 1 : -1) * level * step;
        const y = start + space / 2;
        positions.set(node.id, vertical ? [y, x] : [x, y]);
        place(children.get(node.id), side, level + 1, start, rowSize);
        start += space;
      }
    }
    branches.forEach((nodes, side) => {
      const rowSize = Math.min(184, (along - (vertical ? 0 : 38)) / Math.max(1, rows[side]));
      place(nodes, side, 1, (along - rows[side] * rowSize) / 2, rowSize);
    });
    return { width: vertical ? along : across, height: vertical ? across : along, positions, vertical };
  }

  if (typeof module === 'object') module.exports = { inventory, layout, withWiring };
  else window.HomeNet = { inventory, layout, withWiring };
})();
