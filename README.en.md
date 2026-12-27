<div align="center">
  <img src="public/icon.svg" width="84" height="84" alt="OpenClaw Pinch" />
  <h1>OpenClaw Pinch</h1>
  <p>An Android companion and local hub for <a href="https://github.com/openclaw/openclaw">OpenClaw</a>, built around Chinese daily-life apps.</p>
  <p>
    <a href="https://github.com/BaoyiChenOVO/openclaw-pinch/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/BaoyiChenOVO/openclaw-pinch/ci.yml?branch=main&style=flat-square&label=CI" alt="CI" /></a>
    <a href="https://github.com/BaoyiChenOVO/openclaw-pinch/releases/latest"><img src="https://img.shields.io/github/v/release/BaoyiChenOVO/openclaw-pinch?style=flat-square&label=release" alt="Release" /></a>
    <img src="https://img.shields.io/badge/Node.js-%3E%3D22-339933?style=flat-square" alt="Node.js 22+" />
    <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue?style=flat-square" alt="MIT License" /></a>
  </p>
  <p>
    <a href="README.md">中文</a> | <strong>English</strong>
    &nbsp;·&nbsp;
    <a href="#what-it-does">Features</a> ·
    <a href="#privacy-and-limits">Privacy</a> ·
    <a href="#quick-start">Quick Start</a> ·
    <a href="#architecture">Architecture</a> ·
    <a href="#environment-variables">Config</a>
  </p>
</div>

---

I run OpenClaw on my computer, but doing everyday phone things in China — ordering a coffee, grabbing a parcel pickup code, checking a train ticket, or logging into a webpage from my phone — wasn't great with a generic client. So I built this **Android app + web UI + local Node.js hub** for myself. Everything stays on your hardware, with no cloud account and no telemetry.

The Android app handles accessibility actions, SMS/notification parsing, lock-screen pickup reminders, and the share sheet. The web UI is React 19 + Vite. The local Hub talks to the OpenClaw Gateway, syncs MCP servers, runs direct vision steps for phone actions, and manages headless Chromium.

## What It Does

### On-device Android actions

Tap an action card from chat and let Android's AccessibilityService walk through the app for you (coffee, food delivery, errands, tickets):

- **App routing**: tries the brand app first, then Meituan / Ele.me / Taobao Flash, then the WeChat Mini Program. Ships with package mappings for Luckin, Meituan, Ele.me, Taobao Flash, JD Now, Pinduoduo, Starbucks, Heytea, McDonald's, KFC, Mixue, Cotti, Nayuki, ChaPanda, Guming, CHAGEE, DiDi, Amap, T3, Caocao, Ctrip, 12306, Dianping, and Fliggy.
- **Fast path & touch shield**: the Hub calls the vision model directly (stateless, no tools) and batches multi-tap option pickers where possible. A floating pill and full-screen accessibility touch shield stay on top while it runs (no extra overlay permission needed) with a one-tap takeover button.
- **Stops before committing**: ignores IME and system jump dialogs so it doesn't cancel itself. Both the Android side and the Hub block payment apps, cashier screens, password/biometric prompts, payment buttons, ride-confirm buttons, and irreversible actions (buy, book, send, delete, close account), handing control back to you to finish.
- Includes an offline decision simulator at [`scripts/sim-phone-agent.mjs`](scripts/sim-phone-agent.mjs) so you can tweak prompts and guardrails without picking up a phone.

### Native MCP sync for Chinese daily services

Add your own API keys or tokens under Connectors in the app, and the Hub writes managed `cca-*` MCP entries straight into `~/.openclaw/openclaw.json` with a one-click connection test. Anything unconfigured falls back to deep links or accessibility actions:

| Connector | Server Name | Auth / Notes |
| --- | --- | --- |
| Amap Ride | `cca-amap-ride` | Query key (can reuse your Amap Map key); estimates, hail, status |
| DiDi | `cca-didi-ride` | Query key; estimates, dispatch, driver tracking |
| Luckin Coffee | `cca-luckin` | Bearer token; stores, menus, draft orders, pickup codes |
| McDonald's China | `cca-mcd` | Bearer token; stores, coupons, nutrition, delivery & pickup |
| 12306 Trains | `cca-12306` | No key needed (`npx -y 12306-mcp` or custom HTTP endpoint) |
| VariFlight | `cca-variflight` | `X-API-Key`; flight status, delays, gates, airport weather |
| Fliggy Travel | `cca-fliggy` | Bearer token; flights, hotels, trains |
| Kuaidi100 MCP | `cca-kuaidi100` | Query key (toggle via `mcpEnabled`); rates & ETA |

### SMS, pickup codes & everyday utilities

- **SMS & notification parsing**: pulls parcel pickup codes, tracking numbers, food-pickup codes, itineraries, and bills out of messages. Food/drink pickup codes can be pinned as large text on the lock screen.
- **Reminders & plans**: schedules, plans ([`hub/lib/plans.mjs`](hub/lib/plans.mjs), `plans.json`), and tracking numbers mentioned in chat turn into cards (`plan_add` / `plan_complete` / `pickup_add`) synced over SSE.
- **Android hooks**: local calendar R/W, native alarms/timers, foreground location (WGS-84 → GCJ-02), Share Sheet target, NetEase Cloud Music `MediaSession` controls, and domestic app deep links.
- **Scheduled nudges**: morning weather & umbrella check, QWeather 2-hour minutely rain alerts (falls back to Open-Meteo), evening uncollected parcels, hydration, bedtime, and quiet hours.
- **Keeping token usage flat**: chat requests split static instructions from dynamic context so Prompt Cache hits stay high. Paired with OpenClaw's `compaction` / `contextPruning`, background reminder extraction, SMS parsing, briefings, and phone-agent steps all run as stateless isolated calls.

### Cloud browser takeover & approvals

- Managed Chromium runs muted via CDP on your machine. You can watch it live from your phone, tap, scroll, type, and send keys. When you hit a login wall or CAPTCHA, finish it yourself and tap to hand the session back to the AI.
- Sensitive actions and plugin permissions (`deeplink`, `calendar.*`, `inbox.read`, `alarm`, `tasks`, `plugins.bridge`) go through the Approvals screen.

### Small tools built in chat

Ask for a personal mini-app (water tracker, pickup code board, etc.) and the AI writes a single HTML file that lives under "More". It runs inside a strict CSP `iframe` (`sandbox="allow-scripts"`, `connect-src 'none'`), using the `window.cca` SDK for synced storage, events, and live reloads.

The Hub also ships connectors for Amap, QWeather, Kuaidi100, Feishu, GitHub, RSS/RSSHub, Steam, a generic link reader, and SHA-256 verified resumable APK self-updates.

## Privacy and Limits

- **Local-first**: SMS, notifications, calendars, locations, plans, and plugin data only go to your own Hub (binds to `127.0.0.1:18791` by default). Zero telemetry.
- **OTP & WeChat kept local**: verification codes are filtered on both client and Hub; WeChat notifications stay on-device and are never sent to an LLM.
- **Never pays for you**: accessibility stays idle until you tap a card, and both Android and the Hub block payment screens, ride confirmations, and irreversible buttons.
- **Auth & sandboxing**: every `/api/*` route requires the Gateway Bearer token (except HMAC-signed `/dl` APK links). Mini-apps run in offline CSP iframes.

## Quick Start

### Requirements

- Node.js >= 22 (24 recommended)
- A running [OpenClaw Gateway](https://github.com/openclaw/openclaw) (default `http://127.0.0.1:18790`)
- Optional, only for local APK builds: JDK 21 + Android SDK

### 1. Clone & install

```bash
git clone https://github.com/BaoyiChenOVO/openclaw-pinch.git
cd openclaw-pinch
npm ci
```

### 2. Install the skill (and optional example plugins)

```bash
npm run setup:openclaw
# Include example plugins (water-tracker, sms-assistant)
npm run setup:openclaw -- --with-examples
```

### 3. Start the Hub

```bash
cp .env.example .env
npm run hub
```

The Hub listens on `http://127.0.0.1:18791` and reads `gateway.auth.token` from `~/.openclaw/openclaw.json` automatically.

### 4. Verify & preview web UI

```bash
npm run typecheck && npm run build && npm test
npm run dev
```

Run `node scripts/sim-phone-agent.mjs` to test phone-agent decisions offline.

### 5. Get the Android APK (`app.cca.companion`)

- **GitHub Releases**: download `CCA-debug.apk` from [Releases](https://github.com/BaoyiChenOVO/openclaw-pinch/releases/latest)
- **In-repo build**: [`releases/CCA-debug.apk`](releases/CCA-debug.apk) (metadata in [`releases/latest.json`](releases/latest.json))
- **Build locally**: `npm run apk:debug` outputs to `dist-apk/CCA-debug.apk` and `dist-apk/latest.json`

### 6. Remote access

Put your host and phone on [Tailscale](https://tailscale.com/) (or another private VPN) to reach ports `18790` and `18791`, then enter the URLs and token in app settings. For a private prefilled build, copy `.env.example` to `.env.local` (gitignored).

## Architecture

```mermaid
flowchart LR
    A["Android App (Capacitor + CcaBridge)"] <-->|"HTTPS / SSE / Polling"| H["OpenClaw Pinch Hub (hub/server.mjs :18791)"]
    W["Web PWA (React 19 + Vite)"] <-->|"HTTPS / SSE"| H
    H <-->|"WebSocket / HTTP API"| O["OpenClaw Gateway (:18790)"]
    H <-->|"MCP Sync (cca-*)"| M["~/.openclaw/openclaw.json"]
    H <-->|"Direct Chat Completions"| V["Vision Model (Phone Agent)"]
    H <-->|"CDP WebSocket"| B["Managed Chromium (:18801)"]
    H <-->|"Read / Write"| F["Workspace (~/.openclaw/workspace/cca)"]
    H <-->|"Optional"| C["Connectors (Amap / QWeather / Kuaidi100 / Feishu / RSS / GitHub / Steam)"]
```

## Environment Variables

See [`.env.example`](.env.example) for the full list (`CCA_HUB_PORT`, `CCA_ROOT`, `CCA_APK_DIR`, `CCA_PROACTIVE_INTERVAL_MS`, `CCA_VM_IDLE_MS`, `OPENCLAW_*`, `HTTPS_PROXY`/`HTTP_PROXY`, `VITE_DEFAULT_*`, `GRADLE_*`).

> Internal identifiers (`app.cca.companion`, `window.cca`, `CCA_*`, `~/.openclaw/workspace/cca`, and `cca-*` MCP prefixes) stay as `cca` so existing installs, accessibility grants, and mini-apps keep working across upgrades.

---

Unofficial personal open-source project for OpenClaw, updated as I use it. Issues and PRs are welcome; no support SLA.

[MIT License](LICENSE)
