# CCA

**A full-stack personal AI companion for [OpenClaw](https://github.com/openclaw/openclaw) (Android + Web + Local Hub), thoughtfully crafted for Chinese daily life workflows.**

English | [中文](README.md)

> **Maintenance note**: This is a personal open-source project maintained on a best-effort basis according to daily use. Issues and PRs are welcome; no guaranteed support SLA is provided.

---

## Highlights

- **Native Android sensing & daily-life ergonomics**
  - Extracts parcel pickup codes, locker/food-pickup codes, travel itineraries, and bills from SMS/notifications (OTP filtered by default)
  - Large-text lock-screen notification pinning for food/drink pickup codes
  - Native alarms, timers, calendar R/W, foreground location (**WGS-84 → GCJ-02** conversion), Android Share Sheet receiver, MediaSession controls, and deep links for major Chinese apps
- **Android Accessibility Phone-Order Agent (Native Apps & WeChat Mini Programs)**
  - Uses Android `AccessibilityService` + vision decisions to pick stores, items, and specs inside native apps (Luckin, Meituan, Ele.me, Heytea, Starbucks, etc.) with automatic WeChat Mini Program fallback
  - Never auto-runs: starts only after an explicit tap on the chat action card, shows a top floating pill with one-tap stop control, and auto-yields if the user switches away
  - **Dual-layer hard payment guardrail** (Android native + Hub server): blocks cashier screens and payment buttons, stopping at checkout so you review and pay personally
- **Proactive Care Engine**
  - Morning weather & umbrella reminders, sudden rain alerts, bedtime nudges, evening uncollected-parcel summaries, hydration reminders, and quiet hours
  - Automatically tracks dates/deadlines mentioned casually in chat
- **Live Cloud Browser Takeover (Secure VM)**
  - Runs a muted managed Chromium instance over CDP on your host; stream the viewport directly on your phone with touch click, scroll, text input, and hotkeys
  - Take over login/CAPTCHA screens manually on mobile, then hand the authenticated session back to CCA
- **Sentinel Approvals**
  - High-risk actions and sensitive plugin permissions are routed to the Approvals tab for explicit one-tap allow/deny
- **Sandboxed Mini-App Plugin Runtime (`window.cca` SDK)**
  - AI-generated HTML tools run inside `iframe` sandboxes with strict CSP, granular permissions, cross-plugin event bus, Hub-synced storage, and instant SSE updates
- **Modular Local Hub & Connectors**
  - Clean Node.js ES Modules (`hub/lib/`, `hub/connectors/`, `hub/routes/`)
  - Built-in connectors for Amap, QWeather (+ Open-Meteo fallback), Kuaidi100, Feishu, GitHub, RSS, Steam, and a universal link reader
  - SHA-256 verified, range-resumable APK self-updates

---

## Architecture

```mermaid
flowchart LR
    A["Android App (Capacitor + CcaBridge)"] <-->|"HTTPS / SSE / Polling"| H["CCA Hub (hub/server.mjs :18791)"]
    W["Web PWA (React 19 + Vite)"] <-->|"HTTPS / SSE"| H
    H <-->|"WebSocket / HTTP API"| O["OpenClaw Gateway (:18790)"]
    H <-->|"CDP WebSocket"| B["Managed Chromium (:18801)"]
    H <-->|"Read/Write"| F["Workspace (~/.openclaw/workspace/cca)"]
    H <-->|"Optional"| C["Connectors (Amap / QWeather / Kuaidi100 / Feishu / RSS / GitHub / Steam)"]
```

---

## Privacy & Security

- **Self-hosted & local-first**: All SMS, notifications, calendars, locations, and plugin data stay on your own CCA Hub (`127.0.0.1:18791` by default). Zero telemetry.
- **OTP filtering by default**: Verification codes / OTP messages are filtered on both client and Hub.
- **Phone-order payment guardrail**: The accessibility agent stays dormant unless explicitly triggered, and native code hard-blocks cashier screens and payment taps so orders are never paid automatically.
- **Token-protected API**: Every `/api/*` endpoint requires the OpenClaw Gateway Bearer token (except HMAC-signed `/dl` APK links).
- **Strict plugin sandbox**: Mini-plugins execute in `sandbox="allow-scripts"` iframes with `connect-src 'none'` CSP.

---

## Quick Start

### Prerequisites

- Node.js >= 22 (24 recommended for native WebSocket)
- A running [OpenClaw Gateway](https://github.com/openclaw/openclaw) (default `http://127.0.0.1:18790`)
- Optional for local APK builds: JDK 21 + Android SDK

### 1. Install dependencies

```bash
git clone https://github.com/BaoyiChenOVO/cca.git
cd cca
npm ci
```

### 2. Install the OpenClaw skill & example plugins

```bash
npm run setup:openclaw
# Or also install example plugins (water-tracker, sms-assistant)
npm run setup:openclaw -- --with-examples
```

### 3. Start CCA Hub

```bash
cp .env.example .env
npm run hub
```

The Hub reads `gateway.auth.token` from `~/.openclaw/openclaw.json` automatically.

### 4. Verify & run web preview

```bash
npm run typecheck && npm run build && npm test
npm run dev
```

### 5. Build or download the Android APK (`app.cca.companion`)

- **GitHub Actions (recommended)**: Open `Actions -> CI` and download the `CCA-debug.apk` artifact.
- **Local build**:
  ```bash
  npm run apk:debug
  ```
  Outputs `dist-apk/CCA-debug.apk` and `dist-apk/latest.json`.

### 6. Configure remote access

Use a private mesh VPN such as [Tailscale](https://tailscale.com/) to reach your Gateway (`18790`) and Hub (`18791`), then enter the URLs and token in the app settings.

For private prefilled builds, copy `.env.example` to `.env.local` (gitignored) and set `VITE_DEFAULT_BASE_URL`, `VITE_DEFAULT_HUB_URL`, and `VITE_DEFAULT_TOKEN`.

---

## Environment Variables

See [`.env.example`](.env.example) for the complete documented list (`CCA_HUB_PORT`, `CCA_ROOT`, `CCA_APK_DIR`, `CCA_PROACTIVE_INTERVAL_MS`, `OPENCLAW_*`, `HTTPS_PROXY`/`HTTP_PROXY`, `VITE_DEFAULT_*`, `GRADLE_*`).

---

## License

Released under the [MIT License](LICENSE).
