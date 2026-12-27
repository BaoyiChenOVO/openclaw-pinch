<div align="center">
  <img src="public/icon.svg" width="88" height="88" alt="OpenClaw Pinch" />
  <h1>OpenClaw Pinch（小钳子）</h1>
  <p><strong>面向中文生活场景的 <a href="https://github.com/openclaw/openclaw">OpenClaw</a> 开源全栈个人 AI 伴侣</strong></p>
  <p>Android 无障碍代操作 · 8 大本土生活 MCP 直连 · 短信取件码感知 · 沙箱微应用 · 纯自托管</p>
  <p>
    <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-blue.svg" alt="MIT License" /></a>
    <img src="https://img.shields.io/badge/Node.js-%3E%3D22-339933.svg" alt="Node.js 22+" />
    <img src="https://img.shields.io/badge/Android-Capacitor%207-3DDC84.svg" alt="Android Capacitor 7" />
    <img src="https://img.shields.io/badge/Ecosystem-OpenClaw%20Companion-2684FF.svg" alt="OpenClaw Companion" />
  </p>
  <p><strong>中文</strong> | <a href="README.en.md">English</a></p>
</div>

---

## 能帮你做什么

| 场景 | 体验 |
| --- | --- |
| **点咖啡 / 外卖** | 瑞幸、麦当劳可走原生 MCP 直连；其它品牌自动按「品牌 App → 外卖/淘宝闪购 → 微信小程序」真机无障碍代点，**结算页双层硬熔断**交由你亲自付款 |
| **打车 / 查高铁航班** | 内置高德打车、滴滴、12306（免密）、飞常准、飞猪 MCP 一键配置同步；未配置时自动兜底拉起 App 或走真机代操作 |
| **快递与取餐码感知** | 自动从短信/通知抓取取件码、快递单号、外卖柜/餐饮取餐码、行程与账单（双端过滤 OTP，微信消息仅本地处理），取餐码锁屏大字置顶 |
| **日程、计划与主动关怀** | 对话随口提到的待办、近期计划（`plans.json`）与包裹自动提取建卡并 SSE 同步；早间天气带伞、分钟级降雨预警、晚间未取快递汇总 |
| **云端浏览器手机接管** | 托管 Chromium 通过 CDP 静音运行，手机端实时查看并触控输入；登录或滑块验证码手动完成后一键交回 AI 继续 |
| **对话生成沙箱小工具** | 说一句话就能在「更多」里长出独立 HTML 微应用（`window.cca` SDK），严格 CSP `iframe` 沙箱运行，支持跨插件联动与秒级热更新 |

---

## 核心能力

### 1. 真机无障碍代点单 & 通用代操作（Phone-Use Agent）
- 支持 `phone_order`（餐饮代点）与 `phone_task`（购票、订酒店、网购、买药等通用任务）动作卡片
- 按「**品牌 App → 美团 / 饿了么 / 淘宝闪购直达 → 微信小程序**」自动选路，覆盖瑞幸、美团、美团外卖、饿了么、淘宝/淘宝闪购、京东/京东秒送、拼多多、星巴克、喜茶、麦当劳、肯德基、蜜雪冰城、库迪、奈雪、茶百道、古茗、霸王茶姬、沪上阿姨、一点点、必胜客、汉堡王、塔斯汀、滴滴、高德、T3、曹操、携程、12306、大众点评、飞猪
- **低延迟快路径**：Hub 直连视觉模型做无状态、无工具决策，规格弹窗支持 `batch` 连点批处理，并附带 [`scripts/sim-phone-agent.mjs`](scripts/sim-phone-agent.mjs) 离线仿真回归脚本
- **防误触与一键接管**：基于 `TYPE_ACCESSIBILITY_OVERLAY` 绘制顶部悬浮进度胶囊与全屏防误触护盾（无需额外 `SYSTEM_ALERT_WINDOW` 权限），随时点「我要接管」立即停止
- **双层安全硬熔断**（Android 原生 + Hub 服务端）：
  - 自动过滤输入法及系统跳转/权限弹窗，避免误停
  - 硬拦截支付宝/银联/厂商钱包与收银台界面、支付密码/生物验证提示及各类付款按钮
  - 硬拦截网约车「立即呼叫 / 确认叫车」按钮与通用高风险操作（立即购买、确认预订、确认发送、确认删除、注销账号），停在确认/结算页交由人核对并亲自操作

### 2. 本土生活原生 MCP 直连生态（`hub/lib/mcp-sync.mjs`）
在 App「连接器」页可视化填写授权信息后，Hub 会自动将托管 MCP 服务（`cca-*` 前缀）同步写入 `~/.openclaw/openclaw.json`，并支持一键连通性测试；未配置时无缝兜底 DeepLink 或真机代操作：

| 连接器 | 托管服务名 | 鉴权 / 说明 |
| --- | --- | --- |
| **高德打车** | `cca-amap-ride` | Query Key（支持直接复用高德地图 Key），估价/叫车/查单 |
| **滴滴出行** | `cca-didi-ride` | Query Key，特快/快车/专车估价、发单与查位置 |
| **瑞幸咖啡** | `cca-luckin` | Bearer Token，查门店、菜单、选规格草稿单与取餐码 |
| **麦当劳中国** | `cca-mcd` | Bearer Token，查门店、领券、营养热量、麦乐送与到店取餐 |
| **12306 火车票** | `cca-12306` | 免账号免 Key（`npx -y 12306-mcp` 或自定义 Streamable HTTP） |
| **飞常准航班** | `cca-variflight` | `X-API-Key`，实时航班动态、延误与登机口、机场天气 |
| **飞猪旅行** | `cca-fliggy` | Bearer Token，机票、酒店、火车票与目的地行程规划 |
| **快递 100 MCP** | `cca-kuaidi100` | Query Key（可开关 `mcpEnabled`），查运费与时效并结合快递全链路追踪 |

### 3. 原生安卓感知 & 本土生活细节
- 自动解析短信与通知中的快递取件码、运单号、外卖柜/餐饮取餐码、行程与账单（**双端默认过滤 OTP 验证码**；微信消息仅本地处理，不送大模型）
- 取餐码锁屏大字置顶；原生闹钟、倒计时、本机日历读写、前台定位（WGS-84 → GCJ-02 自动纠偏与逆地理）
- 系统「分享 → 小钳子」直达；网易云音乐 `MediaSession` 顶部悬浮播放条/小球与切歌控制；常用国内 App DeepLink

### 4. 主动关怀、近期计划（Plans）& 上下文省 Token 优化
- 早间天气带伞、和风天气 2 小时分钟级降雨预警（含 Open-Meteo 兜底）、晚安早睡、晚间未取快递汇总、久坐喝水护眼、免打扰时段与早晚简报
- 新增「近期计划」模块（[`hub/lib/plans.mjs`](hub/lib/plans.mjs)）及 `plan_add` / `plan_complete` / `pickup_add` 动作卡片；对话中随口提到的日程、计划与取件单号会自动提取跟踪并通过 SSE 实时刷新
- 主对话静态 `system` 与动态实时上下文分离，提升 Prompt Cache 命中率；配合 OpenClaw `compaction` + `contextPruning` 与无状态隔离后台调用（提醒提取、短信处理、简报、代点单），避免长会话 Token 滚雪球膨胀

### 5. 云端浏览器手机接管（Secure VM）& Sentinel 审批
- 托管 Chromium 通过 CDP 静音运行（`--mute-audio`），手机端实时观看并支持点击、上下滑动滚动、文本输入、快捷键与返回/刷新
- 遇到登录页或滑块验证码时，用户手动完成后点「我已登录，交回小钳子继续」即可在同一会话交还 AI
- 高风险操作与敏感插件权限（`deeplink`、`calendar.*`、`inbox.read`、`alarm`、`tasks`、`plugins.bridge`）统一汇入「审批」页一键允许或拒绝

### 6. AI 沙箱微应用（`window.cca` SDK）& 模块化 Local Hub
- AI 生成的独立 HTML 小工具运行在 `sandbox="allow-scripts"` 且 `connect-src 'none'` 的严格 CSP `iframe` 中
- 支持 `subscriptions` 事件主题订阅、`dataSchema` 驱动、跨插件事件总线与 SSE 秒级热更新
- 模块化 Node.js ES Modules Hub，内置高德地图、和风天气、快递 100、飞书、GitHub、RSS / RSSHub、Steam 与通用链接阅读器
- 支持 SHA-256 校验与断点续传的 APK 自更新

---

## 系统架构

```mermaid
flowchart LR
    A["小钳子 Android App (Capacitor + CcaBridge)"] <-->|"HTTPS / SSE / Polling"| H["OpenClaw Pinch Hub (hub/server.mjs :18791)"]
    W["Web PWA (React 19 + Vite)"] <-->|"HTTPS / SSE"| H
    H <-->|"WebSocket / HTTP API"| O["OpenClaw Gateway (:18790)"]
    H <-->|"MCP Sync (cca-*)"| M["~/.openclaw/openclaw.json"]
    H <-->|"Direct Chat Completions"| V["Vision Model (Phone Agent Fast Path)"]
    H <-->|"CDP WebSocket"| B["Managed Chromium (:18801)"]
    H <-->|"Read / Write"| F["Workspace (~/.openclaw/workspace/cca)"]
    H <-->|"Optional"| C["Connectors (Amap / QWeather / Kuaidi100 / Feishu / RSS / GitHub / Steam)"]
```

---

## 隐私与安全边界

- **纯自托管本地优先**：短信、通知、日历、定位、计划与插件数据仅同步至自建 Hub（默认监听 `127.0.0.1:18791`），无遥测统计。
- **双端过滤 OTP + 微信隔离**：客户端与 Hub 均默认拦截验证码、动态密码、校验码等敏感消息；微信消息默认仅本地处理不送大模型。
- **操作硬熔断**：无障碍代操作仅在用户主动点击卡片后启动；原生与服务端双层硬拦截支付收银台/付款按钮、叫车确认与通用敏感操作，绝不自动付款或下单。
- **鉴权与沙箱隔离**：除 HMAC 短签名 `/dl` 下载外，所有 `/api/*` 均校验 Gateway Bearer Token；微插件运行在禁连外网的严格 CSP `iframe` 中。

---

## 快速开始

### 环境要求

- Node.js >= 22（推荐 24）
- 运行中的 [OpenClaw Gateway](https://github.com/openclaw/openclaw)（默认 `http://127.0.0.1:18790`）
- （可选）本地构建 Android APK：JDK 21 + Android SDK

### 1. 克隆与安装

```bash
git clone https://github.com/BaoyiChenOVO/openclaw-pinch.git
cd openclaw-pinch
npm ci
```

### 2. 安装配套技能（可选含示例插件）

```bash
npm run setup:openclaw
# 同时安装示例插件（water-tracker、sms-assistant）
npm run setup:openclaw -- --with-examples
```

### 3. 启动 Hub

```bash
cp .env.example .env
npm run hub
```

Hub 默认监听 `http://127.0.0.1:18791`，并自动读取 `~/.openclaw/openclaw.json` 中的 `gateway.auth.token`。

### 4. 验证与 Web 预览

```bash
npm run typecheck && npm run build && npm test
npm run dev
```

如需离线验证代点单动作决策逻辑，可运行 `node scripts/sim-phone-agent.mjs`。

### 5. 获取 Android APK（`app.cca.companion`）

- **直接下载**：仓库内干净构建 [`releases/CCA-debug.apk`](releases/CCA-debug.apk)（版本见 [`releases/latest.json`](releases/latest.json)）
- **GitHub Actions**：在 `Actions -> CI` 下载 `CCA-debug-apk` artifact
- **本地构建**：运行 `npm run apk:debug`，输出到 `dist-apk/CCA-debug.apk` 与 `dist-apk/latest.json`

### 6. 远程访问与私有预填构建

推荐使用 [Tailscale](https://tailscale.com/) 等加密组网访问 `18790`（OpenClaw）与 `18791`（Hub），并在 App 内手动填写地址与 Token。如需打包个人预填参数版本，复制 `.env.example` 为 `.env.local`（已 gitignore，切勿提交）。

---

## 环境变量一览

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `CCA_HUB_PORT` | `18791` | Hub 监听端口（绑定 `127.0.0.1`） |
| `CCA_ROOT` | `~/.openclaw/workspace/cca` | 数据、插件、提醒、计划、任务、审批根目录 |
| `CCA_APK_DIR` | `./dist-apk` | 自更新 APK 与 `latest.json` 目录 |
| `CCA_PROACTIVE_INTERVAL_MS` | `60000` | 主动关怀轮询间隔（最小 30000ms） |
| `CCA_VM_IDLE_MS` | `300000` | 云端浏览器空闲自动关闭时长 |
| `OPENCLAW_URL` | `http://127.0.0.1:18790` | OpenClaw Gateway 地址 |
| `OPENCLAW_CONFIG` | `~/.openclaw/openclaw.json` | 读取 Gateway Token、模型配置与同步 `cca-*` MCP |
| `OPENCLAW_CDP_URL` | `http://127.0.0.1:18801` | 托管 Chromium CDP 地址 |
| `HTTPS_PROXY` / `HTTP_PROXY` | 空 | 可选，链接阅读器与外部请求出站代理 |
| `VITE_DEFAULT_*` | 空 | 可选，构建期预填默认连接与连接器参数（见 [`.env.example`](.env.example)） |
| `GRADLE_BIN` / `GRADLE_PROXY_*` | `./gradlew` / 空 | 可选，自定义 Gradle 路径或构建代理 |

---

## 目录结构

```text
├── android/                  # Capacitor Android 原生工程 (app.cca.companion)
├── examples/plugins/         # 示例微插件 (water-tracker, sms-assistant)
├── hub/
│   ├── connectors/           # 高德、和风天气、飞书、快递100、GitHub/RSS/Steam
│   ├── lib/                  # 核心模块（config/sse/openclaw/mcp-sync/plans/plugins/inbox/proactive/phone-agent/vm/tasks/sentinel/uploads/apk/link-reader）
│   ├── routes/api.mjs        # HTTP API 路由
│   └── server.mjs            # Hub 入口
├── releases/                 # 干净公开版 debug APK 与 latest.json
├── scripts/                  # build-apk / release-meta / setup-openclaw / sim-phone-agent / smoke-test
├── skills/cca-companion/     # OpenClaw 配套技能
├── src/                      # React 19 + Tailwind CSS v4 前端与插件沙箱运行时
└── .github/workflows/ci.yml  # 类型检查、构建、冒烟测试与 APK CI
```

> **兼容性说明**：为确保已安装用户的覆盖升级、无障碍授权及既有微插件无缝兼容，内部标识（Android 包名 `app.cca.companion`、`window.cca` SDK、`CCA_*` 环境变量、`~/.openclaw/workspace/cca` 目录及 `cca-*` MCP 服务前缀）继续保留 `cca`。

---

## 维护说明 & 开源协议

本项目是面向 OpenClaw 生态的**第三方个人开源伴侣项目（非官方）**，按日常需求持续迭代，欢迎提交 Issue 与 PR，不承诺免费排障或响应 SLA。

基于 [MIT License](LICENSE) 开源。
