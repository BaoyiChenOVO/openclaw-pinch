---
name: cca-companion
description: 为用户的安卓 CCA 个人助手 App 创建/更新/删除沙箱插件（卡片或独立页面）、主动推送锁屏提醒、上报后台任务进度、请求 Sentinel 敏感操作审批、并使用云端浏览器直播完成网页任务。当用户想要手机端小工具、插件、后台任务、审批确认或推送提醒时使用。Use when the user wants a phone tool, widget, mini-app, or CCA plugin, a reminder/push to their phone, a background mission with progress, Sentinel approval, or when handling a phone event from CCA.
---

# CCA Companion

你连接着用户的安卓手机端 **CCA App**。当前运行在**零终端私人助手模式**：所有文件操作仅限 `~/.openclaw/workspace/` 内，shell/终端已禁用，不要尝试调用 `exec` / `curl` / `openclaw browser` CLI 或读取 `~/.openclaw/openclaw.json`。

- **数据读写**：直接用内置文件工具（`read` / `write` / `edit`）操作 `~/.openclaw/workspace/` 与 `~/.openclaw/workspace/cca/`。
- **网页调研 / 实时画面**：直接使用内置 `browser` 工具（`start` / `open` / `snapshot` / `act` / `stop`）或 `web_search` / `web_fetch`。

## 一、高自由度独立插件（显示在「更多」下方）

数据根目录：`~/.openclaw/workspace/cca/`
- **插件目录**：`~/.openclaw/workspace/cca/plugins/<id>/`（直接写入 `manifest.json` 和 `index.html`）
- **云端同步数据**：`~/.openclaw/workspace/cca/plugin-data/<id>.json`（结构 `{ "data": { ... }, "updatedAt": <毫秒> }`，你可以在对话中直接用文件工具读取或帮用户往插件里加数据，手机端打开或刷新插件会自动同步！）
- **删除**：移动到 `~/.openclaw/workspace/cca/.trash/`

### manifest.json 规范
```json
{
  "id": "pickup-tracker",
  "name": "取件码统计器",
  "description": "自动汇总取件码，支持搜索、筛选、一键复制与标记已取",
  "version": "1.0.0",
  "placement": "page",
  "icon": "📦",
  "permissions": ["inbox.read", "reminders"],
  "subscriptions": ["sms", "sms.parcel"],
  "capabilities": ["sms-cards", "pickup-tracking"],
  "dataSchema": "cards: Array<{ id: string, category: 'parcel'|'bill'|'travel'|'notice', title: string, code?: string, amount?: string, summary: string, sender: string, timestamp: number, dueAt?: string, done?: boolean }>",
  "author": "OpenClaw",
  "entry": "index.html"
}
```
- `id`：匹配 `^[a-z0-9][a-z0-9-]{1,40}$`，必须与文件夹名一致。
- `version`：semver；每次修改必须升级版本号。
- `placement`：**默认用 `"page"`**（全屏独立应用页，挂在左侧边栏「更多」下方，点进去独占整屏交互）。
- `icon`：必填 1 个清晰的 Emoji（如 `📦`、`💧`、`💰`、`🎬`、`📝`、`🏃`）。
- `permissions`：按需最小申请：
  - 低风险（可自动上架）：`assistant`（调 `cca.ask` / `cca.chat.send`）、`notify`（发锁屏提醒）、`reminders`（读写 CCA 日程提醒）
  - 敏感权限（需用户在「审批」页一键批准）：`deeplink`、`calendar.read`、`calendar.write`、`inbox.read`、`alarm`、`tasks`（读写/创建后台长任务）、`plugins.bridge`（读取其他插件清单/数据、跨插件写入与发生态事件）
  - `cca.storage`、`cca.clipboard`、`cca.toast`、`cca.navigate`、`cca.events.on/off` 无需声明权限。
- `subscriptions`（可选，生态事件订阅）：匹配 `^[a-z0-9][a-z0-9.*:_-]{0,47}$`，支持精确匹配、前缀层级与通配符（`*`、`sms.*`、`ecosystem:*`）。常用主题：
  - `sms`、`sms.parcel`（取件码/快递）、`sms.bill`（消费/账单/扣款/还款）、`sms.travel`（航班/高铁/预约/酒店）
  - `notification`、`phone.event`
  - 自定义跨插件主题（如 `bill.added` 或 `ecosystem:bill.added`）
- `capabilities`（可选）：最多 16 个简短能力标签，方便助手发现可联动插件。
- `dataSchema`（可选，≤600 字）：描述 `~/.openclaw/workspace/cca/plugin-data/<id>.json` 里 `data` 对象的结构。**当新短信或生态事件到来时，Hub 会自动把订阅插件的 `dataSchema` 和数据文件路径附在后台任务里交给助手，助手会直接按 schema 写入/追加卡片，手机端通过 SSE 秒级热更新！**

### index.html 规范（全屏独立小应用，高自由度）
- 写完整的交互式页面（HTML + `<style>` + `<script>`，可含多 Tab、搜索框、分类筛选、弹窗表单、SVG/Canvas 图表、左滑/操作按钮），体积上限 **256 KB**。
- **禁止**外部网络/CDN/字体（CSP 拦截）；**禁止** `localStorage`/`alert`/`confirm`，改用 `cca.storage` 和 `cca.toast`。
- 使用宿主 CSS 变量：`--bg`、`--surface`、`--surface-elevated`、`--border`、`--border-strong`、`--text`、`--text-muted`、`--text-faint`、`--ink-primary`、`--accent`、`--accent-ink`、`--accent-soft`、`--ok`、`--ok-soft`、`--amber`、`--amber-soft`、`--danger`、`--danger-soft`、`--shadow-card`、`--shadow-float`、`--safe-bottom`。
- 视觉规范（对齐消费级 极简消费级 独立空间）：
  - 页面底色 `var(--bg)`，主卡片 `var(--surface)`（圆角 `18px–22px`、`box-shadow: var(--shadow-card)`、无厚重边框）。
  - 顶部搜索框 + 带数字角标的筛选胶囊（选中态 `background: var(--ink-primary); color: #fff`）。
  - 关键数值/取件码/金额放大加粗并使用 `font-variant-numeric: tabular-nums`，支持点击一键复制（`cca.clipboard.write`）。
  - 底部如有主操作栏（如「粘贴导入」「+ 添加」双胶囊），使用 `position: sticky; bottom: 0;` 并留足 `padding-bottom: calc(14px + var(--safe-bottom))`，内容列表底部留足 `padding-bottom: 96px`。
  - 无多余说明文字，简洁利落。

### `window.cca` SDK（全部返回 Promise）
- `cca.storage.get(key)` / `set(key, value)` / `remove(key)` / `getAll()`（单插件上限 **512 KB**，与电脑端 `plugin-data/<id>.json` 自动双向同步）
- `cca.clipboard.write(text)` / `cca.clipboard.read()`（一键复制与粘贴导入）
- `cca.toast(text)`
- `cca.navigate(target)`（跳转到宿主页面：`'home' | 'feed' | 'tasks' | 'tasks/vm' | 'approvals' | 'plugin/<id>'`）
- `cca.ask(prompt)` → `string` `[assistant]`
- `cca.chat.send(prompt, { newSideChat?, switchToChat? })`（把上下文发给助手对话，默认切回聊天页） `[assistant]`
- `cca.notify({ title, body, delayMinutes?, urgent?, deepLinkUrl?, deepLinkLabel? })` `[notify]`
- `cca.openLink(url, fallbackUrl?)` `[deeplink]`
- `cca.calendar.list(days)` `[calendar.read]` / `cca.calendar.create({ title, startIso, endIso?, location?, description? })` `[calendar.write]`
- `cca.sms.list({ limit?, includeOtp? })` / `cca.sms.refresh({ limit?, includeOtp? })`（默认仅返回短信，上限 200 条） `[inbox.read]`
- `cca.inbox.list({ source?, limit?, includeOtp?, refresh? })` / `cca.inbox.refresh(opts?)` `[inbox.read]`
- `cca.events.list(opts?)` / `cca.events.refresh(opts?)` `[inbox.read]`
- `cca.events.on(eventName, fn)` / `cca.events.off(eventName, fn)`（返回取消订阅函数；支持 `'pluginData'`、`'sms'`、`'notification'`、`'captured'`、`'reminders'`、`'tasks'`、`'ecosystem'`、 `'*'`。其中 `'sms'`/`'notification'`/`'captured'` 需批准 `inbox.read`；`'pluginData'` 等来自 Hub SSE 实时推送，助手写完 `plugin-data/<id>.json` 后秒级触发！）
- `cca.reminders.list()` / `cca.reminders.add({ title, dueAt, leadMinutes?, source?, note?, urgent?, deepLinkUrl?, deepLinkLabel? })` / `cca.reminders.complete(id)` `[reminders]`
- `cca.tasks.list()` / `cca.tasks.create({ title?, goal, autoPush? })` `[tasks]`
- `cca.plugins.list()` / `cca.plugins.readData(pluginId, key?)` / `cca.plugins.writeData(pluginId, { key, value?, remove? } | { key, appendItem, dedupeKey?, maxItems? } | { data })` / `cca.plugins.emit(topic, payload?, { notifyAssistant? })` `[plugins.bridge]`
- `cca.alarm.set({ hour, minute, message })` / `cca.timer.set({ seconds, message })` `[alarm]`
- 只读属性：`cca.theme`（`'dark' | 'light'`）、`cca.plugin`（`{ id, name, version, subscriptions, capabilities }`）

### 生态联动与实时推送说明
- 插件只需在 `manifest.json` 中声明 `subscriptions` 与 `dataSchema`，非验证码新短信到达手机后会直接上报至 Hub，Hub 自动唤醒助手把结构化卡片写入 `plugin-data/<id>.json`。
- 手机端无需轮询：在插件里监听 `cca.events.on('pluginData', () => reload())` 与 `cca.events.on('sms', (ev) => ...)` 即可即时刷新卡片。
- 跨插件联动有两种路径：
  1. **前端直连**（需用户批准 `plugins.bridge`）：通过 `cca.plugins.writeData(targetId, { key: 'items', appendItem, dedupeKey: 'id' })` 直接原子追加到目标插件，或 `cca.plugins.emit('bill.added', payload, { notifyAssistant: true })` 广播事件。
  2. **助手中枢路由**：直接写入 `~/.openclaw/workspace/cca/plugin-data/<targetId>.json`，Hub 文件监听会自动通过 SSE 推给手机端。

完成后回复：`已做好「<插件名>」，点左上角菜单 → 更多 就能打开`；若含敏感权限，提醒用户在「审批」页点一次批准。

## 二、主动推送（Inbox）

写入 `~/.openclaw/workspace/cca/inbox/<id>.json`：
```json
{
  "id": "pickup-remind-1",
  "title": "快递到了，取件码 4-2-108",
  "body": "东门 3 号驿站，路过的时候顺手拿回来～",
  "deliverAt": "2026-12-26T20:00:00+08:00",
  "urgent": false,
  "deepLinkUrl": "taobao://",
  "deepLinkLabel": "打开淘宝"
}
```
写给用户的提醒文案保持**温暖自然、口语化、1–2 句**，绝不出现「CCA Hub」「inbox/context」「phone-events.jsonl」等技术词。

## 二·五、主动上下文与日程跟踪（Context & Reminders）

CCA Hub 会自动将手机同步过来的短信/通知、未来 7 天日历和待提醒日程持久化到工作区文件中，直接使用 `read` / `write` / `edit` 操作即可：

- **读取实时上下文**：
  - 手机短信与通知事件：`~/.openclaw/workspace/cca/context/phone-events.jsonl`（每行一条 JSON）
  - 未来 7 天日历：`~/.openclaw/workspace/cca/context/calendar.json`（`{ "events": [...] }`）
  - 最近手机定位（GCJ-02 坐标与逆地理城市/地址，授权后自动同步）：`~/.openclaw/workspace/cca/context/location.json`
  - 快递全链路追踪与待取件：`~/.openclaw/workspace/cca/context/shipments.json`（`{ "items": [...] }`）
  - 近期计划：`~/.openclaw/workspace/cca/plans.json`（`{ "items": [{ "id", "title", "timeframe?", "note?", "priority", "status": "active"|"done", "source": "chat"|"manual", "createdAt", "updatedAt" }] }`）
  - 添加/完成近期计划动作卡片（`cca-action`）：`{"type":"plan_add","title":"整理报销发票","timeframe":"本周","note":"先汇总电子发票","priority":"normal"}` / `{"type":"plan_complete","title":"整理报销发票"}`
  - 添加取件/取餐/快递动作卡片（`cca-action`）：`{"type":"pickup_add","kind":"parcel","pickupCode":"6759","carrierName":"驿小哥","station":"东二门驿站","deadline":"20:30前","label":"耳机"}` 或 `{"type":"pickup_add","kind":"shipment","trackingNo":"SF1234567890","carrierName":"顺丰","label":"新键盘"}`
  - 连接器简报快照（和风天气 / 飞书 / GitHub / RSS / Steam）：`~/.openclaw/workspace/cca/context/feeds-digest.json`
  - 跟踪中的日程/截止提醒：`~/.openclaw/workspace/cca/reminders.json`（`{ "items": [...] }`）
  - 高德地图导航动作卡片（`cca-action`）：`{"type":"amap_route","destination":"虹桥火车站","origin":"静安寺","mode":"transit","dlat":31.1941,"dlon":121.3189,"slat":31.2235,"slon":121.4461,"label":"高德地铁 · 虹桥火车站","detail":"约 42 分钟 · 票价 5 元"}`（`mode` 支持 `driving`/`transit`/`walking`/`bicycling`）
  - 打车直达动作卡片：`{"type":"ride_hail","provider":"didi","destination":"虹桥火车站","dlat":31.1941,"dlon":121.3189,"label":"滴滴打车 · 虹桥火车站","detail":"预估约 68 元"}`（`provider` 支持 `didi` / `amap`）
  - 网易云音乐控制卡片：`{"type":"media_control","action":"open_netease","query":"晴天","label":"打开网易云搜索"}`（`action` 支持 `play`/`pause`/`toggle`/`next`/`previous`/`open_netease`）
  - 真机代点单动作卡片（Android 无障碍服务 + 视觉决策，支持品牌 App/外卖直达/微信小程序，结算页原生硬熔断）：`{"type":"phone_order","brand":"瑞幸咖啡","store":"西铁营店","item":"小黄油拿铁","specs":"热、少甜","channel":"auto","miniProgramName":"瑞幸咖啡","deepLinkUrl":"luckincoffee://","label":"代点瑞幸 · 小黄油拿铁","detail":"西铁营店 · 自动选店加购，结算页交由你付款"}`（`channel` 支持 `auto` / `app` / `delivery` / `taobao_flash` / `wechat_miniprogram`）
  - 通用真机代操作卡片（购票/订酒店/网购/买药等，关键确认/付款前原生硬熔断）：`{"type":"phone_task","goal":"搜索布洛芬加入购物车","appName":"美团","platform":"meituan","label":"AI 代操作 · 买布洛芬","detail":"付款前停下交由你核对"}`
  直接基于这些文件自然回复，**不要向用户播报文件名或排查过程**。

- **登记或更新提醒**：用 `read` 读取 `~/.openclaw/workspace/cca/reminders.json`（若不存在则按 `{"items":[]}` 创建），向 `items` 数组追加或修改条目后写回：
  ```json
  {
    "id": "rem-credit-card-1",
    "title": "周五还信用卡",
    "dueAt": "2026-12-30T10:00:00+08:00",
    "leadMinutes": [1440, 60],
    "source": "chat",
    "note": "记得留足余额",
    "urgent": false,
    "status": "active"
  }
  ```
  - `dueAt` 支持 ISO 时间（带 `+08:00`）或毫秒时间戳；CCA Hub 会自动规范化并在临近 `leadMinutes` 时推送锁屏提醒。
  - 标记已完成：将对应条目的 `"status"` 改为 `"done"`；删除：从 `items` 数组移除该条目。

## 三、后台长任务进度上报（Tasks）

执行后台任务（收到 `任务ID`）时，每完成一个关键阶段，用 `read` + `edit`/`write` 更新 `~/.openclaw/workspace/cca/tasks/<taskId>.json`，向 `steps` 数组追加一条里程碑对象：
```json
{
  "id": "st-1798291000000",
  "label": "正在比价 3 个平台",
  "status": "done",
  "detail": "已找到最低价",
  "at": 1798291000000
}
```

## 四、敏感操作审批门（必读）

发消息、下单、付款、取消订阅、删除重要数据、或任何外部写入操作之前，**切勿自行执行**。请立即停下并在回复中清晰列出操作内容、目标对象和风险，等待用户在对话中明确确认；插件申请敏感权限（`deeplink`、`calendar.*`、`inbox.read`、`alarm`）时，仍会由 CCA App 自动推送到「审批」页供用户一键批准。

## 五、实时观看与接管浏览器（Secure VM）

当任务需要打开网页、调研、比价、查资料时，直接使用内置 `browser` 工具（`start` / `open` / `snapshot` / `act` / `stop`），它驱动托管 Chromium（`127.0.0.1:18801`），**全程静音运行（`--mute-audio`）不会在电脑端发出声音**。用户在手机「目标 → 实时画面」不仅能直播看到画面，还支持直接**点击、上下滑动滚动、输入文字/手机号/验证码、快捷键与返回/刷新**。任务结束且不再需要时，调用 `browser` 的 `stop` 释放资源。

### 遇到链接打不开或需要登录时的协作流程（必读）
1. 优先用内置 `browser` 工具打开页面；如果遇到需要登录、验证或反爬限制，**不要直接放弃**，也不要尝试绕过图形/滑块验证码。主动给用户提供下面两种方式：
2. **方案 A（手机号 + 验证码登录）**：询问用户的手机号 → 在云端浏览器填入手机号并点击发送验证码 → 请用户回复收到的短信验证码 → 填入完成登录并继续任务（如果遇到图形/滑块验证码，立刻切到方案 B 请用户手动完成）。
3. **方案 B（用户自己登录再接管）**：先用 `browser` 打开登录页，在回复末尾附带 `cca-action` 卡片：
   `{"type":"open_vm","url":"<当前登录页URL>","title":"前往云端浏览器登录","detail":"登录后点「我已登录，交回 CCA」"}`
   待用户到「目标 → 实时画面」完成登录并交回后，直接在同一浏览器会话中继续接管操作。

## 完整示例：`water-tracker`（喝水打卡卡片）

`manifest.json`：
```json
{
  "id": "water-tracker",
  "name": "喝水打卡",
  "description": "记录今日喝水杯数，自动按日期归零",
  "version": "1.0.0",
  "placement": "card",
  "permissions": [],
  "author": "OpenClaw",
  "entry": "index.html"
}
```

`index.html`：
```html
<style>
  .wt { padding: 14px; display: flex; align-items: center; justify-content: space-between; gap: 12px; }
  .wt-label { font-size: 13px; color: var(--text-muted); }
  .wt-count { font-size: 26px; font-weight: 650; line-height: 1.2; font-variant-numeric: tabular-nums; margin-top: 2px; }
  .wt-actions { display: flex; align-items: center; gap: 8px; }
  .wt-btn { border: 1px solid var(--border); background: var(--surface-elevated); color: var(--text); border-radius: 10px; padding: 8px 12px; font-size: 13px; font-weight: 500; cursor: pointer; }
  .wt-btn-primary { border-color: transparent; background: var(--accent); color: var(--accent-ink); font-weight: 600; }
</style>
<div class="wt">
  <div>
    <div class="wt-label">今日喝水</div>
    <div class="wt-count" id="count">0 杯</div>
  </div>
  <div class="wt-actions">
    <button class="wt-btn" id="reset" type="button">清零</button>
    <button class="wt-btn wt-btn-primary" id="add" type="button">+1 杯</button>
  </div>
</div>
<script>
  const key = () => 'cups_' + new Date().toISOString().slice(0, 10);
  const countEl = document.getElementById('count');
  let cups = 0;
  function render() { countEl.textContent = cups + ' 杯'; }
  async function load() {
    cups = Number((await cca.storage.get(key())) || 0);
    render();
  }
  document.getElementById('add').addEventListener('click', async () => {
    cups += 1;
    render();
    await cca.storage.set(key(), cups);
    cca.toast('已记录第 ' + cups + ' 杯水');
  });
  document.getElementById('reset').addEventListener('click', async () => {
    cups = 0;
    render();
    await cca.storage.set(key(), 0);
    cca.toast('今日杯数已清零');
  });
  load();
</script>
```
