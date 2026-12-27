# CCA

**面向中文生活场景的 [OpenClaw](https://github.com/openclaw/openclaw) 全栈个人 AI 伴侣（Android + Web + Local Hub）**

[English](README.en.md) | 中文

> **维护说明**：这是个人自用开源项目，按日常需求迭代，不承诺免费技术排障或响应 SLA；欢迎提交 Issue 讨论和 PR 共同完善。

---

## 核心特色

- **原生安卓感知 & 本土生活细节**
  - 自动从短信/通知识别**快递取件码 / 外卖柜 / 取餐码 / 行程 / 账单**（默认过滤验证码 / OTP）
  - **取餐码锁屏大字置顶**：一键把取茶/取餐码推送到锁屏大字通知
  - 原生闹钟、倒计时、系统日历读写、前台定位（**WGS-84 → GCJ-02** 自动纠偏）与系统分享面板直达
  - 媒体控制条（适配网易云音乐 `MediaSession`）与常见国内 App DeepLink（淘宝、美团、高德、滴滴、12306、飞书等）
- **真机无障碍代点单（品牌 App & 微信小程序）**
  - 通过 Android `AccessibilityService` + 视觉决策自动在独立 App（瑞幸、美团、饿了么、喜茶、星巴克等）或微信小程序中选门店、商品与规格并加入购物车
  - 仅在用户主动点击聊天卡片「开始代点单」后启动，顶部悬浮胶囊实时显示步骤并支持一键「停止接管」，切走前台自动让权
  - **双层支付硬熔断**（Android 原生 + Hub 服务端）：拦截收银台与支付按钮点击，到达结算/付款页自动停下并震动提醒，交由人核对并亲自付款
- **主动关怀引擎（Proactive）**
  - 早间天气与带伞提醒、突发降雨预警、晚安早睡、晚间未取快递汇总、久坐喝水护眼，支持免打扰时段
  - 对话中随口提到的日程/约定/还款自动登记为跟踪提醒，临近前主动推送
- **云端浏览器手机端实时接管（Secure VM）**
  - 托管 Chromium 通过 CDP 静音运行在电脑/服务端，手机「目标 → 实时画面」可直接查看画面并支持点击、滚动、输入和快捷键
  - 遇到登录页或滑块验证码时，可直接在手机上亲自登录，再点击「我已登录，交回 CCA」继续交由 AI 执行
- **Sentinel 敏感操作审批**
  - 高风险操作（发消息、下单、删除、敏感插件权限等）统一汇总到「审批」页，一键批准或拒绝
- **AI 沙箱微应用运行时（`window.cca` SDK）**
  - AI 现场生成的独立 HTML 小工具通过 `iframe` 沙箱 + CSP 热推送到手机与 Web 双端
  - 支持受控权限、跨插件事件总线、与 Hub 文件双向同步的持久化存储，以及 SSE 秒级刷新
- **模块化 Local Hub 与国内连接器**
  - 拆分清晰的 Node.js ES Modules 架构（`hub/lib/`、`hub/connectors/`、`hub/routes/`）
  - 内置高德地图、和风天气（含 Open-Meteo 兜底）、快递 100、飞书、GitHub、RSS、Steam 等连接器与通用链接阅读器
  - 支持带 SHA-256 校验与断点续传的局域网/远程 APK 自更新

---

## 系统架构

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

## 隐私与安全边界

- **纯自托管本地优先**：短信、通知、日历、定位、插件数据仅同步到你自己部署的 CCA Hub（默认监听 `127.0.0.1:18791`），无任何第三方统计或遥测。
- **默认过滤验证码 / OTP**：短信/通知在客户端与 Hub 双端默认识别并拦截包含验证码、动态密码、校验码、OTP 的敏感消息。
- **代点单安全护栏（无障碍）**：未主动触发时完全静默；执行期原生硬编码拦截收银台页面与支付按钮，绝不自动完成付款。
- **鉴权保护**：除带 HMAC 短签名下载链接的 `/dl` 外，所有 `/api/*` 接口均校验 OpenClaw Gateway Bearer Token。
- **沙箱隔离**：微插件运行在 `sandbox="allow-scripts"` 且严格 CSP 的 `iframe` 中，禁止直连外网。

---

## 快速开始

### 环境要求

- Node.js >= 22（推荐 24，原生支持 WebSocket）
- 运行中的 [OpenClaw Gateway](https://github.com/openclaw/openclaw)（默认 `http://127.0.0.1:18790`）
- （可选）Android APK 构建：JDK 21 + Android SDK

### 1. 克隆并安装依赖

```bash
git clone https://github.com/BaoyiChenOVO/cca.git
cd cca
npm ci
```

### 2. 安装 OpenClaw 配套技能与示例插件

```bash
# 仅安装 cca-companion 技能到 ~/.openclaw/workspace/skills/cca-companion/
npm run setup:openclaw

# 同时安装示例插件（喝水打卡、短信助手）到 ~/.openclaw/workspace/cca/plugins/
npm run setup:openclaw -- --with-examples
```

### 3. 启动 CCA Hub

```bash
cp .env.example .env
# 按需编辑环境变量后启动
npm run hub
```

Hub 默认监听 `http://127.0.0.1:18791`，并自动从 `~/.openclaw/openclaw.json` 读取 `gateway.auth.token`。

### 4. 运行测试与 Web 预览

```bash
# 类型检查 + 前端构建 + Hub 冒烟测试
npm run typecheck && npm run build && npm test

# 开发模式（内置代理 /api/openclaw -> 18790, /api/hub -> 18791）
npm run dev
```

### 5. 获取 Android APK（包名：`app.cca.companion`）

- **方式 A（推荐）：GitHub Actions 自动构建**
  Push 代码或触发 `Actions -> CI -> android-apk`，直接下载 artifact `CCA-debug.apk`。
- **方式 B：本地构建**
  ```bash
  # 可选：若需使用自定义 Gradle 路径或代理，通过环境变量传入
  # export GRADLE_BIN=/path/to/gradle
  # export GRADLE_PROXY_HOST=127.0.0.1 GRADLE_PROXY_PORT=7890
  npm run apk:debug
  ```
  产物会输出到 `dist-apk/CCA-debug.apk` 与 `dist-apk/latest.json`。

### 6. 远程访问与 App 配置

推荐使用 [Tailscale](https://tailscale.com/) 等加密组网将 `18790`（OpenClaw）与 `18791`（CCA Hub）安全暴露给自己的手机，然后在 CCA App 的「左上角菜单 → 连接设置」中手动填写 Gateway 地址、Hub 地址与 Token。

> 如果你想给自己打包一份**预填默认连接参数**的私有 APK，可以复制 `.env.example` 为 `.env.local` 并填写 `VITE_DEFAULT_BASE_URL` / `VITE_DEFAULT_HUB_URL` / `VITE_DEFAULT_TOKEN`（`.env.local` 已加入 `.gitignore`，切勿提交到仓库）。

---

## 环境变量一览

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `CCA_HUB_PORT` | `18791` | CCA Hub 监听端口（绑定 `127.0.0.1`） |
| `CCA_ROOT` | `~/.openclaw/workspace/cca` | 数据、插件、提醒、任务、审批存储根目录 |
| `CCA_APK_DIR` | `./dist-apk` | 自更新 APK 与 `latest.json` 目录 |
| `CCA_PROACTIVE_INTERVAL_MS` | `60000` | 主动关怀轮询间隔（最小 30000ms） |
| `CCA_VM_IDLE_MS` | `300000` | 云端浏览器空闲自动关闭时长 |
| `OPENCLAW_URL` | `http://127.0.0.1:18790` | OpenClaw Gateway 地址 |
| `OPENCLAW_CONFIG` | `~/.openclaw/openclaw.json` | 用于读取 Gateway Token 的配置文件 |
| `OPENCLAW_BIN` | `openclaw` | OpenClaw CLI 可执行文件名或路径 |
| `OPENCLAW_CDP_URL` | `http://127.0.0.1:18801` | 托管 Chromium CDP 地址 |
| `HTTPS_PROXY` / `HTTP_PROXY` | 空 | 可选，链接阅读器与外部请求出站代理 |
| `VITE_DEFAULT_BASE_URL` | 空 | 可选，构建期预填 Gateway 地址 |
| `VITE_DEFAULT_HUB_URL` | 空 | 可选，构建期预填 Hub 地址 |
| `VITE_DEFAULT_TOKEN` | 空 | 可选，构建期预填 Token |
| `GRADLE_BIN` | `./gradlew` | 可选，自定义本地 Gradle 可执行文件 |
| `GRADLE_PROXY_HOST` / `GRADLE_PROXY_PORT` | 空 | 可选，Gradle 构建代理 |

---

## 目录结构

```text
├── android/                  # Capacitor Android 原生工程 (app.cca.companion)
├── examples/plugins/         # 脱敏示例微插件 (water-tracker, sms-assistant)
├── hub/
│   ├── connectors/           # 高德、和风天气、飞书、快递100、GitHub/RSS/Steam
│   ├── lib/                  # 模块化核心（config/sse/openclaw/plugins/inbox/proactive/phone-agent/vm/tasks/sentinel/uploads/apk/link-reader）
│   ├── routes/api.mjs        # HTTP API 路由分发
│   └── server.mjs            # Hub 入口
├── scripts/                  # build-apk / release-meta / setup-openclaw / smoke-test
├── skills/cca-companion/     # OpenClaw 配套技能定义
├── src/                      # React 19 + Tailwind CSS v4 前端与沙箱插件运行时
└── .github/workflows/ci.yml  # 类型检查、构建、冒烟测试、Android APK 自动构建
```

---

## 开源协议

基于 [MIT License](LICENSE) 开源。
