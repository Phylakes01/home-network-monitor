# HomeNet Monitor

Run `node server.mjs` or double-click [start-monitor.bat](./start-monitor.bat) on Windows, then open [HomeNet Monitor](http://localhost:3000/). Use a current Node.js release. The dashboard uses Node built-ins and a local copy of [Leaflet](./vendor/leaflet/LICENSE).

## Network

Copy [router1-sync.example.json](./router1-sync.example.json) to `router1-sync.json` on the monitor computer and set the host and credentials there. The server also accepts `ROUTER1_HOST`, `ROUTER1_USER` and `ROUTER1_PASS`. The browser never needs a router login. Keep the admin server on localhost and use the Huawei management interface only on a trusted home network. The existing router integration uses HTTP.

The original Network workspace includes the three-router wiring diagram, physical patch panel, device inspector, diagnostics and light/dark theme switch. Select a node to inspect it. The diagram keeps saved devices such as Router 2, Router 3 and the USB NAS visible independently of the live client count. A ping to a shared NAS address checks its host router.

**Router 1 Live Clients** shows active clients by default. The server reads the LAN device table and available Wi-Fi associations. The default refresh interval is 10 seconds. Use the header selector to adjust it. The client list shows **Connection path unknown** when a LAN port alone cannot identify the downstream access point or switch.

When the router is unavailable, an alert displays **Saved snapshot** if a previous result exists. The timestamp remains the time of the successful reading. The local server keeps its latest successful inventory in `router1-snapshot.json`. It retries automatically while the dashboard is open. A successful empty result clears the device list.

## Wi-Fi Coverage

Open [Wi-Fi Coverage](http://localhost:3000/#coverage). Router 1 opens at its saved pin or the initial home position in the private `home-location.json` file. For a new installation this optional file accepts a JSON object with numeric `lat` and `lng` fields. Without a pin or home position, the browser can request location access.

Open **Map Settings** and drag the marker or edit the coordinates. Check the router's physical location before selecting **Save pin**. The browser saves the pin, range settings and test readings per router and site. Use the same browser profile and localhost address when returning. The map defaults to OpenStreetMap and restricts placement to the Philippines. Map tiles reveal the displayed area to OpenStreetMap. Optional search suggestions use [Photon](https://github.com/komoot/photon) and [OpenStreetMap data](https://www.openstreetmap.org/copyright).

The dashed blue 2.4 GHz and solid orange 5 GHz rings represent **Estimated coverage** in meters. Open air, light walls and concrete multiply the selected radii by 1.0, 0.7 and 0.4. Router 3 only supports 2.4 GHz. To measure actual reception, save a pin and use **Add test point** to record readings for each band. Moving a saved pin clears its readings after confirmation.

**Find a location** includes optional browser detection and phone GPS on localhost. Stand near the router before using the device's position. The browser stops at a reported accuracy of 30 m or better. Coarse readings above 500 m leave the map in place. Phone GPS uses a temporary encrypted transfer through a separate Cloudflare tunnel and requires a reading within 5 m. Keep the QR code private. The optional phone feature needs cloudflared and the QR encoder bundled with npm on Windows.

Use `node build-wifi-map.mjs` to regenerate [wifi-map.html](./wifi-map.html), the portable map without private coordinates or device data. Map tiles and search need internet access.

## Privacy

Keep `router1-sync.json`, `router1-snapshot.json`, `home-location.json`, `viewer-config.json` and `network-config.json` private. Git ignores these files. The separate read-only viewer shows anonymized network data and has no access to the coverage map or private configuration.

## Running Automated Tests
```bash
node --test tests/*.test.mjs
```
