# HomeNet Monitor — 3-Router Home Network & Wiring Dashboard

A lightweight, offline-capable HTML/website dashboard tailored to your exact 3-router home network cabling.

## Mapped Wiring Topology (Flat Wired AP: `R1 > R2 > R3`)

| Device | IP Address | Port | Connected To | Notes |
| --- | --- | --- | --- | --- |
| **Router 1 (Main Router · Huawei EG8041X6-10)** | `192.168.100.1` | `WAN` | Internet / ISP | Main gateway · DHCP `192.168.100.2–200` · 2.4G `HomeWiFi` (Ch 1), 5G `HomeWiFi-5G` |
| **Router 1 (Main Router)** | `192.168.100.1` | `LAN 1` | **Router 2** `LAN 1` | LAN-to-LAN uplink |
| **Router 1 (Main Router)** | `192.168.100.1` | `LAN 2` | **TV Plus** (`192.168.100.2`) | Media box |
| **Router 1 (Main Router)** | `192.168.100.1` | `LAN 3 – LAN 4` | *Blank* | Click in dashboard to assign |
| **Router 2 (2nd Floor · FiberHome HG6245D)** | `192.168.100.250` | `LAN 1` | **Router 1** `LAN 1` | Uplink from main router (DHCP OFF, DHCPv6 OFF, Wi-Fi OFF) |
| **Router 2 (2nd Floor)** | `192.168.100.250` | `LAN 2` | **PC** (`192.168.100.80`) | Desktop workstation |
| **Router 2 (2nd Floor)** | `192.168.100.250` | `LAN 3` | **Router 3** `LAN 1` | Downlink to Wired AP |
| **Router 2 (2nd Floor)** | `192.168.100.250` | `LAN 4` | *Blank* | Click in dashboard to assign |
| **Router 3 (Wired AP · Mercusys MW325R)** | `192.168.100.251` | `LAN 1` | **Router 2** `LAN 3` | Wired AP of Router 1 (WDS OFF, DHCP OFF, WAN isolated, `HomeWiFi` Ch 11) |
| **Router 3 (Wired AP)** | `192.168.100.251` | `LAN 2 – LAN 3` | *Blank* | Click in dashboard to assign |

> **Wired AP Physical Cabling Note for Mercusys MW325R (Router 3):**
> Mercusys MW325R v2.0 firmware does not include a software WAN-to-LAN AP Mode switch. With **WDS Bridging OFF**, **DHCP Server OFF**, and **LAN IP `192.168.100.251`** configured, plug the Ethernet cable from Router 2 `LAN 3` into Router 3 **`LAN 1`** (or `LAN 2`/`LAN 3`) — **not** the `WAN` port — so Router 3 acts as a flat, loop-free Wired Access Point on Router 1's `192.168.100.0/24` subnet.

## Design & Features
- **shadcn/ui (Zinc New York) Aesthetic:** Clean light mode by default with a one-click dark mode toggle, crisp 1px borders, tabular numbers, shadcn Cards/Tabs/Alerts/Tables/Switch/Dialogs, and zero external CDN dependencies (100% offline-capable).
- **Router 3 WDS & ARP Finder:** Inspect live `arp -a` neighbors, assign unidentified hosts (such as `192.168.100.100`) with one click, and batch-probe common Router 3 candidate IPs.
- **Interactive Topology & Patch Panel:** Visualizes both wired Ethernet links and the wireless WDS bridge arc (`Router 1 <-> Router 3`), plus interactive blank-port assignment and What-If outage simulation.

## How to Run

### Option 1: Live ICMP Ping Agent Mode (Recommended)
Uses Node.js built-ins only (**no `npm install` required**) so the dashboard can send real ICMP `ping` checks to all your routers and devices and auto-detect your PC IP & default gateway:

- **Windows:** Double-click `start-monitor.bat`
- **Terminal:**
  ```bash
  node server.mjs
  ```
  Then open `http://localhost:3000`.

To view the dashboard from your phone on the same Wi-Fi, run:
```bash
HOST=0.0.0.0 node server.mjs
```
(In PowerShell: `$env:HOST="0.0.0.0"; node server.mjs`)

### Option 2: Standalone HTML Mode
Double-click `index.html` to open it directly in any browser.
- Works 100% offline with full interactive topology, port wiring matrix, blank-port editor, outage blast-radius simulator, and local `localStorage` persistence.
- Uses HTTP probe fallback because browsers cannot send raw ICMP ping packets directly.

## Running Automated Tests
```bash
node --test tests/*.test.mjs
```

## Configuration & Privacy
- `router1-sync.json`, `viewer-config.json`, and `network-config.json` are excluded via `.gitignore` so credentials, viewer share tokens, and local hardware MAC addresses are never committed.
- Copy [`router1-sync.example.json`](./router1-sync.example.json) to `router1-sync.json` locally and set your own router credentials if using Router 1 live client sync.
