import { OPENCLAW_URL } from './config.mjs';
import { broadcastSse } from './sse.mjs';
import { getAuthToken } from './utils.mjs';

export const PAYMENT_PACKAGE_RE =
  /com\.eg\.android\.AlipayGphone|com\.unionpay|com\.mipay\.wallet|com\.huawei\.wallet|com\.nearme\.wallet|com\.vivo\.wallet/i;

export const PAYMENT_ACTIVITY_RE =
  /WalletPay|PayUI|PayPwd|Remittance|LuckMoney|WalletOfflineCoinPurse|MspWebActivity|FlyBird|Cashier|PaymentActivity|BiometricPrompt/i;

export const PAYMENT_ACTION_RE =
  /确认支付|立即支付|去支付|去付款|立即付款|确认付款|免密支付|极速支付|指纹支付|刷脸支付|面容支付|微信支付|支付宝支付|确认并支付|提交订单|支付\s*[¥￥]\s*\d|付款\s*[¥￥]\s*\d|立即买单/i;

export const CHECKOUT_CONTEXT_RE =
  /请输入支付密码|验证指纹支付|面容支付|确认付款金额|支付密码/i;

const ALLOWED_ACTIONS = new Set([
  'tap',
  'swipe',
  'input',
  'back',
  'wait',
  'handoff_payment',
  'done',
  'need_user',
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

export function isPaymentActionBlocked({ packageName, activityName, uiNodes, brand, decision } = {}) {
  const screenCheck = isPaymentScreen({ packageName, activityName, uiNodes, brand });
  if (screenCheck.blocked) return screenCheck;

  if (!decision || decision.action !== 'tap') {
    return { blocked: false };
  }

  const targetHint = `${decision.targetText || ''} ${decision.reason || ''}`.trim();
  if (targetHint && PAYMENT_ACTION_RE.test(targetHint)) {
    return {
      blocked: true,
      reason: `拦截潜在支付动作：${targetHint.slice(0, 32)}`,
    };
  }

  const nodesAtPoint = findUiNodesAtPoint(uiNodes, decision.x, decision.y, 18);
  for (const node of nodesAtPoint) {
    const label = `${node?.text || ''} ${node?.desc || ''}`.trim();
    if (label && PAYMENT_ACTION_RE.test(label)) {
      return {
        blocked: true,
        reason: `拦截支付按钮点击：${label.slice(0, 32)}`,
      };
    }
  }

  return { blocked: false };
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

export function parseAgentDecisionJson(rawText) {
  const fallback = {
    action: 'wait',
    waitMs: 1200,
    statusText: '等待页面加载…',
    reason: 'parse fallback',
  };

  const obj = extractFirstJsonObject(rawText);
  if (!obj) return fallback;

  const action = String(obj.action || '').trim().toLowerCase();
  if (!ALLOWED_ACTIONS.has(action)) return fallback;

  const decision = {
    action,
    statusText: normalizeText(obj.statusText || defaultStatusForAction(action), 24),
    targetText: normalizeText(obj.targetText, 48),
    reason: normalizeText(obj.reason, 120),
  };

  if (action === 'tap') {
    if (!Number.isFinite(Number(obj.x)) || !Number.isFinite(Number(obj.y))) {
      return fallback;
    }
    decision.x = clampInt(obj.x, 0, 1000, 500);
    decision.y = clampInt(obj.y, 0, 1000, 500);
  } else if (action === 'swipe') {
    decision.x = clampInt(obj.x, 0, 1000, 500);
    decision.y = clampInt(obj.y, 0, 1000, 720);
    decision.x2 = clampInt(obj.x2, 0, 1000, 500);
    decision.y2 = clampInt(obj.y2, 0, 1000, 260);
    decision.durationMs = clampInt(obj.durationMs, 180, 1200, 420);
  } else if (action === 'input') {
    decision.text = normalizeText(obj.text, 80);
    if (!decision.text) return fallback;
    if (Number.isFinite(Number(obj.x)) && Number.isFinite(Number(obj.y))) {
      decision.x = clampInt(obj.x, 0, 1000, 500);
      decision.y = clampInt(obj.y, 0, 1000, 120);
    }
    decision.submit = Boolean(obj.submit);
  } else if (action === 'wait') {
    decision.waitMs = clampInt(obj.waitMs, 500, 3000, 1200);
  }

  return decision;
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
    case 'handoff_payment':
      return '已到付款页，请亲自付款';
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
    brand = '',
    store = '',
    item = '',
    specs = '',
    channel = 'auto',
    miniProgramName = '',
    packageName = '',
    activityName = '',
    step = 1,
    maxSteps = 18,
    history = [],
    uiNodes = [],
    screenshotBase64 = '',
  } = payload;

  const isWechat = packageName === 'com.tencent.mm';
  const targetMini = miniProgramName || brand || '目标小程序';

  const systemPrompt = [
    '你是运行在安卓手机上的 GUI 代点单助手 CCA。请根据当前屏幕截图和可见控件列表，输出下一步唯一动作。',
    '【坐标规范】',
    '- 所有坐标均为 0..1000 的归一化整数（左上角 0,0，右下角 1000,1000）。',
    '【核心目标】',
    '- 帮用户选好指定品牌、门店、商品及规格（杯型/温度/甜度等），加入购物车并进入「确认订单 / 结算页」。',
    '- 绝对红线：严禁点击任何支付/提交订单/立即付款/确认支付/微信支付/支付宝支付/免密支付/立即买单按钮！',
    '- 只要当前屏幕已经是「确认订单 / 结算页」（能看到门店、商品、价格以及付款或提交订单按钮），立刻返回 action="handoff_payment"，把付款交还给用户亲自核对和确认。',
    '- 「去结算」「选好了」「加入购物车」「确认门店」「确定」「选规格」「搜索」是可以点击的正常流程按钮。',
    isWechat
      ? `【微信小程序指引】当前在微信内：若仍在聊天列表首页，可下滑手势 (x:500,y:220 -> x2:500,y2:780) 拉出最近小程序，或点右上角搜索打开「${targetMini}」小程序。`
      : '【页面处理】遇到开屏广告、领券弹窗、活动浮层时先点关闭（× / 跳过 / 暂不领取）。',
    '- 若遇到登录页、图形/滑块验证码、地址/定位异常无法确定门店，或连续无进展，返回 action="need_user" 并在 statusText 简短说明原因。',
    '【严格输出格式】',
    '- 只输出一个合法 JSON 对象，不要 markdown 代码块，不要任何多余解释。',
    '- 可选 action：tap / swipe / input / back / wait / handoff_payment / done / need_user。',
    '- 示例：',
    '  {"action":"tap","x":520,"y":680,"targetText":"去结算","statusText":"正在前往结算页…","reason":"已加购目标商品"}',
    '  {"action":"swipe","x":500,"y":760,"x2":500,"y2":280,"statusText":"正在下滑查找商品…","reason":"当前屏未看到目标饮品"}',
    '  {"action":"input","x":420,"y":120,"text":"小黄油拿铁","submit":true,"statusText":"正在搜索小黄油拿铁…","reason":"在搜索框输入商品"}',
    '  {"action":"handoff_payment","statusText":"已到结算页，请亲自付款","reason":"已核对门店与商品，停在支付前"}',
    '  {"action":"need_user","statusText":"需要你先登录账号","reason":"检测到登录拦截"}',
    '  {"action":"wait","waitMs":1200,"statusText":"等待页面加载…","reason":"正在跳转"}',
  ].join('\n');

  const compactHistory = (Array.isArray(history) ? history : [])
    .slice(-8)
    .map((h, i) => {
      const a = normalizeText(h?.action || '', 20);
      const t = normalizeText(h?.targetText || h?.text || h?.statusText || '', 36);
      const xy = Number.isFinite(Number(h?.x)) && Number.isFinite(Number(h?.y))
        ? `(${Math.round(Number(h.x))},${Math.round(Number(h.y))})`
        : '';
      return `${i + 1}. ${a}${xy ? ` ${xy}` : ''}${t ? ` · ${t}` : ''}`;
    });

  const compactNodes = (Array.isArray(uiNodes) ? uiNodes : [])
    .slice(0, 60)
    .map((n) => {
      const label = normalizeText(n?.text || n?.desc || '', 32);
      const b = Array.isArray(n?.bounds) && n.bounds.length === 4 ? n.bounds.join(',') : '';
      const flags = [n?.clickable ? 'click' : '', n?.editable ? 'edit' : ''].filter(Boolean).join('|');
      return `[${b}]${flags ? `(${flags})` : ''} ${label || '(无文字)'}`;
    });

  const userText = [
    `代点任务：品牌=${brand || '未指定'} | 门店=${store || '最近门店'} | 商品=${item || '未指定'} | 规格=${specs || '默认'} | 渠道=${channel}`,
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
    brand = '',
    store = '',
    item = '',
    specs = '',
    channel = 'auto',
    packageName = '',
    activityName = '',
    uiNodes = [],
    step = 1,
    maxSteps = 18,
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

  const token = await getAuthToken();
  const messages = buildPhoneAgentMessages(payload);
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
      user: 'cca-phone-agent',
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

  let content = text;
  try {
    const parsed = JSON.parse(text);
    content = String(parsed?.choices?.[0]?.message?.content || '').trim();
  } catch {
    content = text.trim();
  }

  let decision = parseAgentDecisionJson(content);
  let guardrailTriggered = false;

  const postCheck = isPaymentActionBlocked({
    packageName,
    activityName,
    uiNodes,
    brand,
    decision,
  });

  if (postCheck.blocked) {
    guardrailTriggered = true;
    decision = {
      action: 'handoff_payment',
      statusText: '已到付款页，请亲自确认付款',
      reason: postCheck.reason,
    };
  }

  const state =
    decision.action === 'handoff_payment' ||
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
