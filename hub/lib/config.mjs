
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';

export const HOST = '127.0.0.1';
export const PORT = Number(process.env.CCA_HUB_PORT || 18791);
export const HOME = os.homedir();
export const WORKSPACE_ROOT = process.env.OPENCLAW_WORKSPACE || path.join(HOME, '.openclaw', 'workspace');
export const OPENCLAW_CONFIG = process.env.OPENCLAW_CONFIG || path.join(HOME, '.openclaw', 'openclaw.json');
export const OPENCLAW_URL = process.env.OPENCLAW_URL || 'http://127.0.0.1:18790';
export const OPENCLAW_BIN = process.env.OPENCLAW_BIN || 'openclaw';
export const CDP_URL = process.env.OPENCLAW_CDP_URL || 'http://127.0.0.1:18801';
export const CCA_ROOT = process.env.CCA_ROOT || path.join(WORKSPACE_ROOT, 'cca');

export const PLUGINS_DIR = path.join(CCA_ROOT, 'plugins');
export const PLUGIN_DATA_DIR = path.join(CCA_ROOT, 'plugin-data');
export const INBOX_DIR = path.join(CCA_ROOT, 'inbox');
export const INBOX_DONE_DIR = path.join(INBOX_DIR, '.done');
export const CONTEXT_DIR = path.join(CCA_ROOT, 'context');
export const EVENTS_LOG = path.join(CONTEXT_DIR, 'phone-events.jsonl');
export const ECOSYSTEM_EVENTS_LOG = path.join(CONTEXT_DIR, 'ecosystem-events.jsonl');
export const CALENDAR_PATH = path.join(CONTEXT_DIR, 'calendar.json');
export const LOCATION_CONTEXT_PATH = path.join(CONTEXT_DIR, 'location.json');
export const SHIPMENTS_PATH = path.join(CONTEXT_DIR, 'shipments.json');
export const FEEDS_DIGEST_PATH = path.join(CONTEXT_DIR, 'feeds-digest.json');
export const REMINDERS_PATH = path.join(CCA_ROOT, 'reminders.json');
export const PLANS_PATH = path.join(CCA_ROOT, 'plans.json');
export const PROACTIVE_CONFIG_PATH = path.join(CCA_ROOT, 'proactive-config.json');
export const PROACTIVE_STATE_PATH = path.join(CCA_ROOT, 'proactive-state.json');
export const PROACTIVE_WATCH_INTERVAL_MS = Math.max(30_000, Number(process.env.CCA_PROACTIVE_INTERVAL_MS || 60_000));

export const DEFAULT_PROACTIVE_CONFIG = {
  enabled: true,
  quietHoursEnabled: true,
  quietStart: '23:00',
  quietEnd: '07:30',
  morningWeatherEnabled: true,
  morningWeatherTime: '07:50',
  weatherCity: '',
  rainAlertEnabled: true,
  bedtimeEnabled: true,
  bedtimeTime: '22:45',
  parcelInstantEnabled: true,
  parcelFollowupEnabled: true,
  parcelFollowupTime: '18:15',
  hydrationEnabled: false,
  hydrationIntervalMinutes: 120,
  hydrationStart: '09:30',
  hydrationEnd: '18:30',
  scheduleEnabled: true,
  travelAndBillEnabled: true,
};

export const REMINDER_CATEGORIES = new Set(['schedule', 'weather', 'sleep', 'parcel', 'health', 'bill', 'travel', 'habit', 'other']);
export const REMINDER_REPEATS = new Set(['none', 'daily', 'weekdays', 'weekends', 'weekly', 'monthly']);
export const INBOX_CATEGORIES = new Set(['schedule', 'weather', 'sleep', 'parcel', 'health', 'bill', 'travel', 'food', 'briefing', 'habit', 'general']);
export const HHMM_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
export const RAIN_CHECK_INTERVAL_MS = 30 * 60_000;
export const WEATHER_CACHE_TTL_MS = 15 * 60_000;
export const OPEN_METEO_GEOCODE_CACHE = new Map();

export const TASKS_DIR = path.join(CCA_ROOT, 'tasks');
export const APPROVALS_DIR = path.join(CCA_ROOT, 'approvals');
export const BRIEFINGS_DIR = path.join(CCA_ROOT, 'briefings');
export const BRIEFING_CONFIG_PATH = path.join(BRIEFINGS_DIR, 'config.json');
export const BRIEFING_LATEST_PATH = path.join(BRIEFINGS_DIR, 'latest.json');
export const BRIEFING_STATE_PATH = path.join(BRIEFINGS_DIR, 'state.json');
export const CONNECTORS_PATH = path.join(CCA_ROOT, 'connectors.json');
export const TRASH_DIR = path.join(CCA_ROOT, '.trash');
export const UPLOADS_DIR = path.join(CCA_ROOT, 'uploads');
export const APK_DIR = process.env.CCA_APK_DIR || path.join(path.dirname(new URL(import.meta.url).pathname), '..', '..', 'dist-apk');
export const APK_PATH = path.join(APK_DIR, 'CCA-debug.apk');
export const APK_META_PATH = path.join(APK_DIR, 'latest.json');

export const ID_RE = /^[a-z0-9][a-z0-9-]{1,48}$/;
export const MAX_HTML_BYTES = 256 * 1024;
export const MAX_PLUGIN_DATA_BYTES = 512 * 1024;
export const MAX_BODY_BYTES = 768 * 1024;
export const MAX_UPLOAD_BODY_BYTES = 16 * 1024 * 1024;
export const MAX_MEMORY_BYTES = 64 * 1024;
export const MAX_EVENTS_LINES = 300;
export const KNOWN_PERMISSIONS = new Set([
  'assistant',
  'notify',
  'deeplink',
  'calendar.read',
  'calendar.write',
  'inbox.read',
  'alarm',
  'reminders',
  'tasks',
  'plugins.bridge',
]);

export const MEMORY_FILES = {
  user: 'USER.md',
  memory: 'MEMORY.md',
  soul: 'SOUL.md',
  identity: 'IDENTITY.md',
};

export const DEFAULT_BRIEFING_CONFIG = {
  enabled: true,
  morningTime: '08:00',
  eveningTime: '21:00',
  includeTasks: true,
  includeEvents: true,
  includeMemory: true,
};

export const DEFAULT_CONNECTORS = [
  // 出行打车
  {
    id: 'amap-ride',
    name: '高德打车 (MCP 直连)',
    category: '出行打车',
    access: 'approve',
    account: '',
    note: '聚合多家网约车实时估价、叫车、预约、查单与取消（需本人高德 App 开免密）',
    config: {
      apiKey: '',
      reuseAmapKey: 'true',
      customUrl: '',
    },
  },
  {
    id: 'didi-ride',
    name: '滴滴出行 (MCP 直连)',
    category: '出行打车',
    access: 'approve',
    account: '',
    note: '特快/快车/专车估价、直接发单、查司机实时位置与取消订单',
    config: {
      apiKey: '',
      customUrl: '',
    },
  },
  {
    id: 'amap',
    name: '高德地图 (路线与路况)',
    category: '出行打车',
    access: 'auto',
    account: '',
    note: '路线规划、实时路况、周边检索、天气与一键拉起高德导航',
    config: {
      apiKey: '',
      defaultCity: '',
    },
  },
  {
    id: 'travel-ride',
    name: '出行App与兜底代叫',
    category: '出行打车',
    access: 'auto',
    account: '',
    note: '无 MCP 时自动兜底拉起滴滴/高德/12306/航旅/携程或走真机代叫',
    config: {
      preferredRide: 'didi',
    },
  },
  // 餐饮点单
  {
    id: 'luckin-mcp',
    name: '瑞幸咖啡 (MCP 直连)',
    category: '餐饮点单',
    access: 'approve',
    account: '',
    note: '查附近门店、逛菜单、选规格预览价格、下草稿单与查取餐码',
    config: {
      token: '',
      customUrl: '',
    },
  },
  {
    id: 'mcd-mcp',
    name: '麦当劳中国 (MCP 直连)',
    category: '餐饮点单',
    access: 'approve',
    account: '',
    note: '查门店、领券/查积分券、看餐品营养热量、麦乐送与到店取餐点单',
    config: {
      token: '',
      customUrl: '',
    },
  },
  {
    id: 'food-pickup',
    name: '外卖与餐饮取餐码 (饿了么 / 瑞幸 / 肯德基等)',
    category: '餐饮点单',
    access: 'auto',
    account: '',
    note: '支持短信、微信小程序及餐饮/外卖通知锁屏大字置顶（微信消息仅本地不送大模型）',
    config: {
      lockscreenBigCode: 'true',
    },
  },
  // 差旅票务
  {
    id: 'train-12306',
    name: '12306 火车票 (MCP 免密)',
    category: '差旅票务',
    access: 'off',
    account: '',
    note: '免账号免 Key 实时查余票、经停站与中转换乘方案（需本机 npx）',
    config: {
      customUrl: '',
    },
  },
  {
    id: 'variflight-mcp',
    name: '飞常准航班 (MCP 直连)',
    category: '差旅票务',
    access: 'auto',
    account: '',
    note: '实时航班动态、延误与登机口、机场天气、飞行轨迹与机票价格',
    config: {
      apiKey: '',
      customUrl: '',
    },
  },
  {
    id: 'fliggy-travel',
    name: '飞猪旅行 (MCP 直连)',
    category: '差旅票务',
    access: 'auto',
    account: '',
    note: '机票、酒店、火车票与目的地玩乐检索及行程规划',
    config: {
      apiKey: '',
      customUrl: '',
    },
  },
  // 生活服务
  {
    id: 'qweather',
    name: '和风天气 (分钟级降雨与指数)',
    category: '生活服务',
    access: 'auto',
    account: '',
    note: '实时天气、2 小时分钟级降雨预警、空气质量与穿衣指数',
    config: {
      apiKey: '',
      apiHost: '',
      defaultCity: '',
    },
  },
  {
    id: 'express-track',
    name: '快递全链路 (快递100 / 菜鸟 / 丰巢 / 顺丰)',
    category: '生活服务',
    access: 'auto',
    account: '',
    note: '自动提取短信单号并盯派送预警；填入快递100 Key 可同步启用 MCP 查运费/时效',
    config: {
      key: '',
      customer: '',
      phoneTail: '',
      mcpEnabled: 'true',
    },
  },
  {
    id: 'shopping-cn',
    name: '国内电商与比价',
    category: '生活服务',
    access: 'approve',
    account: '淘宝 / 京东 / 美团',
    note: '浏览器检索与加购，下单付款前强制经 Sentinel 审批',
  },
  // 办公与日程
  {
    id: 'calendar-sync',
    name: '系统与云端日历',
    category: '办公与日程',
    access: 'approve',
    account: 'Android 本机日历',
    note: '读取日程用于早晚简报，新增日程前请求确认',
  },
  {
    id: 'feishu',
    name: '飞书 (日程 / 任务 / 机器人)',
    category: '办公与日程',
    access: 'read',
    account: '',
    note: '读取飞书日程与待办任务，支持群机器人 Webhook 推送',
    config: {
      appId: '',
      appSecret: '',
      webhookUrl: '',
      calendarId: 'primary',
    },
  },
  {
    id: 'email-imap',
    name: '邮箱 (Gmail / QQ / 163)',
    category: '办公与日程',
    access: 'read',
    account: '',
    note: '扫描账单、验证码之外的行程与重要邮件',
  },
  {
    id: 'im-channels',
    name: '微信 / IM 消息通道',
    category: '办公与日程',
    access: 'read',
    account: '',
    note: '接收提醒与摘要，对外发消息前需经 Sentinel 审批',
  },
  // 影音与资讯
  {
    id: 'netease-music',
    name: '网易云音乐 (媒体感知与控制)',
    category: '影音与资讯',
    access: 'auto',
    account: '',
    note: '对话上方悬浮播放条/小球，实时显示正在播放并支持切歌控制',
  },
  {
    id: 'rss',
    name: 'RSS / RSSHub 订阅源',
    category: '影音与资讯',
    access: 'auto',
    account: '',
    note: '公众号、UP 主、论文与博客更新源，自动汇入早晚简报',
    config: {
      urls: '',
      maxPerFeed: '3',
    },
  },
  {
    id: 'steam',
    name: 'Steam (愿望单与打折提醒)',
    category: '影音与资讯',
    access: 'auto',
    account: '',
    note: '监控关注游戏与公开愿望单降价打折，汇入早晚简报',
    config: {
      apiKey: '',
      steamId: '',
      watchAppIds: '',
    },
  },
  {
    id: 'github',
    name: 'GitHub (PR / Actions CI / 通知)',
    category: '影音与资讯',
    access: 'read',
    account: '',
    note: '监控未读通知、待处理 PR 和失败的 CI，汇入早晚简报',
    config: {
      token: '',
      repos: '',
    },
  },
  // 系统与自动化
  {
    id: 'browser-vm',
    name: '云端浏览器 (Secure VM)',
    category: '系统与自动化',
    access: 'auto',
    account: 'Chrome CDP :18801',
    note: '用于网页调研、填表与实时画面直播观看',
  },
  {
    id: 'daily-briefing',
    name: '早晚主动简报',
    category: '系统与自动化',
    access: 'auto',
    account: '08:00 / 21:00 (Asia/Shanghai)',
    note: '汇总任务进度、短信取件、近期记忆并推送手机',
  },
];


export const VM_IDLE_TIMEOUT_MS = Number(process.env.CCA_VM_IDLE_MS || 5 * 60_000);
export const VM_POST_TASK_GRACE_MS = Number(process.env.CCA_VM_TASK_GRACE_MS || 60_000);

export async function ensureDirs() {
  await Promise.all([
    fs.mkdir(WORKSPACE_ROOT, { recursive: true }),
    fs.mkdir(PLUGINS_DIR, { recursive: true }),
    fs.mkdir(PLUGIN_DATA_DIR, { recursive: true }),
    fs.mkdir(INBOX_DONE_DIR, { recursive: true }),
    fs.mkdir(CONTEXT_DIR, { recursive: true }),
    fs.mkdir(TASKS_DIR, { recursive: true }),
    fs.mkdir(APPROVALS_DIR, { recursive: true }),
    fs.mkdir(BRIEFINGS_DIR, { recursive: true }),
    fs.mkdir(TRASH_DIR, { recursive: true }),
    fs.mkdir(UPLOADS_DIR, { recursive: true }),
  ]);
}
