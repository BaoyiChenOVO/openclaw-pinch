# CCA

**A full-stack personal AI companion for [OpenClaw](https://github.com/openclaw/openclaw) (Android + Web + Local Hub), built for Chinese daily-life workflows.**

English | [中文](README.md)

> Personal open-source project iterated on a best-effort basis. Issues and PRs are welcome; no guaranteed support SLA is provided.

---

## Highlights

- **Android Accessibility Phone-Order Agent (Native Apps / Delivery Fast Path / WeChat Mini Programs)**
  - Automatically routes **Brand App → Delivery App search deep link (Meituan / Ele.me) → WeChat Mini Program**, covering Luckin, Meituan, Ele.me, Heytea, Starbucks, and more
  - Hub calls the vision model directly (stateless, tool-free) for fast step decisions, combining search tap + input + submit in one step where possible; top floating pill shows progress with one-tap stop
  - Filters IME and transient overlay windows to prevent false auto-cancel on keyboard popups; **dual-layer hard payment guardrail** (Android native + Hub server) stops at checkout so you review and pay manually
- **Native Android Sensing & Daily Ergonomics**
  - Extracts parcel pickup codes, locker/food-pickup codes, itineraries, and bills from SMS/notifications (OTP filtered by default on client and Hub)
  - Large-text lock-screen pinning for food/drink pickup codes; native alarms, timers, calendar R/W, foreground location (WGS-84 → GCJ-02), Share Sheet receiver, MediaSession controls, and Chinese app deep links
- **Proactive Care & Token Efficiency**
  - Morning weather & umbrella reminders, sudden rain alerts, bedtime nudges, evening uncollected-parcel summaries, hydration reminders, quiet hours, and automatic chat-mentioned reminder tracking
  - Separates static `system` rules from dynamic live context in chat requests to maximize Prompt Cache hits; pairs smoothly with OpenClaw `compaction` and `contextPruning`
  - One-shot background tasks (reminder extraction, SMS processing, briefings, phone agent) run with stateless session keys to prevent unbounded session growth
- **Live Cloud Browser Takeover (Secure VM) & Sentinel Approvals**
  - Runs muted managed Chromium via CDP with live mobile viewport streaming, touch click, scroll, text input, and hotkeys; hand login/CAPTCHA back to AI when ready
  - Centralizes high-risk actions and sensitive plugin permissions in one-tap Approvals
- **Sandboxed Mini-App Plugins (`window.cca` SDK) & Modular Local Hub**
  - AI-generated HTML mini-apps execute in `iframe` sandboxes with strict CSP, cross-plugin event bus, and instant SSE updates
  - Modular Node.js ES Modules Hub with Amap, QWeather (+ Open-Meteo fallback), Kuaidi100, Feishu, GitHub, RSS, Steam, universal link reader, and SHA-256 resumable APK self-updates

---

## Architecture

```mermaid
flowchart LR
    A["Android App (Capacitor + CcaBridge)"] <-->|"HTTPS / SSE / Polling"| H["CCA Hub (hub/server.mjs :18791)"]
    W["Web PWA (React 19 + Vite)"] <-->|"HTTPS / SSE"| H
    H <-->|"WebSocket / HTTP API"| O["OpenClaw Gateway (:18790)"]
    H <-->|"Direct Chat Completions"| V["Vision Model (Phone Agent Fast Path)"]
    H <-->|"CDP WebSocket"| B["Managed Chromium (:18801)"]
    H <-->|"Read/Write"| F["Workspace (~/.openclaw/workspace/cca)"]
    H <-->|"Optional"| C["Connectors (Amap / QWeather / Kuaidi100 / Feishu / RSS / GitHub / Steam)"]
```

---

## Privacy & Security

- **Self-hosted & local-first**: SMS, notifications, calendars, locations, and plugin data stay on your own CCA Hub (`127.0.0.1:18791` by default). Zero telemetry.
- **Dual-end OTP filtering**: Verification codes / OTP messages are filtered on both client and Hub.
- **Payment hard guardrail**: Phone-order accessibility stays dormant until explicitly triggered and hard-blocks cashier screens and payment taps.
- **Token auth & strict sandboxing**: All `/api/*` endpoints require the Gateway Bearer token (except HMAC-signed `/dl` links). Plugins run in `sandbox="allow-scripts"` iframes with `connect-src 'none'` CSP.

---

## Quick Start

### Prerequisites

- Node.js >= 22 (24 recommended)
- A running [OpenClaw Gateway](https://github.com/openclaw/openclaw) (default `http://127.0.0.1:18790`)
- Optional for local APK builds: JDK 21 + Android SDK

### 1. Clone & install

```bash
git clone https://github.com/BaoyiChenOVO/CCA.git
cd CCA
npm ci
```

### 2. Install the OpenClaw skill & optional example plugins

```bash
npm run setup:openclaw
# Or include example plugins (water-tracker, sms-assistant)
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

### 5. Get the Android APK (`app.cca.companion`)

- **Direct download**: Clean build in [`releases/CCA-debug.apk`](releases/CCA-debug.apk) (metadata in [`releases/latest.json`](releases/latest.json))
- **GitHub Actions**: Download `CCA-debug.apk` from `Actions -> CI`
- **Local build**: Run `npm run apk:debug` (outputs `dist-apk/CCA-debug.apk` and `dist-apk/latest.json`)

### 6. Remote access

Use a private mesh VPN such as [Tailscale](https://tailscale.com/) to reach your Gateway (`18790`) and Hub (`18791`), then enter the URLs and token in app settings. For private prefilled builds, copy `.env.example` to `.env.local` (gitignored).

---

## Environment Variables

See [`.env.example`](.env.example) for the full documented list (`CCA_HUB_PORT`, `CCA_ROOT`, `CCA_APK_DIR`, `CCA_PROACTIVE_INTERVAL_MS`, `CCA_VM_IDLE_MS`, `OPENCLAW_*`, `HTTPS_PROXY`/`HTTP_PROXY`, `VITE_DEFAULT_*`, `GRADLE_*`).

---

## License

Released under the [MIT License](LICENSE).
