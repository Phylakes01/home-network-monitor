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

  // Balance complete subtrees on either side of Router 1. Reserve a row per leaf.
  function layout(devices, width, height) {
    const children = new Map(devices.map(d => [d.id, []]));
    for (const d of devices) if (d.parent) children.get(d.parent).push(d);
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

  if (typeof module === 'object') module.exports = { inventory, layout };
  else window.HomeNet = { inventory, layout };
})();
