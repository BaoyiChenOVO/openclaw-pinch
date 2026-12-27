
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  EVENTS_LOG,
  ID_RE,
  INBOX_CATEGORIES,
  INBOX_DIR,
  MAX_EVENTS_LINES,
} from './config.mjs';
import { broadcastSse } from './sse.mjs';
import { safeResolve, writeJsonAtomic } from './utils.mjs';

export function isWeChatOrNoLlmEvent(entry) {
  if (!entry || typeof entry !== 'object') return false;
  if (entry.noLlm === true) return true;
  const pkg = String(entry.packageName || '').trim();
  if (pkg === 'com.tencent.mm' || pkg === 'com.tencent.wework') return true;
  const app = String(entry.app || '').trim().toLowerCase();
  return app.includes('微信') || app.includes('wechat');
}

export async function createInboxItem(data) {
  const rawId = String(data.id || `msg-${Date.now()}`).trim().toLowerCase().replace(/[^a-z0-9-]/g, '-');
  const id = ID_RE.test(rawId) ? rawId : `msg-${Date.now()}`;
  const title = String(data.title || 'CCA 提醒').trim().slice(0, 120);
  const rawCategory = typeof data.category === 'string' ? data.category.trim().toLowerCase() : '';
  const category = INBOX_CATEGORIES.has(rawCategory) ? rawCategory : undefined;
  const item = {
    id,
    title,
    body: String(data.body || '').slice(0, 1000),
    ...(data.deliverAt !== undefined ? { deliverAt: data.deliverAt } : {}),
    urgent: Boolean(data.urgent),
    ...(category ? { category } : {}),
    ...(typeof data.deepLinkUrl === 'string' && data.deepLinkUrl.trim()
      ? { deepLinkUrl: data.deepLinkUrl.trim() }
      : {}),
    ...(typeof data.deepLinkLabel === 'string' && data.deepLinkLabel.trim()
      ? { deepLinkLabel: data.deepLinkLabel.trim() }
      : {}),
    createdAt: Date.now(),
  };
  await writeJsonAtomic(safeResolve(INBOX_DIR, `${id}.json`), item);
  console.log(`[cca-hub] inbox created: ${id}`);
  broadcastSse('inbox.changed', { id, at: Date.now() });
  return item;
}

export async function listInbox() {
  const items = [];
  let entries = [];
  try {
    entries = await fs.readdir(INBOX_DIR, { withFileTypes: true });
  } catch {
    return items;
  }
  for (const ent of entries) {
    if (!ent.isFile() || !ent.name.endsWith('.json') || ent.name.startsWith('.')) continue;
    const filePath = safeResolve(INBOX_DIR, ent.name);
    try {
      const [raw, stat] = await Promise.all([
        fs.readFile(filePath, 'utf8'),
        fs.stat(filePath),
      ]);
      const data = JSON.parse(raw);
      const fallbackId = ent.name.replace(/\.json$/i, '');
      const id = ID_RE.test(String(data.id || '')) ? String(data.id) : fallbackId;
      items.push({
        id,
        file: ent.name,
        title: String(data.title || 'CCA 提醒').slice(0, 120),
        body: String(data.body || '').slice(0, 1000),
        deliverAt: data.deliverAt,
        urgent: Boolean(data.urgent),
        ...(typeof data.category === 'string' && INBOX_CATEGORIES.has(data.category) ? { category: data.category } : {}),
        deepLinkUrl: typeof data.deepLinkUrl === 'string' ? data.deepLinkUrl : undefined,
        deepLinkLabel: typeof data.deepLinkLabel === 'string' ? data.deepLinkLabel : undefined,
        createdAt: data.createdAt || Math.round(stat.mtimeMs),
      });
    } catch (err) {
      console.warn(`[cca-hub] skip invalid inbox file ${ent.name}:`, err.message);
    }
  }
  items.sort((a, b) => {
    const ta = typeof a.createdAt === 'number' ? a.createdAt : Date.parse(String(a.createdAt)) || 0;
    const tb = typeof b.createdAt === 'number' ? b.createdAt : Date.parse(String(b.createdAt)) || 0;
    return ta - tb;
  });
  return items;
}

export async function readRecentEvents(limit = 20) {
  try {
    const raw = await fs.readFile(EVENTS_LOG, 'utf8');
    const lines = raw.split(/\r?\n/).filter(Boolean);
    return lines
      .slice(-limit)
      .map((l) => {
        try {
          return JSON.parse(l);
        } catch {
          return null;
        }
      })
      .filter((e) => e && !isWeChatOrNoLlmEvent(e));
  } catch {
    return [];
  }
}

export const OTP_RE = /验证码|动态密码|动态码|校验码|verification code|OTP/i;
const PICKUP_NOISE_RE = /验证码|动态密码|动态码|校验码|verification code|OTP|未支付运费|已完成上门取件|先用后付|取消.*号源|预约.*号源|已取件|已签收|已取出/i;
const PICKUP_CODE_RE = /(?:取件码|取件凭证|提货码|取货码|取件号|取餐码|开箱码|开柜码|凭码|取件密码|取货密码|包裹码|快递码)[:：\s为是「【]*([A-Za-z0-9]+(?:-[A-Za-z0-9]+)+|[A-Za-z]?[0-9]{4,8})/;
const PICKUP_PING_RE = /凭[:：\s]*([A-Za-z0-9]+(?:-[A-Za-z0-9]+)+|[A-Za-z]?[0-9]{4,8})(?:来取|取件|取货|领取|开柜|开箱)/;
const PICKUP_HINT_RE = /包裹|快递|驿站|快递柜|外卖柜|货架|菜鸟|丰巢|兔喜|顺丰|中通|圆通|申通|韵达|极兔|驿小哥|快递超市/;
const PICKUP_HYPHEN_FALLBACK_RE = /(?<![0-9-])(\d{1,4}-\d{1,4}(?:-\d{2,5})?)(?![0-9-])/;

function getEventKey(ev) {
  if (!ev || typeof ev !== 'object') return '';
  if (ev.id) return String(ev.id).trim();
  const ts = Number(ev.timestamp || 0);
  const title = String(ev.title || '').trim();
  const body = String(ev.body || '').trim().slice(0, 60);
  return `${ev.source || 'ev'}-${ts}-${title}-${body}`;
}

function getContentDedupKey(ev) {
  if (!ev || typeof ev !== 'object') return '';
  const body = String(ev.body || '')
    .trim()
    .toLowerCase()
    .replace(/[\s\p{P}\p{Z}]+/gu, '')
    .slice(0, 64);
  if (!body) return '';
  const tsBucket = Math.floor(Math.max(0, Number(ev.timestamp || 0)) / 120_000);
  return `${ev.source || 'ev'}|${body}|${tsBucket}`;
}

export function parseDueTimeFromSms(body, baseTs) {
  const now = new Date(baseTs || Date.now());
  const text = String(body || '');
  // Match "20:00前", "19点30分前", "21点前", optionally preceded by 今日/今天/明天/明日
  const m = text.match(/(今天|今日|明天|明日)?\s*([0-2]?\d)\s*(?::|：|点)\s*([0-5]?\d)?\s*分?\s*前/);
  if (!m) return null;
  const dayWord = m[1] || '';
  const hour = Number(m[2]);
  const minute = m[3] ? Number(m[3]) : 0;
  if (!Number.isFinite(hour) || hour < 0 || hour > 23 || minute < 0 || minute > 59) return null;
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(now);
  const y = Number(parts.find((p) => p.type === 'year')?.value || now.getFullYear());
  const mo = Number(parts.find((p) => p.type === 'month')?.value || now.getMonth() + 1);
  const d = Number(parts.find((p) => p.type === 'day')?.value || now.getDate());
  const dayOffset = dayWord === '明天' || dayWord === '明日' ? 1 : 0;
  const hhStr = String(hour).padStart(2, '0');
  const mmStr = String(minute).padStart(2, '0');
  const moStr = String(mo).padStart(2, '0');
  const dStr = String(d).padStart(2, '0');
  const iso = `${y}-${moStr}-${dStr}T${hhStr}:${mmStr}:00+08:00`;
  const parsed = Date.parse(iso);
  if (Number.isNaN(parsed)) return null;
  return parsed + dayOffset * 24 * 3600_000;
}

export function extractPickupFromText(text) {
  const s = String(text || '');
  if (!s.trim() || PICKUP_NOISE_RE.test(s)) return null;

  let code = '';
  const explicitMatch = s.match(PICKUP_CODE_RE);
  if (explicitMatch) {
    code = explicitMatch[1];
  } else {
    const pingMatch = s.match(PICKUP_PING_RE);
    if (pingMatch) {
      code = pingMatch[1];
    } else if (PICKUP_HINT_RE.test(s)) {
      const fb = s.match(PICKUP_HYPHEN_FALLBACK_RE);
      if (fb && !/^20\d{2}-/.test(fb[1])) {
        code = fb[1];
      }
    }
  }
  if (!code) return null;

  const carrierMatch = s.match(/【([^】]{2,14})】/);
  const carrier = carrierMatch ? carrierMatch[1].trim() : '';

  let station = '';
  const addrMatch = s.match(/(?:取件)?地址[:：\s]\s*([^，。,;\n]{2,30})/);
  if (addrMatch) {
    station = addrMatch[1].trim();
  } else {
    const lockerMatch = s.match(/([^，。,.\s\n]{2,22}(?:外卖柜|快递柜|智能柜|丰巢柜?))(?:的?\s*(\d+号?格口))?/);
    if (lockerMatch) {
      const lockerName = lockerMatch[1]
        .replace(/^(?:【[^】]*】|\s|订单|包裹|您的|已存|存放在|已到达|已到|位于|在)+/, '')
        .trim();
      const slot = lockerMatch[2] ? lockerMatch[2].trim() : '';
      station = [lockerName, slot].filter(Boolean).join(' ');
    } else {
      const generalMatch = s.match(/(?:已到达|到达|已到|已暂存|暂存|存放在|已存|送达|放至|至|到)([^，。,.\s\n]{2,26}(?:驿站|快递柜|外卖柜|丰巢|菜鸟|兔喜|快递超市|超市|货架|门店|代收点|快递|南门|东门|西门|北门|东二门|楼下|便利店|店))/);
      if (generalMatch) {
        station = generalMatch[1].trim();
      }
    }
  }

  const deadlineMatch = s.match(/(?:请(?:于)?\s*)?((?:今天|今日|明天|明日)?\s*\d{1,2}[:：点]\d{0,2}分?前|\d+\s*小时内)/);
  const deadline = deadlineMatch ? deadlineMatch[1].replace(/\s+/g, '') : '';
  const kind = /外卖柜|闪购|取餐码|美团外卖|饿了么/.test(s) ? 'locker' : 'parcel';

  return { code, carrier, station, deadline, kind };
}

export function isInterestingForBackground(entry) {
  const text = `${entry?.title || ''} ${entry?.body || ''}`;
  if (!text.trim() || OTP_RE.test(text)) return false;
  return /消费|支出|扣款|账单|还款|信用卡|到期|缴费|航班|列车|高铁|火车|体检|预约|挂号|面试|到期提醒/.test(text);
}

export async function readEventLines() {
  try {
    const raw = await fs.readFile(EVENTS_LOG, 'utf8');
    return raw.split(/\r?\n/).filter(Boolean);
  } catch {
    return [];
  }
}

export async function appendPhoneEvent(eventObj) {
  if (isWeChatOrNoLlmEvent(eventObj)) {
    return { entry: eventObj, added: false, blocked: 'wechat-no-llm' };
  }
  const lines = await readEventLines();
  const seen = new Set();
  for (const l of lines) {
    try {
      const obj = JSON.parse(l);
      const k = getEventKey(obj);
      if (k) seen.add(k);
      const ck = getContentDedupKey(obj);
      if (ck) seen.add(ck);
    } catch {}
  }
  const entry = {
    ...(eventObj && typeof eventObj === 'object' ? eventObj : { raw: String(eventObj) }),
    receivedAt: Date.now(),
  };
  const key = getEventKey(entry);
  const contentKey = getContentDedupKey(entry);
  if ((key && seen.has(key)) || (contentKey && seen.has(contentKey))) {
    return { entry, added: false };
  }
  lines.push(JSON.stringify(entry));
  const trimmed = lines.length > MAX_EVENTS_LINES ? lines.slice(-MAX_EVENTS_LINES) : lines;
  await fs.writeFile(EVENTS_LOG, trimmed.join('\n') + '\n', 'utf8');
  return { entry, added: true };
}

export async function appendPhoneEventsBatch(events) {
  if (!Array.isArray(events) || events.length === 0) return { addedEntries: [], skipped: 0 };
  const lines = await readEventLines();
  const seen = new Set();
  for (const l of lines) {
    try {
      const obj = JSON.parse(l);
      const k = getEventKey(obj);
      if (k) seen.add(k);
      const ck = getContentDedupKey(obj);
      if (ck) seen.add(ck);
    } catch {}
  }
  const addedEntries = [];
  let skipped = 0;
  for (const rawEv of events) {
    if (!rawEv || typeof rawEv !== 'object' || isWeChatOrNoLlmEvent(rawEv)) {
      skipped++;
      continue;
    }
    const text = `${rawEv.title || ''} ${rawEv.body || ''}`;
    if (OTP_RE.test(text)) {
      skipped++;
      continue;
    }
    const entry = { ...rawEv, receivedAt: Date.now() };
    const key = getEventKey(entry);
    const contentKey = getContentDedupKey(entry);
    if ((key && seen.has(key)) || (contentKey && seen.has(contentKey))) {
      skipped++;
      continue;
    }
    if (key) seen.add(key);
    if (contentKey) seen.add(contentKey);
    lines.push(JSON.stringify(entry));
    addedEntries.push(entry);
  }
  if (addedEntries.length > 0) {
    const trimmed = lines.length > MAX_EVENTS_LINES ? lines.slice(-MAX_EVENTS_LINES) : lines;
    await fs.writeFile(EVENTS_LOG, trimmed.join('\n') + '\n', 'utf8');
  }
  return { addedEntries, skipped };
}

export function classifyPhoneEventTopics(entry) {
  if (isWeChatOrNoLlmEvent(entry)) return [];
  const topics = ['phone.event'];
  const isSms = entry?.source === 'sms';
  topics.push(isSms ? 'sms' : 'notification');
  const text = `${entry?.title || ''} ${entry?.body || ''}`;
  if (isSms) {
    if (extractPickupFromText(text)) topics.push('sms.parcel');
    if (/消费|账单|扣款|还款|入账|支出|信用卡|余额|转账|人民币|银行/.test(text)) {
      topics.push('sms.bill');
    }
    if (/航班|列车|高铁|火车|动车|登机|车次|预约|挂号|体检|值机|酒店|入住/.test(text)) {
      topics.push('sms.travel');
    }
  } else if (extractPickupFromText(text) || /(?:取餐码|取茶码|取茶号|取杯码|取杯号|出品号|取单号|取餐号|取饮码|凭码取餐)/.test(text)) {
    topics.push('notification.pickup');
  }
  return Array.from(new Set(topics));
}
