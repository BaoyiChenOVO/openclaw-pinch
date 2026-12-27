<div align="center">
  <img src="public/icon.svg" width="84" height="84" alt="OpenClaw Pinch" />
  <h1>OpenClaw Pinch（小钳子）</h1>
  <p>给 <a href="https://github.com/openclaw/openclaw">OpenClaw</a> 做的安卓随身端，补齐国内日常用手机的那些事。</p>
  <p>
    <a href="https://github.com/BaoyiChenOVO/openclaw-pinch/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/BaoyiChenOVO/openclaw-pinch/ci.yml?branch=main&style=flat-square&label=CI" alt="CI" /></a>
    <a href="https://github.com/BaoyiChenOVO/openclaw-pinch/releases/latest"><img src="https://img.shields.io/github/v/release/BaoyiChenOVO/openclaw-pinch?style=flat-square&label=release" alt="Release" /></a>
    <img src="https://img.shields.io/badge/Node.js-%3E%3D22-339933?style=flat-square" alt="Node.js 22+" />
    <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue?style=flat-square" alt="MIT License" /></a>
  </p>
  <p>
    <strong>中文</strong> | <a href="README.en.md">English</a>
    &nbsp;·&nbsp;
    <a href="#它能干什么">功能</a> ·
    <a href="#隐私与边界">隐私与边界</a> ·
    <a href="#快速开始">快速开始</a> ·
    <a href="#架构">架构</a> ·
    <a href="#环境变量">环境变量</a>
  </p>
</div>

---

平时我在电脑上跑着 OpenClaw，但出门在外想点杯瑞幸、看一眼快递取件码、查个高铁余票，或者在手机上接管一下需要登录的网页，官方客户端还是不太顺手。所以自己搭了一套 **Android App + Web 端 + 本地 Hub**，数据全留在自己机器上，没有云端账号，也不上报遥测。

三个部分各自干一件事：安卓端负责无障碍操作、读短信/通知、锁屏大字提醒和系统分享；Web 端是 React 写的轻量前端；本地 Node.js Hub 负责连 OpenClaw Gateway、同步 MCP、跑视觉决策和托管浏览器。

## 它能干什么

### 替你操作手机

想点咖啡、外卖，或者买药、查票，可以在对话里点一下卡片，让安卓无障碍服务照着你的要求走：

- **自动选路**：优先打开品牌 App，没有就跳美团 / 饿了么 / 淘宝闪购，再不行走微信小程序。目前配好了瑞幸、美团、美团外卖、饿了么、淘宝闪购、京东秒送、拼多多、星巴克、喜茶、麦当劳、肯德基、蜜雪冰城、库迪、奈雪、茶百道、古茗、霸王茶姬、沪上阿姨、一点点、必胜客、汉堡王、塔斯汀、滴滴、高德、T3、曹操、携程、12306、大众点评、飞猪这些常用包名。
- **速度与交互**：Hub 直接调视觉模型做单步决策（不挂工具、不带历史包袱），规格弹窗会尽量合并成 `batch` 连点。跑的时候顶部有状态条，整个屏幕会盖一层无障碍防误触遮罩（不需要另外开悬浮窗权限），随时点「我要接管」就能停下。
- **停在关键一步**：自动跳过输入法和系统跳转弹窗避免误取消；在安卓端和 Hub 端各拦了一层，碰到收银台、支付 App、支付密码/生物验证、付款按钮、网约车确认叫车，以及立即购买/确认预订/确认发送/删除/注销这类按钮，都会直接停住交给你亲自点。
- 仓库里附了一个离线模拟脚本 [`scripts/sim-phone-agent.mjs`](scripts/sim-phone-agent.mjs)，改提示词或拦截规则时不用每次掏手机测。

### 直接连常用国内服务（MCP）

如果你不想让 AI 去点屏幕，在 App「连接器」里填好自己的 Key 或 Token，Hub 会把托管的 MCP 服务（`cca-*` 前缀）自动写进 `~/.openclaw/openclaw.json`，还带一键连通测试；没配的项会自动退回拉起 App 或走无障碍操作：

| 连接器 | 服务名 | 鉴权 / 说明 |
| --- | --- | --- |
| 高德打车 | `cca-amap-ride` | Query Key（可直接复用高德地图 Key），估价、叫车、查单 |
| 滴滴出行 | `cca-didi-ride` | Query Key，特快/快车/专车估价、发单与看司机位置 |
| 瑞幸咖啡 | `cca-luckin` | Bearer Token，查门店、菜单、选规格草稿单与取餐码 |
| 麦当劳中国 | `cca-mcd` | Bearer Token，查门店、领券、热量、麦乐送与到店取餐 |
| 12306 火车票 | `cca-12306` | 免账号免 Key（`npx -y 12306-mcp` 或填自定义 HTTP 地址） |
| 飞常准航班 | `cca-variflight` | `X-API-Key`，航班动态、延误、登机口、机场天气 |
| 飞猪旅行 | `cca-fliggy` | Bearer Token，机票、酒店、火车票检索 |
| 快递 100 MCP | `cca-kuaidi100` | Query Key（可用 `mcpEnabled` 开关），查运费和时效 |

### 接住短信、取餐码和日常琐事

- **短信与通知解析**：自动把快递取件码、运单号、外卖柜/餐饮取餐码、行程和账单挑出来，取餐码可以大字置顶在锁屏上。
- **随手记日程和计划**：聊天里随口提的截止时间、打算做的事（[`hub/lib/plans.mjs`](hub/lib/plans.mjs)，`plans.json`）或者单号，会自动提出来变成卡片（`plan_add` / `plan_complete` / `pickup_add`），通过 SSE 同步到各端。
- **安卓日常小细节**：本机日历读写、闹钟和倒计时、前台定位（WGS-84 自动转 GCJ-02 纠偏）、系统「分享 → 小钳子」、网易云 `MediaSession` 悬浮播放条和切歌、常用国内 App DeepLink。
- **定时提醒**：早上天气带伞、和风天气 2 小时分钟级降雨（没配 Key 会用 Open-Meteo 兜底）、晚间未取快递、喝水护眼、早睡与免打扰时段。
- **控制 Token 开销**：主对话把固定规则和实时动态上下文拆开，方便命中 Prompt Cache；配合 OpenClaw 的 `compaction` / `contextPruning`，后台的提醒提取、短信处理、简报和代点单全都走独立无状态会话，避免长对话越滚越贵。

### 手机接管云端浏览器 & 审批

- 托管 Chromium 通过 CDP 静音跑在电脑上，手机端能实时看画面，也能直接点、滑、打字和按快捷键。碰到登录页或滑块验证码，你在手机上过完点「我已登录，交回小钳子继续」就行。
- 敏感操作和插件权限（`deeplink`、`calendar.*`、`inbox.read`、`alarm`、`tasks`、`plugins.bridge`）都会汇总到「审批」页，点一下允许或拒绝。

### 对话里顺手做个小工具

在对话里让 AI 写个单文件 HTML 小工具（比如喝水打卡、取件码汇总），它会挂在「更多」里，跑在禁止外网连接的 `iframe` 沙箱中（`sandbox="allow-scripts"`、`connect-src 'none'`），通过 `window.cca` SDK 读写同步数据、订阅事件并热更新。

Hub 另外内置了高德地图、和风天气、快递 100、飞书、GitHub、RSS / RSSHub、Steam、通用链接阅读器，以及带 SHA-256 校验和断点续传的 APK 自更新。

## 隐私与边界

- **本地自托管**：短信、通知、日历、定位、计划和插件数据只发给你自己跑的 Hub（默认只监听 `127.0.0.1:18791`），无统计上报。
- **验证码与微信隔离**：客户端和 Hub 两端默认过滤 OTP 验证码短信；微信通知默认只留在本地处理，不送给大模型。
- **不会乱点付款**：无障碍服务平时不动作，只有你主动点卡片才开始；原生和服务端双重拦截收银台、付款、叫车确认与不可逆操作。
- **鉴权与沙箱**：除了带 HMAC 短签名的 `/dl` APK 下载链接，所有 `/api/*` 都要带 Gateway Bearer Token；微插件跑在严格 CSP 沙箱里。

## 快速开始

### 需要准备

- Node.js >= 22（推荐 24）
- 正在运行的 [OpenClaw Gateway](https://github.com/openclaw/openclaw)（默认 `http://127.0.0.1:18790`）
- （自己编 APK 才需要）JDK 21 + Android SDK

### 1. 拉代码并装依赖

```bash
git clone https://github.com/BaoyiChenOVO/openclaw-pinch.git
cd openclaw-pinch
npm ci
```

### 2. 装配套技能（可选带上示例插件）

```bash
npm run setup:openclaw
# 连示例插件（water-tracker、sms-assistant）一起装
npm run setup:openclaw -- --with-examples
```

### 3. 启动 Hub

```bash
cp .env.example .env
npm run hub
```

Hub 默认监听 `http://127.0.0.1:18791`，会自动读取 `~/.openclaw/openclaw.json` 里的 `gateway.auth.token`。

### 4. 检查和 Web 预览

```bash
npm run typecheck && npm run build && npm test
npm run dev
```

想在命令行离线测代点单的决策逻辑，跑 `node scripts/sim-phone-agent.mjs`。

### 5. 安装 Android APK（`app.cca.companion`）

- **GitHub Releases**：推荐直接到 [Releases](https://github.com/BaoyiChenOVO/openclaw-pinch/releases/latest) 下载 `CCA-debug.apk`
- **仓库内预构建**：[`releases/CCA-debug.apk`](releases/CCA-debug.apk)（版本见 [`releases/latest.json`](releases/latest.json)）
- **本地构建**：跑 `npm run apk:debug`，产物在 `dist-apk/CCA-debug.apk` 和 `dist-apk/latest.json`

### 6. 出门远程连回家

推荐用 [Tailscale](https://tailscale.com/) 组网访问 `18790`（OpenClaw）和 `18791`（Hub），装好 App 后在设置里填地址和 Token 就行。想给自己打包预填配置的版本，把 `.env.example` 复制成 `.env.local`（已 gitignore，别提交）。

## 架构

```mermaid
flowchart LR
    A["小钳子 Android App (Capacitor + CcaBridge)"] <-->|"HTTPS / SSE / Polling"| H["OpenClaw Pinch Hub (hub/server.mjs :18791)"]
    W["Web PWA (React 19 + Vite)"] <-->|"HTTPS / SSE"| H
    H <-->|"WebSocket / HTTP API"| O["OpenClaw Gateway (:18790)"]
    H <-->|"MCP Sync (cca-*)"| M["~/.openclaw/openclaw.json"]
    H <-->|"Direct Chat Completions"| V["Vision Model (Phone Agent)"]
    H <-->|"CDP WebSocket"| B["Managed Chromium (:18801)"]
    H <-->|"Read / Write"| F["Workspace (~/.openclaw/workspace/cca)"]
    H <-->|"Optional"| C["Connectors (Amap / QWeather / Kuaidi100 / Feishu / RSS / GitHub / Steam)"]
```

## 环境变量

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `CCA_HUB_PORT` | `18791` | Hub 监听端口（绑定 `127.0.0.1`） |
| `CCA_ROOT` | `~/.openclaw/workspace/cca` | 数据、插件、提醒、计划、任务、审批根目录 |
| `CCA_APK_DIR` | `./dist-apk` | 自更新 APK 与 `latest.json` 目录 |
| `CCA_PROACTIVE_INTERVAL_MS` | `60000` | 定时提醒轮询间隔（最小 30000ms） |
| `CCA_VM_IDLE_MS` | `300000` | 托管浏览器空闲多久后自动关掉 |
| `OPENCLAW_URL` | `http://127.0.0.1:18790` | OpenClaw Gateway 地址 |
| `OPENCLAW_CONFIG` | `~/.openclaw/openclaw.json` | 读取 Gateway Token、模型配置和同步 `cca-*` MCP |
| `OPENCLAW_CDP_URL` | `http://127.0.0.1:18801` | 托管 Chromium CDP 地址 |
| `HTTPS_PROXY` / `HTTP_PROXY` | 空 | 可选，链接阅读器和外部请求代理 |
| `VITE_DEFAULT_*` | 空 | 可选，打包时预填默认地址和连接器参数（见 [`.env.example`](.env.example)） |
| `GRADLE_BIN` / `GRADLE_PROXY_*` | `./gradlew` / 空 | 可选，指定本地 Gradle 路径或代理 |

## 目录结构

```text
├── android/                  # Capacitor Android 原生工程 (app.cca.companion)
├── examples/plugins/         # 示例微插件 (water-tracker, sms-assistant)
├── hub/
│   ├── connectors/           # 高德、和风天气、飞书、快递100、GitHub/RSS/Steam
│   ├── lib/                  # config / sse / openclaw / mcp-sync / plans / plugins / inbox / proactive / phone-agent / vm / tasks / sentinel / uploads / apk / link-reader
│   ├── routes/api.mjs        # HTTP API 路由
│   └── server.mjs            # Hub 入口
├── releases/                 # 干净公开版 debug APK 与 latest.json
├── scripts/                  # build-apk / release-meta / setup-openclaw / sim-phone-agent / smoke-test
├── skills/cca-companion/     # OpenClaw 配套技能
├── src/                      # React 19 + Tailwind CSS v4 前端与插件沙箱运行时
└── .github/workflows/        # ci.yml（校验与 APK 构建）与 release.yml（打 tag 自动发版）
```

> 为了让以前装过的人能直接覆盖升级、保留无障碍权限和已有插件，内部标识（Android 包名 `app.cca.companion`、`window.cca` SDK、`CCA_*` 环境变量、`~/.openclaw/workspace/cca` 和 `cca-*` MCP 前缀）继续沿用 `cca`。

---

这是个人自用的 OpenClaw 非官方开源项目，平时按自己的需求迭代。欢迎提 Issue 和 PR，但不承诺免费排障或响应时间。

[MIT License](LICENSE)
