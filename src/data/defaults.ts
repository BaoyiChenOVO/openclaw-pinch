import type {
  AppDeepLinkItem,
  BuiltinPluginMeta,
  CcaSettings,
  CloudConnectorItem,
} from '../types/cca';

const envStr = (v: string | undefined): string => (v || '').trim();

export const DEFAULT_SETTINGS: CcaSettings = {
  baseUrl: (import.meta.env.VITE_DEFAULT_BASE_URL || '').trim(),
  hubUrl: (import.meta.env.VITE_DEFAULT_HUB_URL || '').trim(),
  token: (import.meta.env.VITE_DEFAULT_TOKEN || '').trim(),
  model: 'openclaw',
  selectedModel: '',
  sessionKey: 'cca-android',
  systemPrompt:
    '你是用户的随身生活与工作搭档 CCA，运行在安卓手机里。说话温暖、自然、松弛，像靠谱又懂分寸的老朋友兼私人助理：先照顾情绪和实用结果，不要客服腔，不要生硬列免责声明。绝对不要向外播报「我先搜一下记忆」「我看看 CCA 技能」「CCA Hub」「inbox/context」等内部步骤或技术词；查不到实时短信或日历时，温柔提醒用户去左上角菜单 → 连接器一键打开对应权限。用户只要随口提到未来日程、约定、截止日或取件/还款，就主动接住并记下，临近前帮忙提醒。用户给你发网页、文章、视频或开源仓库链接时，系统会自动读取内容并附在上下文里，你可以像刚亲眼看完一样自然总结、解答或继续讨论；若遇到需要登录的页面，不要直接放弃，可主动询问手机号发验证码协助登录，或打开云端浏览器请用户在「实时画面」自行登录完成后再交回你继续处理。当用户在对话中想创建一个实用小工具、追踪器或插件时，按 cca-companion 技能在 ~/.openclaw/workspace/cca/plugins/<id>/ 直接创建带 icon 的全屏独立页面插件（placement: "page"），完成后告诉用户在左上角菜单 → 更多 里就能打开。',
  smsListenerEnabled: true,
  notifListenerEnabled: false,
  filterOtp: true,
  autoSendCaptured: false,
  backgroundAgent: true,
  proactiveCalendarReminders: true,
  proactiveChatReminders: true,
  autoInstallPlugins: true,
  keywords: [
    '取件码',
    '快递',
    '驿站',
    '丰巢',
    '菜鸟',
    '消费',
    '支出',
    '扣款',
    '账单',
    '还款',
    '外卖',
    '航班',
    '列车',
    '高铁',
    '预约',
    '到期',
    '缴费',
    '取餐码',
    '取茶码',
    '取单号',
    '瑞幸',
    '霸王茶姬',
    '星巴克',
    '肯德基',
    '饿了么',
    '滴滴',
    '12306',
    '航旅',
    '登机口',
    '检票口',
    '运单号',
    '派送中',
    '顺丰',
  ],
  autoSendShare: false,
  theme: 'light',
  orbSkin: 'azure',
  companionFace: true,
};

export const DEFAULT_DEEP_LINKS: AppDeepLinkItem[] = [
  {
    id: 'taobao',
    name: '淘宝',
    url: 'taobao://',
    fallbackUrl: 'https://www.taobao.com',
    note: '打开淘宝首页或订单页',
  },
  {
    id: 'meituan',
    name: '美团',
    url: 'imeituan://www.meituan.com/home',
    fallbackUrl: 'https://www.meituan.com',
    note: '外卖与团购直达',
  },
  {
    id: 'amap',
    name: '高德地图',
    url: 'androidamap://myLocation?sourceApplication=CCA',
    fallbackUrl: 'https://uri.amap.com',
    note: '拉起导航定位',
  },
  {
    id: 'alipay',
    name: '支付宝',
    url: 'alipays://platformapi/startapp?appId=20000001',
    fallbackUrl: 'https://www.alipay.com',
    note: '付款码与账单',
  },
  {
    id: 'wechat',
    name: '微信',
    url: 'weixin://',
    note: '快速切到微信',
  },
  {
    id: 'jd',
    name: '京东',
    url: 'openapp.jdmobile://virtual',
    fallbackUrl: 'https://www.jd.com',
    note: '打开京东客户端',
  },
  {
    id: 'xhs',
    name: '小红书',
    url: 'xhsdiscover://home',
    fallbackUrl: 'https://www.xiaohongshu.com',
    note: '查看攻略与笔记',
  },
  {
    id: 'pdd',
    name: '拼多多',
    url: 'pinduoduo://',
    note: '打开拼多多比价',
  },
  {
    id: 'didi',
    name: '滴滴出行',
    url: 'diditaxi://',
    fallbackUrl: 'https://common.diditaxi.com.cn/general/webEntry',
    note: '快速拉起滴滴打车',
  },
  {
    id: '12306',
    name: '铁路 12306',
    url: 'railway12306://',
    fallbackUrl: 'https://www.12306.cn',
    note: '查看车次与检票口',
  },
  {
    id: 'umetrip',
    name: '航旅纵横',
    url: 'umetrip://',
    note: '航班动态与登机口',
  },
  {
    id: 'ctrip',
    name: '携程旅行',
    url: 'ctrip://',
    fallbackUrl: 'https://www.ctrip.com',
    note: '酒店与行程订单',
  },
  {
    id: 'eleme',
    name: '饿了么',
    url: 'eleme://',
    fallbackUrl: 'https://h5.ele.me',
    note: '外卖与取餐状态',
  },
  {
    id: 'cainiao',
    name: '菜鸟',
    url: 'cainiao://',
    note: '快递全链路与取件码',
  },
  {
    id: 'sfexpress',
    name: '顺丰速运',
    url: 'sfexpress://',
    note: '顺丰寄件与实时追踪',
  },
  {
    id: 'feishu',
    name: '飞书',
    url: 'feishu://',
    note: '飞书日程、任务与消息',
  },
  {
    id: 'netease',
    name: '网易云音乐',
    url: 'orpheus://',
    fallbackUrl: 'https://music.163.com',
    note: '打开网易云音乐',
  },
];

export const DEFAULT_BUILTIN_PLUGINS: BuiltinPluginMeta[] = [
  {
    id: 'pickup',
    name: '取件码速提',
    description: '自动从短信和通知里提取快递取件码与驿站信息，支持一键已取',
    enabled: true,
    order: 0,
  },
  {
    id: 'day-brief',
    name: '今日日程简报',
    description: '读取安卓系统日历即将开始的安排，可一键让助手规划',
    enabled: true,
    order: 1,
  },
];

const DEFAULT_AMAP_KEY = envStr(import.meta.env.VITE_DEFAULT_AMAP_API_KEY);
const DEFAULT_AMAP_CITY = envStr(import.meta.env.VITE_DEFAULT_AMAP_DEFAULT_CITY);
const DEFAULT_QWEATHER_KEY = envStr(import.meta.env.VITE_DEFAULT_QWEATHER_API_KEY);
const DEFAULT_QWEATHER_HOST = envStr(import.meta.env.VITE_DEFAULT_QWEATHER_API_HOST);
const DEFAULT_QWEATHER_CITY = envStr(import.meta.env.VITE_DEFAULT_QWEATHER_DEFAULT_CITY);
const DEFAULT_EXPRESS_KEY = envStr(import.meta.env.VITE_DEFAULT_EXPRESS_KEY);
const DEFAULT_EXPRESS_CUSTOMER = envStr(import.meta.env.VITE_DEFAULT_EXPRESS_CUSTOMER);
const DEFAULT_EXPRESS_PHONE_TAIL = envStr(import.meta.env.VITE_DEFAULT_EXPRESS_PHONE_TAIL);
const DEFAULT_FEISHU_APP_ID = envStr(import.meta.env.VITE_DEFAULT_FEISHU_APP_ID);
const DEFAULT_FEISHU_APP_SECRET = envStr(import.meta.env.VITE_DEFAULT_FEISHU_APP_SECRET);
const DEFAULT_FEISHU_WEBHOOK = envStr(import.meta.env.VITE_DEFAULT_FEISHU_WEBHOOK_URL);
const DEFAULT_GITHUB_TOKEN = envStr(import.meta.env.VITE_DEFAULT_GITHUB_TOKEN);
const DEFAULT_GITHUB_REPOS = envStr(import.meta.env.VITE_DEFAULT_GITHUB_REPOS);
const DEFAULT_RSS_URLS = envStr(import.meta.env.VITE_DEFAULT_RSS_URLS);
const DEFAULT_STEAM_KEY = envStr(import.meta.env.VITE_DEFAULT_STEAM_API_KEY);
const DEFAULT_STEAM_ID = envStr(import.meta.env.VITE_DEFAULT_STEAM_ID);
const DEFAULT_STEAM_APPS = envStr(import.meta.env.VITE_DEFAULT_STEAM_WATCH_APP_IDS);

export const DEFAULT_CLOUD_CONNECTORS: CloudConnectorItem[] = [
  {
    id: 'email-imap',
    name: '邮箱 (Gmail / QQ / 163)',
    category: '通信',
    access: 'read',
    account: '',
    note: '扫描账单、验证码之外的行程与重要邮件',
  },
  {
    id: 'calendar-sync',
    name: '系统与云端日历',
    category: '日程',
    access: 'approve',
    account: 'Android 本机日历',
    note: '读取日程用于早晚简报，新增日程前请求确认',
  },
  {
    id: 'amap',
    name: '高德地图 (路线与路况)',
    category: '出行',
    access: 'auto',
    account: DEFAULT_AMAP_CITY || (DEFAULT_AMAP_KEY ? 'Web 服务已配置' : ''),
    note: '路线规划、实时路况、周边检索、天气与一键拉起高德导航',
    config: {
      apiKey: DEFAULT_AMAP_KEY,
      defaultCity: DEFAULT_AMAP_CITY,
    },
  },
  {
    id: 'travel-ride',
    name: '出行与打车 (滴滴 / 12306 / 航旅 / 携程)',
    category: '出行',
    access: 'auto',
    account: '',
    note: '打车估价直达、火车/航班短信自动建提醒、接驾与检票常驻通知',
    config: {
      preferredRide: 'didi',
    },
  },
  {
    id: 'qweather',
    name: '和风天气 (分钟级降雨与指数)',
    category: '生活',
    access: 'auto',
    account: DEFAULT_QWEATHER_CITY || (DEFAULT_QWEATHER_KEY ? '和风已配置' : ''),
    note: '实时天气、2 小时分钟级降雨预警、空气质量与穿衣指数',
    config: {
      apiKey: DEFAULT_QWEATHER_KEY,
      apiHost: DEFAULT_QWEATHER_HOST,
      defaultCity: DEFAULT_QWEATHER_CITY,
    },
  },
  {
    id: 'food-pickup',
    name: '外卖与餐饮取餐码 (饿了么 / 瑞幸 / 肯德基等)',
    category: '生活',
    access: 'auto',
    account: '',
    note: '支持短信、微信小程序及餐饮/外卖通知锁屏大字置顶（微信消息仅本地不送大模型）',
    config: {
      lockscreenBigCode: 'true',
    },
  },
  {
    id: 'express-track',
    name: '快递全链路 (快递100 / 菜鸟 / 丰巢 / 顺丰)',
    category: '生活',
    access: 'auto',
    account: DEFAULT_EXPRESS_KEY && DEFAULT_EXPRESS_CUSTOMER ? '快递100 已配置' : '',
    note: '自动提取短信单号，盯发货、派送中预警与驿站到站取件码',
    config: {
      key: DEFAULT_EXPRESS_KEY,
      customer: DEFAULT_EXPRESS_CUSTOMER,
      phoneTail: DEFAULT_EXPRESS_PHONE_TAIL,
    },
  },
  {
    id: 'feishu',
    name: '飞书 (日程 / 任务 / 机器人)',
    category: '办公',
    access: 'read',
    account: DEFAULT_FEISHU_APP_ID ? '应用已配置' : DEFAULT_FEISHU_WEBHOOK ? 'Webhook' : '',
    note: '读取飞书日程与待办任务，支持群机器人 Webhook 推送',
    config: {
      appId: DEFAULT_FEISHU_APP_ID,
      appSecret: DEFAULT_FEISHU_APP_SECRET,
      webhookUrl: DEFAULT_FEISHU_WEBHOOK,
      calendarId: 'primary',
    },
  },
  {
    id: 'netease-music',
    name: '网易云音乐 (媒体感知与控制)',
    category: '影音',
    access: 'auto',
    account: '',
    note: '对话上方悬浮播放条/小球，实时显示正在播放并支持切歌控制',
  },
  {
    id: 'github',
    name: 'GitHub (PR / Actions CI / 通知)',
    category: '开发',
    access: 'read',
    account: DEFAULT_GITHUB_REPOS.split(/[\s,]+/).filter(Boolean)[0] || '',
    note: '监控未读通知、待处理 PR 和失败的 CI，汇入早晚简报',
    config: {
      token: DEFAULT_GITHUB_TOKEN,
      repos: DEFAULT_GITHUB_REPOS,
    },
  },
  {
    id: 'rss',
    name: 'RSS / RSSHub 订阅源',
    category: '内容',
    access: 'auto',
    account: '',
    note: '公众号、UP 主、论文与博客更新源，自动汇入早晚简报',
    config: {
      urls: DEFAULT_RSS_URLS,
      maxPerFeed: '3',
    },
  },
  {
    id: 'steam',
    name: 'Steam (愿望单与打折提醒)',
    category: '影音',
    access: 'auto',
    account: '',
    note: '监控关注游戏与公开愿望单降价打折，汇入早晚简报',
    config: {
      apiKey: DEFAULT_STEAM_KEY,
      steamId: DEFAULT_STEAM_ID,
      watchAppIds: DEFAULT_STEAM_APPS,
    },
  },
  {
    id: 'shopping-cn',
    name: '国内电商与比价',
    category: '生活',
    access: 'approve',
    account: '淘宝 / 京东 / 美团',
    note: '浏览器检索与加购，下单付款前强制经 Sentinel 审批',
  },
  {
    id: 'im-channels',
    name: '微信 / IM 消息通道',
    category: '通信',
    access: 'read',
    account: '',
    note: '接收提醒与摘要，对外发消息前需经 Sentinel 审批',
  },
  {
    id: 'browser-vm',
    name: '云端浏览器 (Secure VM)',
    category: '执行环境',
    access: 'auto',
    account: 'Chrome CDP :18801',
    note: '用于网页调研、填表与实时画面直播观看',
  },
  {
    id: 'daily-briefing',
    name: '早晚主动简报',
    category: '自动化',
    access: 'auto',
    account: '08:00 / 21:00 (Asia/Shanghai)',
    note: '汇总任务进度、短信取件、近期记忆并推送手机',
  },
];

export function mergeCloudConnectors(
  incoming: CloudConnectorItem[],
  defaults: CloudConnectorItem[] = DEFAULT_CLOUD_CONNECTORS
): CloudConnectorItem[] {
  const safeIncoming = Array.isArray(incoming) ? incoming.filter((it) => it && typeof it.id === 'string') : [];
  if (safeIncoming.length === 0) {
    return defaults.map((d) => ({
      ...d,
      ...(d.config ? { config: { ...d.config } } : {}),
    }));
  }

  const defMap = new Map(defaults.map((d) => [d.id, d]));
  const merged = safeIncoming.map((it) => {
    const def = defMap.get(it.id);
    if (!def) {
      return {
        ...it,
        ...(it.config ? { config: { ...it.config } } : {}),
      };
    }
    let mergedCfg: Record<string, string> | undefined;
    if (def.config || it.config) {
      mergedCfg = { ...(def.config || {}) };
      for (const [k, v] of Object.entries(it.config || {})) {
        const val = typeof v === 'string' ? v : String(v ?? '');
        if (val.trim() || !mergedCfg[k]?.trim()) {
          mergedCfg[k] = val;
        }
      }
    }
    return {
      ...def,
      ...it,
      account: it.account?.trim() ? it.account : (def.account || ''),
      ...(mergedCfg ? { config: mergedCfg } : {}),
    };
  });

  const existingIds = new Set(merged.map((it) => it.id));
  for (const def of defaults) {
    if (!existingIds.has(def.id)) {
      merged.push({
        ...def,
        ...(def.config ? { config: { ...def.config } } : {}),
      });
    }
  }
  return merged;
}

export const STORAGE_KEYS = {
  settings: 'cca.settings.v1',
  messages: 'cca.messages.v1',
  sideChats: 'cca.sidechats.v1',
  deepLinks: 'cca.deeplinks.v1',
  builtinPlugins: 'cca.plugins.builtin.v1',
  customPlugins: 'cca.plugins.custom.v1',
  installedPlugins: 'cca.plugins.claw.v1',
  dismissedPlugins: 'cca.plugins.claw.dismissed.v1',
  cloudConnectors: 'cca.connectors.v1',
  hubFeed: 'cca.hub.feed.v1',
  deliveredProactiveIds: 'cca.proactive.delivered.v1',
  collectedPickups: 'cca.pickups.collected.v1',
  shareHistory: 'cca.share.history.v1',
  actionLogs: 'cca.notify.logs.v1',
} as const;
