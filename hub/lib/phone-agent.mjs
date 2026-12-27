import fs from 'node:fs/promises';
import { OPENCLAW_CONFIG, OPENCLAW_URL } from './config.mjs';
import { broadcastSse } from './sse.mjs';
import { getAuthToken } from './utils.mjs';

let directConfigCache = null;
let directConfigCacheAt = 0;

async function resolveDirectVisionTarget(modelOverride) {
  try {
    const now = Date.now();
    if (!directConfigCache || now - directConfigCacheAt > 30_000) {
      const raw = await fs.readFile(OPENCLAW_CONFIG, 'utf8');
      directConfigCache = JSON.parse(raw);
      directConfigCacheAt = now;
    }
    const cfg = directConfigCache;
    const override = String(modelOverride || '').trim();
    const modelDef = cfg?.agents?.defaults?.model;
    const primary = typeof modelDef === 'string' ? modelDef : String(modelDef?.primary || '').trim();
    const targetRef = override.includes('/') ? override : primary;
    const slashIdx = targetRef.indexOf('/');
    if (slashIdx <= 0) return null;

    const providerName = targetRef.slice(0, slashIdx).trim();
    const modelId = targetRef.slice(slashIdx + 1).trim();
    if (!providerName || !modelId) return null;

    const provider = cfg?.models?.providers?.[providerName];
    if (!provider?.baseUrl) return null;
    if (provider.api && provider.api !== 'openai-completions') return null;

    return {
      url: String(provider.baseUrl).replace(/\/+$/, '') + '/chat/completions',
      apiKey: String(provider.apiKey || '').trim(),
      model: modelId,
      label: `${providerName}/${modelId}`,
    };
  } catch {
    return null;
  }
}

export const PAYMENT_PACKAGE_RE =
  /com\.eg\.android\.AlipayGphone|com\.unionpay|com\.mipay\.wallet|com\.huawei\.wallet|com\.nearme\.wallet|com\.vivo\.wallet/i;

export const PAYMENT_ACTIVITY_RE =
  /WalletPay|PayUI|PayPwd|Remittance|LuckMoney|WalletOfflineCoinPurse|MspWebActivity|FlyBird|Cashier|PaymentActivity|BiometricPrompt/i;

export const PAYMENT_ACTION_RE =
  /确认支付|立即支付|去支付|去付款|立即付款|确认付款|免密支付|极速支付|指纹支付|刷脸支付|面容支付|微信支付|支付宝支付|确认并支付|提交订单|支付\s*[¥￥]\s*\d|付款\s*[¥￥]\s*\d|立即买单/i;

export const CHECKOUT_CONTEXT_RE =
  /请输入支付密码|验证指纹支付|面容支付|确认付款金额|支付密码/i;

export const RIDE_CONFIRM_RE =
  /立即呼叫|确认呼叫|呼叫快车|呼叫特惠|呼叫专车|呼叫出租车|立即打车|确认打车|一键叫车|马上用车|确认叫车|呼叫网约车/i;

export const GENERAL_SENSITIVE_RE =
  /立即购买|确认预订|立即预订|确认下单|确认发送|确认删除|注销账号/i;

const ALLOWED_ACTIONS = new Set([
  'tap',
  'swipe',
  'input',
  'back',
  'wait',
  'handoff_payment',
  'handoff_confirm',
  'done',
  'need_user',
  'batch',
]);

const MAX_SESSIONS = 20;
const phoneAgentSessions = new Map();

function clampInt(val, min, max, fallback) {
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.round(n)));
}

function normalizeText(value, maxLen = 120) {
  return String(value ?? '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

function isTargetAlipay(brand) {
  return /支付宝|alipay/i.test(String(brand || ''));
}

export function isPaymentScreen({ packageName, activityName, uiNodes, brand } = {}) {
  const pkg = String(packageName || '').trim();
  const act = String(activityName || '').trim();

  if (act && PAYMENT_ACTIVITY_RE.test(act)) {
    return {
      blocked: true,
      reason: `检测到支付收银台界面（${act.split('.').pop() || act}）`,
    };
  }

  if (pkg && PAYMENT_PACKAGE_RE.test(pkg) && !isTargetAlipay(brand)) {
    return {
      blocked: true,
      reason: `检测到已进入支付应用（${pkg}）`,
    };
  }

  if (Array.isArray(uiNodes)) {
    for (const node of uiNodes) {
      const combined = `${node?.text || ''} ${node?.desc || ''}`.trim();
      if (combined && CHECKOUT_CONTEXT_RE.test(combined)) {
        return {
          blocked: true,
          reason: `检测到支付验证提示（${combined.slice(0, 24)}）`,
        };
      }
    }
  }

  return { blocked: false };
}

export function findUiNodesAtPoint(uiNodes, nx, ny, tolerance = 18) {
  if (!Array.isArray(uiNodes)) return [];
  const x = Number(nx);
  const y = Number(ny);
  if (!Number.isFinite(x) || !Number.isFinite(y)) return [];

  const matched = [];
  for (const node of uiNodes) {
    const b = node?.bounds;
    if (!Array.isArray(b) || b.length !== 4) continue;
    const x1 = Number(b[0]) - tolerance;
    const y1 = Number(b[1]) - tolerance;
    const x2 = Number(b[2]) + tolerance;
    const y2 = Number(b[3]) + tolerance;
    if (x >= x1 && x <= x2 && y >= y1 && y <= y2) {
      matched.push(node);
    }
  }
  return matched;
}

function checkSingleTapConflict(decision, uiNodes, taskType) {
  const targetHint = `${decision.targetText || ''} ${decision.reason || ''}`.trim();
  const nodesAtPoint = findUiNodesAtPoint(uiNodes, decision.x, decision.y, 18);
  const checkPattern = (re, kind) => {
    if (targetHint && re.test(targetHint)) {
      return { blocked: true, handoffAction: kind, reason: `拦截敏感动作：${targetHint.slice(0, 32)}` };
    }
    for (const node of nodesAtPoint) {
      const label = `${node?.text || ''} ${node?.desc || ''}`.trim();
      if (label && re.test(label)) {
        return { blocked: true, handoffAction: kind, reason: `拦截敏感按钮：${label.slice(0, 32)}` };
      }
    }
    return null;
  };

  const payHit = checkPattern(PAYMENT_ACTION_RE, 'handoff_payment');
  if (payHit) return payHit;

  if (taskType === 'ride_hail') {
    const rideHit = checkPattern(RIDE_CONFIRM_RE, 'handoff_confirm');
    if (rideHit) return { ...rideHit, reason: rideHit.reason.replace('敏感', '叫车确认') };
  } else if (taskType === 'general') {
    const genHit = checkPattern(GENERAL_SENSITIVE_RE, 'handoff_confirm');
    if (genHit) return genHit;
  }
  return null;
}

export function isPaymentActionBlocked({ packageName, activityName, uiNodes, brand, taskType = 'food_order', decision } = {}) {
  const screenCheck = isPaymentScreen({ packageName, activityName, uiNodes, brand });
  if (screenCheck.blocked) return { ...screenCheck, handoffAction: 'handoff_payment' };

  if (!decision) return { blocked: false };

  if (decision.action === 'batch' && Array.isArray(decision.actions)) {
    for (const sub of decision.actions) {
      if (sub && sub.action === 'tap') {
        const hit = checkSingleTapConflict(sub, uiNodes, taskType);
        if (hit) return hit;
      }
    }
    return { blocked: false };
  }

  if (decision.action !== 'tap') {
    return { blocked: false };
  }

  return checkSingleTapConflict(decision, uiNodes, taskType) || { blocked: false };
}

function extractFirstJsonObject(rawText) {
  const text = String(rawText || '').trim();
  if (!text) return null;

  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1].trim() : text;

  try {
    const direct = JSON.parse(candidate);
    if (direct && typeof direct === 'object' && !Array.isArray(direct)) return direct;
  } catch {
    // fall through to brace extraction
  }

  const start = candidate.indexOf('{');
  if (start === -1) return null;

  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < candidate.length; i++) {
    const ch = candidate[i];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (ch === '\\') {
      escaped = true;
      continue;
    }
    if (ch === '"') {
      inString = !inString;
      continue;
    }
    if (inString) continue;
    if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth === 0) {
        const slice = candidate.slice(start, i + 1);
        try {
          const parsed = JSON.parse(slice);
          if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
        } catch {
          return null;
        }
      }
    }
  }
  return null;
}

const BATCHABLE_ACTIONS = new Set(['tap', 'input', 'swipe', 'back', 'wait']);

function normalizeSingleAction(obj) {
  if (!obj || typeof obj !== 'object') return null;
  const action = String(obj.action || '').trim().toLowerCase();
  if (!ALLOWED_ACTIONS.has(action) || action === 'batch') return null;

  const decision = {
    action,
    statusText: normalizeText(obj.statusText || defaultStatusForAction(action), 24),
    targetText: normalizeText(obj.targetText, 48),
    reason: normalizeText(obj.reason, 48),
  };

  if (action === 'tap') {
    if (!Number.isFinite(Number(obj.x)) || !Number.isFinite(Number(obj.y))) return null;
    decision.x = clampInt(obj.x, 0, 1000, 500);
    decision.y = clampInt(obj.y, 0, 1000, 500);
  } else if (action === 'swipe') {
    decision.x = clampInt(obj.x, 0, 1000, 500);
    decision.y = clampInt(obj.y, 0, 1000, 720);
    decision.x2 = clampInt(obj.x2, 0, 1000, 500);
    decision.y2 = clampInt(obj.y2, 0, 1000, 260);
    decision.durationMs = clampInt(obj.durationMs, 160, 1000, 340);
  } else if (action === 'input') {
    decision.text = normalizeText(obj.text, 80);
    if (!decision.text) return null;
    if (Number.isFinite(Number(obj.x)) && Number.isFinite(Number(obj.y))) {
      decision.x = clampInt(obj.x, 0, 1000, 500);
      decision.y = clampInt(obj.y, 0, 1000, 120);
    }
    decision.submit = Boolean(obj.submit);
  } else if (action === 'wait') {
    decision.waitMs = clampInt(obj.waitMs, 300, 1500, 600);
  }

  return decision;
}

export function parseAgentDecisionJson(rawText) {
  const fallback = {
    action: 'wait',
    waitMs: 600,
    statusText: '等待页面加载…',
    reason: 'parse fallback',
  };

  const obj = extractFirstJsonObject(rawText);
  if (!obj) return fallback;

  if (Array.isArray(obj.actions) && obj.actions.length > 0) {
    const validSteps = obj.actions
      .slice(0, 3)
      .map((stepObj) => normalizeSingleAction(stepObj))
      .filter((s) => s && BATCHABLE_ACTIONS.has(s.action));
    if (validSteps.length >= 2) {
      return {
        action: 'batch',
        actions: validSteps,
        statusText: normalizeText(obj.statusText || validSteps[0].statusText || '正在连续操作…', 24),
        targetText: normalizeText(validSteps.map((s) => s.targetText).filter(Boolean).join('+'), 48),
        reason: normalizeText(obj.reason, 48),
      };
    }
    if (validSteps.length === 1) {
      return {
        ...validSteps[0],
        statusText: normalizeText(obj.statusText || validSteps[0].statusText, 24),
        reason: normalizeText(obj.reason || validSteps[0].reason, 48),
      };
    }
  }

  return normalizeSingleAction(obj) || fallback;
}

function defaultStatusForAction(action) {
  switch (action) {
    case 'tap':
      return '正在操作页面…';
    case 'swipe':
      return '正在滑动浏览…';
    case 'input':
      return '正在输入信息…';
    case 'back':
      return '正在返回上一页…';
    case 'batch':
      return '正在连续选择…';
    case 'handoff_payment':
      return '已到付款页，请亲自付款';
    case 'handoff_confirm':
      return '已准备好，请核对后亲自确认';
    case 'done':
      return '已完成操作';
    case 'need_user':
      return '需要你确认一下';
    default:
      return '等待页面加载…';
  }
}

export function buildPhoneAgentMessages(payload = {}) {
  const {
    taskType = 'food_order',
    brand = '',
    store = '',
    item = '',
    specs = '',
    goal = '',
    origin = '',
    destination = '',
    rideType = '',
    channel = 'auto',
    platform = '',
    miniProgramName = '',
    packageName = '',
    activityName = '',
    step = 1,
    maxSteps = 24,
    history = [],
    uiNodes = [],
    screenshotBase64 = '',
  } = payload;

  const isWechat = packageName === 'com.tencent.mm';
  const isTaobaoFlash =
    platform === 'taobao_flash' ||
    channel === 'taobao_flash' ||
    (taskType === 'food_order' && packageName === 'com.taobao.taobao');
  const isDelivery =
    taskType === 'food_order' &&
    (channel === 'delivery' ||
      platform === 'meituan' ||
      platform === 'meituan_waimai' ||
      platform === 'eleme' ||
      packageName === 'com.sankuai.meituan.takeoutnew' ||
      packageName === 'com.sankuai.meituan' ||
      packageName === 'me.ele');
  const targetMini = miniProgramName || brand || '目标小程序';

  let taskGoalLine = '';
  let channelGuide = '';

  if (taskType === 'ride_hail') {
    taskGoalLine = '目标：完成出发地/目的地填写与候选选择，选中车型后停在呼叫确认页（绝不点击呼叫/叫车按钮！）。';
    channelGuide = isWechat
      ? `【微信滴滴】进入「${targetMini || '滴滴出行'}」小程序→填目的地并选候选→选车型→看到预估价与呼叫按钮立刻 handoff_confirm。`
      : '【打车流程】先点目的地输入框并用 input 输入目的地→点匹配候选地点→若指定车型则勾选对应车型→只要看到预估价格及「立即呼叫/呼叫快车/确认打车」按钮，立刻返回 action="handoff_confirm"。';
  } else if (taskType === 'general') {
    taskGoalLine = '目标：按用户任务目标逐步操作（搜索/筛选/选规格/加购/填表），到达付款、下单、预订、发送或删除确认前立刻停下交由用户确认。';
    channelGuide = isWechat
      ? `【微信小程序】下滑 (500,220->500,780) 或搜索打开「${targetMini}」，再按任务目标操作。`
      : '【通用操作】遇广告弹窗先关；搜索框直接 1 步 input 提交；同一弹窗内多个筛选/选项可用 actions 批量点击（最多3个）；临近支付/下单/预订/发送/删除立刻 handoff_confirm。';
  } else {
    taskGoalLine = '目标：选好指定品牌/门店/商品/规格，加入购物车并进入「确认订单/结算页」。';
    channelGuide = isWechat
      ? `【微信小程序】首页可下滑 (500,220->500,780) 拉出最近小程序，或点右上角搜索进入「${targetMini}」。`
      : isTaobaoFlash
        ? '【淘宝闪购】若在淘宝首页，精准点顶部「闪购」Tab（y≈50..90，别误点旁边的「飞猪/国补」）；进闪购后再用顶部搜索框 input 搜索品牌/门店→进店搜商品→规格弹窗可用 actions 一次连点多个规格+「选好了」→去结算→handoff_payment。'
        : isDelivery
        ? '【美团/美团外卖/饿了么】页面最顶部 y≈60..160 的长条搜索栏（滚动热词别被迷惑）禁止先 tap，直接一步返回 input（例如 {"action":"input","x":450,"y":105,"text":"品牌名","submit":true,"targetText":"顶部搜索框","statusText":"搜索品牌…","reason":"直搜品牌"}）→进匹配门店→搜商品→规格弹窗可用 actions 一次连点多个规格+「选好了」→去结算→handoff_payment。'
          : '【页面处理】遇到广告/领券弹窗先关闭（×/跳过/暂不领取）。';
  }

  const redLine = taskType === 'ride_hail'
    ? '红线：严禁点击「立即呼叫/呼叫快车/呼叫特惠/确认呼叫/确认打车/一键叫车/立即支付/确认支付」；到达叫车确认页立刻返回 action="handoff_confirm"。'
    : '红线：严禁点击任何支付/提交订单/立即付款/确认支付/微信支付/支付宝支付/立即购买/确认预订/确认发送/确认删除按钮；到确认/结算页立刻返回 action="handoff_payment"（非支付类确认用 handoff_confirm）。';

  const systemPrompt = [
    '你是安卓 GUI 代操作助手 CCA。根据截图和控件输出下一步动作 JSON（纯 JSON，无 markdown，reason≤25字）。',
    '坐标为 0..1000 归一化整数（左上 0,0，右下 1000,1000）。',
    taskGoalLine,
    redLine,
    '提速原则：只要屏上有可点目标或搜索框就立刻操作，绝不要随意 wait（仅白屏/转圈加载才 wait）；若系统弹出「允许打开应用」弹窗则返回 wait。',
    '同屏连点：同一弹窗多个安全选项（如选大杯+热+选好了）可用 {"actions":[{...},{...},{...}],"statusText":"...","reason":"..."} 最多3步一次完成。',
    channelGuide,
    '防死循环：绝不连续2步点同区域无变化；登录/验证码/卡住返回 need_user。',
    '示例：{"action":"tap","x":520,"y":680,"targetText":"去结算","statusText":"前往结算…","reason":"已加购"}',
    '{"action":"input","x":450,"y":105,"text":"瑞幸咖啡","submit":true,"targetText":"顶部搜索框","statusText":"搜索瑞幸…","reason":"直搜品牌"}',
    '{"actions":[{"action":"tap","x":200,"y":580,"targetText":"大杯"},{"action":"tap","x":200,"y":680,"targetText":"热"},{"action":"tap","x":500,"y":940,"targetText":"选好了"}],"statusText":"选规格并确认…","reason":"同屏连点"}',
    '{"action":"handoff_payment","statusText":"已到结算页，请亲自付款","reason":"支付前交还"}',
    '{"action":"handoff_confirm","statusText":"已准备好，请亲自确认","reason":"确认前交还"}',
  ].join('\n');

  const compactHistory = (Array.isArray(history) ? history : [])
    .slice(-6)
    .map((h, i) => {
      const a = normalizeText(h?.action || '', 20);
      const t = normalizeText(h?.targetText || h?.text || h?.statusText || '', 36);
      const xy = Number.isFinite(Number(h?.x)) && Number.isFinite(Number(h?.y))
        ? `(${Math.round(Number(h.x))},${Math.round(Number(h.y))})`
        : '';
      return `${i + 1}. ${a}${xy ? ` ${xy}` : ''}${t ? ` · ${t}` : ''}`;
    });

  const compactNodes = (Array.isArray(uiNodes) ? uiNodes : [])
    .slice(0, 75)
    .map((n) => {
      const label = normalizeText(n?.text || n?.desc || '', 32);
      const b = Array.isArray(n?.bounds) && n.bounds.length === 4 ? n.bounds.join(',') : '';
      const flags = [
        n?.clickable ? 'click' : '',
        n?.editable ? 'edit' : '',
        n?.id ? `id=${normalizeText(n.id, 24)}` : '',
      ].filter(Boolean).join('|');
      return `[${b}]${flags ? `(${flags})` : ''} ${label || '(无文字)'}`;
    });

  const taskSummary = taskType === 'ride_hail'
    ? `打车任务：平台=${platform || brand || '未指定'} | 出发地=${origin || '当前位置'} | 目的地=${destination || item || '未指定'} | 车型=${rideType || specs || '经济/快车'}`
    : taskType === 'general'
      ? `通用任务：应用=${brand || platform || '未指定'} | 目标=${goal || item || '未指定'}`
      : `代点任务：品牌=${brand || '未指定'} | 门店=${store || '最近门店'} | 商品=${item || '未指定'} | 规格=${specs || '默认'} | 渠道=${channel}${platform ? ` | 平台=${platform}` : ''}`;

  const userText = [
    taskSummary,
    miniProgramName ? `目标小程序：${miniProgramName}` : '',
    `进度：第 ${step}/${maxSteps} 步`,
    `当前前台：${packageName || '未知'}${activityName ? ` / ${activityName}` : ''}`,
    compactHistory.length > 0 ? `最近动作：\n${compactHistory.join('\n')}` : '最近动作：无（刚开始）',
    compactNodes.length > 0 ? `可见控件（0..1000 归一化坐标）：\n${compactNodes.join('\n')}` : '可见控件：无障碍节点为空（请完全依据截图决策）',
    '请给出下一步 JSON 动作。',
  ]
    .filter(Boolean)
    .join('\n');

  const cleanB64 = String(screenshotBase64 || '').replace(/^data:image\/[a-z+]+;base64,/i, '').trim();
  const userContent = cleanB64
    ? [
        { type: 'text', text: userText },
        {
          type: 'image_url',
          image_url: { url: `data:image/jpeg;base64,${cleanB64}` },
        },
      ]
    : userText;

  return [
    { role: 'system', content: systemPrompt },
    { role: 'user', content: userContent },
  ];
}

function upsertSession(sessionId, patch) {
  const id = normalizeText(sessionId || `pa-${Date.now()}`, 64);
  const existing = phoneAgentSessions.get(id) || {
    sessionId: id,
    createdAt: Date.now(),
    step: 0,
    state: 'running',
  };
  const next = {
    ...existing,
    ...patch,
    sessionId: id,
    updatedAt: Date.now(),
  };
  phoneAgentSessions.set(id, next);

  if (phoneAgentSessions.size > MAX_SESSIONS) {
    const oldest = Array.from(phoneAgentSessions.values())
      .sort((a, b) => (a.updatedAt || 0) - (b.updatedAt || 0))
      .slice(0, phoneAgentSessions.size - MAX_SESSIONS);
    for (const item of oldest) {
      phoneAgentSessions.delete(item.sessionId);
    }
  }
  return next;
}

export function recordPhoneAgentEvent(ev = {}) {
  const session = upsertSession(ev.sessionId, {
    state: normalizeText(ev.state || ev.status || 'running', 32),
    statusText: normalizeText(ev.statusText || '', 80),
    reason: normalizeText(ev.reason || '', 160),
    brand: ev.brand ? normalizeText(ev.brand, 40) : undefined,
    store: ev.store ? normalizeText(ev.store, 60) : undefined,
    item: ev.item ? normalizeText(ev.item, 60) : undefined,
    specs: ev.specs ? normalizeText(ev.specs, 60) : undefined,
    channel: ev.channel ? normalizeText(ev.channel, 24) : undefined,
    step: Number.isFinite(Number(ev.step)) ? Number(ev.step) : undefined,
    maxSteps: Number.isFinite(Number(ev.maxSteps)) ? Number(ev.maxSteps) : undefined,
    guardrailTriggered: Boolean(ev.guardrailTriggered),
    packageName: ev.packageName ? normalizeText(ev.packageName, 80) : undefined,
  });

  // Strip undefined keys for cleaner SSE payloads
  const cleaned = Object.fromEntries(
    Object.entries(session).filter(([, v]) => v !== undefined)
  );
  phoneAgentSessions.set(cleaned.sessionId, cleaned);
  broadcastSse('phone_agent', cleaned);
  return cleaned;
}

export function listPhoneAgentSessions() {
  return Array.from(phoneAgentSessions.values()).sort(
    (a, b) => (b.updatedAt || 0) - (a.updatedAt || 0)
  );
}

export async function decideNextPhoneStep(payload = {}, { modelOverride } = {}) {
  const {
    sessionId = `pa-${Date.now()}`,
    taskType = 'food_order',
    brand = '',
    store = '',
    item = '',
    specs = '',
    channel = 'auto',
    packageName = '',
    activityName = '',
    uiNodes = [],
    step = 1,
    maxSteps = 24,
  } = payload;

  const preCheck = isPaymentScreen({ packageName, activityName, uiNodes, brand });
  if (preCheck.blocked) {
    const decision = {
      action: 'handoff_payment',
      statusText: '已到付款页，请亲自确认付款',
      reason: preCheck.reason,
    };
    recordPhoneAgentEvent({
      sessionId,
      state: 'handoff_payment',
      statusText: decision.statusText,
      reason: decision.reason,
      brand,
      store,
      item,
      specs,
      channel,
      step,
      maxSteps,
      packageName,
      guardrailTriggered: true,
    });
    return { ok: true, decision, guardrailTriggered: true };
  }

  const startedAt = Date.now();
  const messages = buildPhoneAgentMessages(payload);
  let content = '';
  let via = 'gateway';

  const directTarget = await resolveDirectVisionTarget(modelOverride);
  if (directTarget) {
    try {
      const directResp = await fetch(directTarget.url, {
        method: 'POST',
        signal: AbortSignal.timeout(30_000),
        headers: {
          'Content-Type': 'application/json',
          ...(directTarget.apiKey ? { Authorization: `Bearer ${directTarget.apiKey}` } : {}),
        },
        body: JSON.stringify({
          model: directTarget.model,
          stream: false,
          temperature: 0.1,
          max_tokens: 260,
          messages,
        }),
      });
      const directText = await directResp.text();
      if (!directResp.ok) {
        throw new Error(`HTTP ${directResp.status}: ${directText.slice(0, 160)}`);
      }
      const parsed = JSON.parse(directText);
      const msg = parsed?.choices?.[0]?.message;
      content = String(msg?.content || msg?.reasoning_content || '').trim();
      if (!content) {
        throw new Error('empty direct response content');
      }
      via = `direct(${directTarget.label})`;
    } catch (err) {
      console.warn(`[cca-hub] [phone-agent] direct call failed (${directTarget.label}): ${err?.message || err}; falling back to gateway`);
      content = '';
    }
  }

  if (!content) {
    const token = await getAuthToken();
    const resp = await fetch(`${OPENCLAW_URL}/v1/chat/completions`, {
      method: 'POST',
      signal: AbortSignal.timeout(45_000),
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(modelOverride ? { 'x-openclaw-model': modelOverride } : {}),
      },
      body: JSON.stringify({
        model: 'openclaw',
        stream: false,
        temperature: 0.1,
        user: `cca-phone-agent-${sessionId}-${step}-${Date.now()}`,
        messages,
      }),
    });

    const text = await resp.text();
    if (!resp.ok) {
      throw Object.assign(
        new Error(`OpenClaw HTTP ${resp.status}: ${text.slice(0, 180)}`),
        { status: 502 }
      );
    }

    content = text;
    try {
      const parsed = JSON.parse(text);
      const msg = parsed?.choices?.[0]?.message;
      content = String(msg?.content || msg?.reasoning_content || '').trim();
    } catch {
      content = text.trim();
    }
  }

  let decision = parseAgentDecisionJson(content);
  const coords = Number.isFinite(decision.x) && Number.isFinite(decision.y)
    ? `(${decision.x},${decision.y})`
    : '';
  console.log(
    `[cca-hub] [phone-agent] step=${step}/${maxSteps} via=${via} ${Date.now() - startedAt}ms -> ${decision.action}${coords}${decision.targetText ? ' [' + decision.targetText + ']' : ''} | ${decision.statusText}`
  );
  let guardrailTriggered = false;

  const postCheck = isPaymentActionBlocked({
    packageName,
    activityName,
    uiNodes,
    brand,
    taskType,
    decision,
  });

  if (postCheck.blocked) {
    guardrailTriggered = true;
    const handoffAction = postCheck.handoffAction || 'handoff_payment';
    decision = {
      action: handoffAction,
      statusText:
        handoffAction === 'handoff_confirm'
          ? taskType === 'ride_hail'
            ? '已到叫车页，请亲自确认呼叫'
            : '已到关键确认页，请亲自核对'
          : '已到付款页，请亲自确认付款',
      reason: postCheck.reason,
    };
  }

  const state =
    decision.action === 'handoff_payment' ||
    decision.action === 'handoff_confirm' ||
    decision.action === 'done' ||
    decision.action === 'need_user'
      ? decision.action
      : 'running';

  recordPhoneAgentEvent({
    sessionId,
    state,
    statusText: decision.statusText,
    reason: decision.reason,
    brand,
    store,
    item,
    specs,
    channel,
    step,
    maxSteps,
    packageName,
    guardrailTriggered,
  });

  return { ok: true, decision, guardrailTriggered };
}
