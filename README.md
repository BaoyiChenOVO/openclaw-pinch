# CCA

**面向中文生活场景的 [OpenClaw](https://github.com/openclaw/openclaw) 全栈个人 AI 伴侣（Android + Web + Local Hub）**

[English](README.en.md) | 中文

> 个人自用开源项目，按日常需求持续迭代，不承诺免费排障或响应 SLA；欢迎提交 Issue 与 PR。

---

## 核心能力

- **真机无障碍代点单（品牌 App / 外卖直达 / 微信小程序）**
  - 按「品牌 App → 美团/饿了么搜索直达 → 微信小程序」自动选路，覆盖瑞幸、美团、饿了么、喜茶、星巴克、沪上阿姨等常见品牌
  - Hub 直连视觉模型低延迟决策，点击搜索框与输入尽量单步完成；顶部悬浮胶囊实时显示步骤并支持一键停止
  - 自动过滤输入法及瞬态弹窗防误停；**双层支付硬熔断**（Android 原生 + Hub 服务端）拦截收银台与支付按钮，停在结算页交由人核对并亲自付款
- **原生安卓感知 & 本土生活细节**
  - 自动从短信/通知提取快递取件码、外卖柜、取餐码、行程与账单（双端默认过滤 OTP 验证码）
  - 取餐码锁屏大字置顶；原生闹钟、倒计时、日历读写、前台定位（WGS-84 → GCJ-02 自动纠偏）、系统分享直达
  - 适配网易云音乐 `MediaSession` 媒体控制条及常用国内 App DeepLink
- **主动关怀 & 上下文省 Token 优化**
  - 早间天气带伞、突发降雨预警、晚安早睡、晚间未取快递汇总、久坐喝水护眼与免打扰时段；对话随口提到的日程自动跟踪提醒
  - 主对话静态 `system` 与动态实时上下文分离，提升 Prompt Cache 命中率；配合 OpenClaw `compaction` + `contextPruning` 控稳长会话
  - 后台提醒提取、短信处理、简报与代点单均为无状态隔离调用，避免后台会话滚雪球膨胀
- **云端浏览器手机接管（Secure VM）& Sentinel 审批**
  - 托管 Chromium 通过 CDP 静音运行，手机端实时观看并支持点击、滚动、输入与快捷键，登录/验证码手动完成后可一键交回 AI
  - 高风险操作与敏感插件权限统一汇总到「审批」页，一键允许或拒绝
- **AI 沙箱微应用（`window.cca` SDK）& 模块化 Local Hub**
  - AI 生成的独立 HTML 小工具运行在 `iframe` + 严格 CSP 沙箱中，支持跨插件事件总线与 SSE 秒级同步
  - 模块化 Node.js ES Modules 架构，内置高德地图、和风天气（含 Open-Meteo 兜底）、快递 100、飞书、GitHub、RSS、Steam 与通用链接阅读器
  - 支持 SHA-256 校验与断点续传的 APK 自更新

---

## 系统架构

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

## 隐私与安全边界

- **纯自托管本地优先**：短信、通知、日历、定位与插件数据仅同步至自建 CCA Hub（默认监听 `127.0.0.1:18791`），无遥测统计。
- **双端默认过滤 OTP**：客户端与 Hub 均自动拦截验证码、动态密码、校验码等敏感消息。
- **代点单安全护栏**：仅在用户主动点击卡片后启动；原生与服务端双层硬拦截收银台与支付按钮，绝不自动付款。
- **鉴权与沙箱隔离**：除 HMAC 短签名 `/dl` 下载外所有 `/api/*` 校验 Gateway Bearer Token；微插件运行在 `sandbox="allow-scripts"` 且禁连外网的 `iframe` 中。

---

## 快速开始

### 环境要求

- Node.js >= 22（推荐 24）
- 运行中的 [OpenClaw Gateway](https://github.com/openclaw/openclaw)（默认 `http://127.0.0.1:18790`）
- （可选）本地构建 Android APK：JDK 21 + Android SDK

### 1. 克隆与安装

```bash
git clone https://github.com/BaoyiChenOVO/CCA.git
cd CCA
npm ci
```

### 2. 安装配套技能（可选含示例插件）

```bash
npm run setup:openclaw
# 同时安装示例插件（water-tracker、sms-assistant）
npm run setup:openclaw -- --with-examples
```

### 3. 启动 CCA Hub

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

### 5. 获取 Android APK（`app.cca.companion`）

- **直接下载**：仓库内干净构建 [`releases/CCA-debug.apk`](releases/CCA-debug.apk)（版本见 [`releases/latest.json`](releases/latest.json)）
- **GitHub Actions**：在 `Actions -> CI` 下载 `CCA-debug.apk` artifact
- **本地构建**：运行 `npm run apk:debug`，输出到 `dist-apk/CCA-debug.apk` 与 `dist-apk/latest.json`

### 6. 远程访问与私有预填构建

推荐使用 [Tailscale](https://tailscale.com/) 等加密组网访问 `18790`（OpenClaw）与 `18791`（CCA Hub），并在 App 内手动填写地址与 Token。如需为自己打包预填参数版本，复制 `.env.example` 为 `.env.local`（已 gitignore，切勿提交）。

---

## 环境变量一览

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `CCA_HUB_PORT` | `18791` | CCA Hub 监听端口（绑定 `127.0.0.1`） |
| `CCA_ROOT` | `~/.openclaw/workspace/cca` | 数据、插件、提醒、任务、审批根目录 |
| `CCA_APK_DIR` | `./dist-apk` | 自更新 APK 与 `latest.json` 目录 |
| `CCA_PROACTIVE_INTERVAL_MS` | `60000` | 主动关怀轮询间隔（最小 30000ms） |
| `CCA_VM_IDLE_MS` | `300000` | 云端浏览器空闲自动关闭时长 |
| `OPENCLAW_URL` | `http://127.0.0.1:18790` | OpenClaw Gateway 地址 |
| `OPENCLAW_CONFIG` | `~/.openclaw/openclaw.json` | 读取 Gateway Token 与模型配置的源文件 |
| `OPENCLAW_CDP_URL` | `http://127.0.0.1:18801` | 托管 Chromium CDP 地址 |
| `HTTPS_PROXY` / `HTTP_PROXY` | 空 | 可选，链接阅读器与外部请求出站代理 |
| `VITE_DEFAULT_*` | 空 | 可选，构建期预填默认 Gateway / Hub / Token |
| `GRADLE_BIN` / `GRADLE_PROXY_*` | `./gradlew` / 空 | 可选，自定义 Gradle 路径或构建代理 |

---

## 目录结构

```text
├── android/                  # Capacitor Android 原生工程 (app.cca.companion)
├── examples/plugins/         # 示例微插件 (water-tracker, sms-assistant)
├── hub/
│   ├── connectors/           # 高德、和风天气、飞书、快递100、GitHub/RSS/Steam
│   ├── lib/                  # 核心模块（config/sse/openclaw/plugins/inbox/proactive/phone-agent/vm/tasks/sentinel/uploads/apk/link-reader）
│   ├── routes/api.mjs        # HTTP API 路由
│   └── server.mjs            # Hub 入口
├── releases/                 # 干净公开版 debug APK 与 latest.json
├── scripts/                  # build-apk / release-meta / setup-openclaw / smoke-test
├── skills/cca-companion/     # OpenClaw 配套技能
├── src/                      # React 19 + Tailwind CSS v4 前端与插件沙箱运行时
└── .github/workflows/ci.yml  # 类型检查、构建、冒烟测试与 APK CI
```

---

## 开源协议

基于 [MIT License](LICENSE) 开源。
