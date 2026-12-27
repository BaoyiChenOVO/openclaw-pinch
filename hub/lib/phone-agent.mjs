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
  const isDelivery =
    channel === 'delivery' ||
    packageName === 'com.sankuai.meituan.takeoutnew' ||
    packageName === 'com.sankuai.meituan' ||
    packageName === 'me.ele';
  const targetMini = miniProgramName || brand || '目标小程序';

  const channelGuide = isWechat
    ? `微信内：首页可下滑 (500,220->500,780) 拉出最近小程序，或点搜索进入「${targetMini}」。`
    : isDelivery
      ? '外卖软件内：先搜品牌/门店→进匹配门店→选商品与规格加购→去结算→立刻 handoff_payment。'
      : '遇到广告/领券弹窗先关（×/跳过）。';

  const systemPrompt = [
    '你是安卓 GUI 代点单助手 CCA。根据截图和控件输出下一步唯一动作 JSON（不要 markdown/解释）。',
    '坐标为 0..1000 归一化整数（左上 0,0，右下 1000,1000）。',
    '目标：选好品牌/门店/商品/规格，加购并进入确认订单/结算页。',
    '红线：严禁点击任何支付/提交订单/立即付款/确认支付/微信支付/支付宝支付/免密支付/立即买单按钮；已到结算页立刻返回 action="handoff_payment"。',
    '搜索输入框请用 1 步完成：{"action":"input","x":..,"y":..,"text":"...","submit":true,"statusText":"...","reason":"..."}（不要拆成先点再输入）。',
    channelGuide,
    '登录/验证码/无法定位/卡住返回 action="need_user"。',
    '可选 action：tap / swipe / input / back / wait / handoff_payment / done / need_user。',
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
    .slice(0, 45)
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
          max_tokens: 600,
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
  console.log(
    `[cca-hub] [phone-agent] step=${step}/${maxSteps} via=${via} ${Date.now() - startedAt}ms -> ${decision.action}${decision.targetText ? ' ' + decision.targetText : ''}`
  );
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
