<div align="center">
  <img src="public/icon.svg" width="88" height="88" alt="OpenClaw Pinch" />
  <h1>OpenClaw Pinch</h1>
  <p><strong>A full-stack personal AI companion for <a href="https://github.com/openclaw/openclaw">OpenClaw</a> (Android + Web + Local Hub), built for Chinese daily-life workflows.</strong></p>
  <p>Android Phone-Use Agent · 8 Native Life MCP Integrations · SMS Pickup Sensing · Sandboxed Mini-Apps · Self-Hosted</p>
  <p>
    <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-blue.svg" alt="MIT License" /></a>
    <img src="https://img.shields.io/badge/Node.js-%3E%3D22-339933.svg" alt="Node.js 22+" />
    <img src="https://img.shields.io/badge/Android-Capacitor%207-3DDC84.svg" alt="Android Capacitor 7" />
    <img src="https://img.shields.io/badge/Ecosystem-OpenClaw%20Companion-2684FF.svg" alt="OpenClaw Companion" />
  </p>
  <p><a href="README.md">中文</a> | <strong>English</strong></p>
</div>

---

## What It Does

| Workflow | Experience |
| --- | --- |
| **Coffee & food delivery** | Native MCP direct ordering for Luckin & McDonald's; Android Accessibility agent routes **Brand App → Delivery / Taobao Flash → WeChat Mini Program** with a **dual-layer hard payment guardrail** so you always pay manually |
| **Ride-hailing, flights & trains** | In-app visual setup and automatic sync for Amap Ride, DiDi, 12306 (keyless), VariFlight, and Fliggy MCP servers; falls back seamlessly to deep links or on-device automation |
| **Parcels & pickup codes** | Parses parcel pickup codes, tracking numbers, food-pickup codes, itineraries, and bills from SMS/notifications (dual-end OTP filtering; WeChat kept local), with large-text lock-screen pinning |
| **Reminders, plans & proactive care** | Automatically extracts chat-mentioned schedules, plans (`plans.json`), and shipments with SSE sync; morning weather/umbrella nudges, minutely rain alerts, and evening uncollected-parcel summaries |
| **Live cloud browser takeover** | Muted managed Chromium via CDP with live mobile streaming and touch controls; finish login or CAPTCHA yourself and hand the session straight back to the AI |
| **Chat-built sandboxed mini-apps** | Ask for a personal tool and run the generated HTML mini-app in a strict CSP `iframe` (`window.cca` SDK) with cross-plugin events and instant SSE updates |

---

## Highlights

### 1. Android Accessibility Phone-Order & General Phone-Use Agent
- Supports both `phone_order` (coffee/food ordering) and `phone_task` (tickets, hotels, shopping, errands) action cards
- Automatically routes **Brand App → Meituan / Ele.me / Taobao Flash deep link → WeChat Mini Program**, covering Luckin, Meituan, Ele.me, Taobao Flash, JD Now, Pinduoduo, Starbucks, Heytea, McDonald's, KFC, Mixue, Cotti, Nayuki, ChaPanda, Guming, CHAGEE, DiDi, Amap, T3, Caocao, Ctrip, 12306, Dianping, and Fliggy
- **Low-latency fast path**: Hub calls the vision model directly (stateless, tool-free), supports `batch` multi-tap actions for option pickers, and includes an offline decision simulator in [`scripts/sim-phone-agent.mjs`](scripts/sim-phone-agent.mjs)
- **Anti-accidental-touch shield & one-tap takeover**: Renders a floating status pill and full-screen touch shield via `TYPE_ACCESSIBILITY_OVERLAY` (no extra `SYSTEM_ALERT_WINDOW` permission needed) with an instant takeover button
- **Dual-layer hard safety guardrails** (Android native + Hub server):
  - Filters IME and system jump/permission dialogs to avoid false cancellations
  - Hard-blocks payment apps/cashier screens, password/biometric prompts, and payment buttons
  - Hard-blocks ride-confirm buttons and general sensitive actions (buy/book/send/delete/close account), handing control back to you before confirmation or checkout

### 2. Native Chinese Daily-Life MCP Sync (`hub/lib/mcp-sync.mjs`)
Configure credentials visually in the app and let the Hub sync managed `cca-*` MCP servers straight into `~/.openclaw/openclaw.json` with one-click connectivity checks (falls back to deep links or on-device automation when unconfigured):

| Connector | Server Name | Auth / Notes |
| --- | --- | --- |
| **Amap Ride** | `cca-amap-ride` | Query key (can reuse your Amap Map key); fare estimate, hail, track |
| **DiDi** | `cca-didi-ride` | Query key; estimate, dispatch, live driver tracking |
| **Luckin Coffee** | `cca-luckin` | Bearer token; stores, menus, draft orders, pickup codes |
| **McDonald's China** | `cca-mcd` | Bearer token; stores, coupons, nutrition, delivery & pickup |
| **12306 Trains** | `cca-12306` | Keyless (`npx -y 12306-mcp` or custom Streamable HTTP) |
| **VariFlight** | `cca-variflight` | `X-API-Key`; live flight status, delays, gates, airport weather |
| **Fliggy Travel** | `cca-fliggy` | Bearer token; flights, hotels, trains, itinerary search |
| **Kuaidi100 MCP** | `cca-kuaidi100` | Query key (toggleable `mcpEnabled`); rates & ETA alongside full tracking |

### 3. Native Android Sensing & Daily Ergonomics
- Extracts parcel pickup codes, tracking numbers, locker/food-pickup codes, itineraries, and bills from SMS/notifications (**OTP filtered by default on client and Hub**; WeChat notifications stay local and are never sent to LLMs)
- Large-text lock-screen pinning for food/drink pickup codes; native alarms, timers, calendar R/W, foreground location (WGS-84 → GCJ-02), Share Sheet receiver, NetEase Cloud Music `MediaSession` floating controls, and Chinese app deep links

### 4. Proactive Care, Plans & Token Efficiency
- Morning weather & umbrella reminders, QWeather 2-hour minutely rain alerts (+ Open-Meteo fallback), bedtime nudges, evening uncollected-parcel summaries, hydration reminders, quiet hours, and morning/evening briefings
- Dedicated **Plans** module ([`hub/lib/plans.mjs`](hub/lib/plans.mjs)) with `plan_add` / `plan_complete` / `pickup_add` action cards and automatic extraction of chat-mentioned schedules, plans, and shipments over SSE
- Separates static `system` rules from dynamic live context in chat requests to maximize Prompt Cache hits; pairs with OpenClaw `compaction` / `contextPruning` and stateless isolated background calls to keep long-session token growth flat

### 5. Live Cloud Browser Takeover (Secure VM) & Sentinel Approvals
- Runs muted managed Chromium via CDP (`--mute-audio`) with live mobile viewport streaming, touch click, scroll, text input, hotkeys, and one-tap handoff after manual login or CAPTCHA
- Centralizes high-risk actions and sensitive plugin permissions (`deeplink`, `calendar.*`, `inbox.read`, `alarm`, `tasks`, `plugins.bridge`) in one-tap Approvals

### 6. Sandboxed Mini-App Plugins (`window.cca` SDK) & Modular Local Hub
- AI-generated HTML mini-apps execute in `sandbox="allow-scripts"` iframes with `connect-src 'none'` CSP
- Supports event `subscriptions`, `dataSchema`-guided updates, cross-plugin event bus, and SSE hot reload
- Modular Node.js ES Modules Hub with Amap, QWeather, Kuaidi100, Feishu, GitHub, RSS/RSSHub, Steam, universal link reader, and SHA-256 resumable APK self-updates

---

## Architecture

```mermaid
flowchart LR
    A["Android App (Capacitor + CcaBridge)"] <-->|"HTTPS / SSE / Polling"| H["OpenClaw Pinch Hub (hub/server.mjs :18791)"]
    W["Web PWA (React 19 + Vite)"] <-->|"HTTPS / SSE"| H
    H <-->|"WebSocket / HTTP API"| O["OpenClaw Gateway (:18790)"]
    H <-->|"MCP Sync (cca-*)"| M["~/.openclaw/openclaw.json"]
    H <-->|"Direct Chat Completions"| V["Vision Model (Phone Agent Fast Path)"]
    H <-->|"CDP WebSocket"| B["Managed Chromium (:18801)"]
    H <-->|"Read / Write"| F["Workspace (~/.openclaw/workspace/cca)"]
    H <-->|"Optional"| C["Connectors (Amap / QWeather / Kuaidi100 / Feishu / RSS / GitHub / Steam)"]
```

---

## Privacy & Security

- **Self-hosted & local-first**: SMS, notifications, calendars, locations, plans, and plugin data stay on your own Hub (`127.0.0.1:18791` by default). Zero telemetry.
- **Dual-end OTP filtering & WeChat isolation**: Verification codes are filtered on both client and Hub; WeChat messages stay local by default and are not forwarded to LLMs.
- **Hard action guardrails**: Accessibility automation stays dormant until explicitly triggered and hard-blocks cashier screens, payment taps, ride-dispatch confirmations, and sensitive irreversible actions.
- **Token auth & strict sandboxing**: All `/api/*` endpoints require the Gateway Bearer token (except HMAC-signed `/dl` links). Plugins run in strict `connect-src 'none'` CSP iframes.

---

## Quick Start

### Prerequisites

- Node.js >= 22 (24 recommended)
- A running [OpenClaw Gateway](https://github.com/openclaw/openclaw) (default `http://127.0.0.1:18790`)
- Optional for local APK builds: JDK 21 + Android SDK

### 1. Clone & install

```bash
git clone https://github.com/BaoyiChenOVO/openclaw-pinch.git
cd openclaw-pinch
npm ci
```

### 2. Install the OpenClaw skill & optional example plugins

```bash
npm run setup:openclaw
# Or include example plugins (water-tracker, sms-assistant)
npm run setup:openclaw -- --with-examples
```

### 3. Start the Hub

```bash
cp .env.example .env
npm run hub
```

The Hub listens on `http://127.0.0.1:18791` and automatically reads `gateway.auth.token` from `~/.openclaw/openclaw.json`.

### 4. Verify & run web preview

```bash
npm run typecheck && npm run build && npm test
npm run dev
```

To run the offline phone-order decision simulator: `node scripts/sim-phone-agent.mjs`.

### 5. Get the Android APK (`app.cca.companion`)

- **Direct download**: Clean build in [`releases/CCA-debug.apk`](releases/CCA-debug.apk) (metadata in [`releases/latest.json`](releases/latest.json))
- **GitHub Actions**: Download `CCA-debug-apk` from `Actions -> CI`
- **Local build**: Run `npm run apk:debug` (outputs `dist-apk/CCA-debug.apk` and `dist-apk/latest.json`)

### 6. Remote access

Use a private mesh VPN such as [Tailscale](https://tailscale.com/) to reach your Gateway (`18790`) and Hub (`18791`), then enter the URLs and token in app settings. For private prefilled builds, copy `.env.example` to `.env.local` (gitignored).

---

## Environment Variables

See [`.env.example`](.env.example) for the full documented list (`CCA_HUB_PORT`, `CCA_ROOT`, `CCA_APK_DIR`, `CCA_PROACTIVE_INTERVAL_MS`, `CCA_VM_IDLE_MS`, `OPENCLAW_*`, `HTTPS_PROXY`/`HTTP_PROXY`, `VITE_DEFAULT_*`, `GRADLE_*`).

> **Backward compatibility**: Internal identifiers (`app.cca.companion`, `window.cca`, `CCA_*` env vars, `~/.openclaw/workspace/cca`, and `cca-*` MCP server prefixes) intentionally remain `cca` so existing installs, accessibility grants, and mini-app plugins upgrade cleanly.

---

## Maintenance & License

This is an unofficial, community-maintained personal open-source companion for OpenClaw, iterated on a best-effort basis. Issues and PRs are welcome; no guaranteed support SLA is provided.

Released under the [MIT License](LICENSE).
