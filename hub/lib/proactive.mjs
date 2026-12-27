
import {
  CALENDAR_PATH,
  DEFAULT_PROACTIVE_CONFIG,
  HHMM_RE,
  ID_RE,
  LOCATION_CONTEXT_PATH,
  OPEN_METEO_GEOCODE_CACHE,
  PROACTIVE_CONFIG_PATH,
  PROACTIVE_STATE_PATH,
  PROACTIVE_WATCH_INTERVAL_MS,
  RAIN_CHECK_INTERVAL_MS,
  REMINDERS_PATH,
  REMINDER_CATEGORIES,
  REMINDER_REPEATS,
  WEATHER_CACHE_TTL_MS,
} from './config.mjs';
import {
  formatShanghaiDate,
  formatShanghaiHHMM,
  formatShanghaiMonthDay,
  getShanghaiParts,
  getShanghaiWeekday,
  makeShanghaiTs,
  parseHHMMToMinutes,
  readJsonFile,
  writeJsonAtomic,
} from './utils.mjs';
import { broadcastSse } from './sse.mjs';
import {
  OTP_RE,
  classifyPhoneEventTopics,
  createInboxItem,
  extractPickupFromText,
  isInterestingForBackground,
  isWeChatOrNoLlmEvent,
  parseDueTimeFromSms,
} from './inbox.mjs';
import {
  getConnectorById,
  getConnectors,
  listShipments,
  saveShipments,
  upsertShipment,
} from './connectors-hub.mjs';
import { curlFetchOnce, fetchUrlSmart } from './link-reader.mjs';
import { amapPlanRoute, amapWeather, getAmapConfig } from '../connectors/amap.mjs';
import { callOpenClaw } from './openclaw.mjs';
import { listPlugins, matchPluginSubscriptions } from './plugins.mjs';
import { queryQWeather } from '../connectors/qweather.mjs';
import { extractFoodPickupFromText, extractTravelFromText, extractTrackingNumbers } from '../connectors/express.mjs';
import { listPlans, upsertPlan } from './plans.mjs';

let cachedProactiveWeather = { key: '', at: 0, value: null };
let lastWeatherSource = 'none';
let lastWeatherCity = '';
let lastRainCheckAt = 0;

export function getWeatherStatus() {
  return { lastWeatherSource, lastWeatherCity, lastRainCheckAt };
}

export async function readCalendarContext() {
  const data = await readJsonFile(CALENDAR_PATH, { events: [], updatedAt: 0 });
  const events = Array.isArray(data?.events) ? data.events : [];
  return {
    events: events.filter((e) => e && e.id && Number.isFinite(Number(e.startMs))),
    updatedAt: Number(data?.updatedAt || 0),
  };
}

export async function saveCalendarContext(rawEvents) {
  const list = (Array.isArray(rawEvents) ? rawEvents : [])
    .filter((e) => e && (e.title || e.id) && Number.isFinite(Number(e.startMs)))
    .map((e) => ({
      id: String(e.id || `cal-${e.startMs}-${String(e.title || '').slice(0, 12)}`).slice(0, 80),
      title: String(e.title || '(无标题)').trim().slice(0, 120),
      location: e.location ? String(e.location).trim().slice(0, 120) : '',
      description: e.description ? String(e.description).trim().slice(0, 300) : '',
      startMs: Number(e.startMs),
      endMs: Number(e.endMs || Number(e.startMs) + 3600_000),
      allDay: Boolean(e.allDay),
    }))
    .sort((a, b) => a.startMs - b.startMs)
    .slice(0, 80);
  const payload = { events: list, updatedAt: Date.now() };
  await writeJsonAtomic(CALENDAR_PATH, payload);
  return payload;
}

export function parseDueAtMs(raw) {
  if (typeof raw === 'number' && Number.isFinite(raw)) return raw;
  const s = String(raw || '').trim();
  if (!s) return NaN;
  if (/^\d{10,13}$/.test(s)) {
    const n = Number(s);
    return s.length === 10 ? n * 1000 : n;
  }
  const hasTz = /[zZ]|[+-]\d{2}:\d{2}$/.test(s);
  const normalized = hasTz ? s : (s.includes('T') ? `${s}+08:00` : `${s.replace(' ', 'T')}+08:00`);
  return Date.parse(normalized);
}

export function normalizeLeadMinutes(raw) {
  if (!Array.isArray(raw)) return [1440, 60, 15];
  const nums = raw
    .map((n) => Math.round(Number(n)))
    .filter((n) => Number.isFinite(n) && n >= 0 && n <= 10_080);
  if (nums.length === 0) return [1440, 60, 15];
  return Array.from(new Set(nums)).sort((a, b) => b - a).slice(0, 4);
}

export async function getProactiveConfig() {
  const saved = await readJsonFile(PROACTIVE_CONFIG_PATH, {});
  const merged = { ...DEFAULT_PROACTIVE_CONFIG };
  if (saved && typeof saved === 'object') {
    for (const key of Object.keys(DEFAULT_PROACTIVE_CONFIG)) {
      if (saved[key] === undefined) continue;
      if (typeof DEFAULT_PROACTIVE_CONFIG[key] === 'boolean') {
        merged[key] = Boolean(saved[key]);
      } else if (typeof DEFAULT_PROACTIVE_CONFIG[key] === 'number') {
        const n = Math.round(Number(saved[key]));
        if (Number.isFinite(n)) merged[key] = n;
      } else if (typeof saved[key] === 'string') {
        merged[key] = saved[key].trim();
      }
    }
  }
  merged.hydrationIntervalMinutes = Math.min(360, Math.max(30, merged.hydrationIntervalMinutes || 120));
  for (const tk of ['quietStart', 'quietEnd', 'morningWeatherTime', 'bedtimeTime', 'parcelFollowupTime', 'hydrationStart', 'hydrationEnd']) {
    if (!HHMM_RE.test(merged[tk])) merged[tk] = DEFAULT_PROACTIVE_CONFIG[tk];
  }
  merged.weatherCity = String(merged.weatherCity || '').slice(0, 40);
  return merged;
}

export async function saveProactiveConfig(patch = {}) {
  const prev = await getProactiveConfig();
  const next = { ...prev };
  for (const key of Object.keys(DEFAULT_PROACTIVE_CONFIG)) {
    if (patch[key] === undefined) continue;
    if (typeof DEFAULT_PROACTIVE_CONFIG[key] === 'boolean') {
      next[key] = Boolean(patch[key]);
    } else if (typeof DEFAULT_PROACTIVE_CONFIG[key] === 'number') {
      const n = Math.round(Number(patch[key]));
      if (Number.isFinite(n)) next[key] = n;
    } else if (typeof patch[key] === 'string') {
      next[key] = patch[key].trim();
    }
  }
  next.hydrationIntervalMinutes = Math.min(360, Math.max(30, next.hydrationIntervalMinutes || 120));
  for (const tk of ['quietStart', 'quietEnd', 'morningWeatherTime', 'bedtimeTime', 'parcelFollowupTime', 'hydrationStart', 'hydrationEnd']) {
    if (!HHMM_RE.test(next[tk])) next[tk] = prev[tk];
  }
  next.weatherCity = String(next.weatherCity || '').slice(0, 40);
  if (next.weatherCity !== prev.weatherCity) {
    cachedProactiveWeather = { key: '', at: 0, value: null };
  }
  await writeJsonAtomic(PROACTIVE_CONFIG_PATH, next);
  broadcastSse('proactive.config', { config: next, at: Date.now() });
  return next;
}


export function inferReminderCategory(title, source, rawCategory) {
  const c = typeof rawCategory === 'string' ? rawCategory.trim().toLowerCase() : '';
  if (REMINDER_CATEGORIES.has(c)) return c;
  const s = String(title || '');
  if (/取快递|取件|包裹|驿站|丰巢|菜鸟/.test(s)) return 'parcel';
  if (/还款|账单|信用卡|房租|缴费|水费|电费|燃气|物业/.test(s)) return 'bill';
  if (/航班|高铁|列车|火车|动车|登机|检票|出发|车次/.test(s)) return 'travel';
  if (/天气|带伞|降温|下雨/.test(s)) return 'weather';
  if (/早睡|睡觉|休息|熬夜|晚安/.test(s)) return 'sleep';
  if (/喝水|吃药|服药|体检|复查|护眼|活动|伸展|运动|锻炼/.test(s)) return 'health';
  if (source === 'sms') return 'parcel';
  return 'schedule';
}

export function computeNextRepeatDueAt(dueAtMs, repeat, nowMs = Date.now(), { forceAdvance = false } = {}) {
  const r = String(repeat || 'none').toLowerCase();
  if (!REMINDER_REPEATS.has(r) || r === 'none') return dueAtMs;
  const orig = getShanghaiParts(dueAtMs);
  let { year, month, day } = orig;
  const { hour, minute } = orig;

  const advanceDays = (n) => {
    const dt = new Date(Date.UTC(year, month - 1, day + n));
    year = dt.getUTCFullYear();
    month = dt.getUTCMonth() + 1;
    day = dt.getUTCDate();
  };

  let guard = 0;
  let candidate = dueAtMs;
  const targetMin = forceAdvance ? Math.max(nowMs + 60_000, dueAtMs) : nowMs + 60_000;
  while (candidate <= targetMin && guard++ < 400) {
    if (r === 'daily') {
      advanceDays(1);
    } else if (r === 'weekly') {
      advanceDays(7);
    } else if (r === 'weekdays') {
      advanceDays(1);
      while ([0, 6].includes(getShanghaiWeekday(year, month, day))) {
        advanceDays(1);
      }
    } else if (r === 'weekends') {
      advanceDays(1);
      while (![0, 6].includes(getShanghaiWeekday(year, month, day))) {
        advanceDays(1);
      }
    } else if (r === 'monthly') {
      month += 1;
      if (month > 12) {
        month = 1;
        year += 1;
      }
      const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
      day = Math.min(orig.day, lastDay);
    }
    candidate = makeShanghaiTs(year, month, day, hour, minute);
  }
  return candidate;
}

export async function clearReminderSentKeys(reminderId) {
  try {
    const state = await readJsonFile(PROACTIVE_STATE_PATH, { sentKeys: {} });
    const sentKeys = (state && typeof state.sentKeys === 'object' && state.sentKeys) ? state.sentKeys : {};
    const prefix = `rem:${reminderId}:`;
    let changed = false;
    for (const k of Object.keys(sentKeys)) {
      if (k.startsWith(prefix)) {
        delete sentKeys[k];
        changed = true;
      }
    }
    if (changed) {
      await writeJsonAtomic(PROACTIVE_STATE_PATH, { sentKeys });
    }
  } catch {}
}

export async function markPickupCollected({ code = '', trackingNo = '', eventId = '', reminderId = '' } = {}) {
  const normCode = String(code || '').trim().toUpperCase();
  const normTrack = String(trackingNo || '').trim().toUpperCase();
  const normEventId = String(eventId || '').trim();
  const normRemId = String(reminderId || '').trim();
  if (!normCode && !normTrack && !normEventId && !normRemId) {
    return { clearedShipments: 0, clearedReminders: 0 };
  }

  let clearedShipments = 0;
  try {
    const items = await listShipments();
    let dirty = false;
    for (const s of items) {
      if (s.status === 'signed') continue;
      const sCode = String(s.pickupCode || '').trim().toUpperCase();
      const sTrack = String(s.trackingNo || '').trim().toUpperCase();
      const hitCode = normCode && (sCode === normCode || sTrack === `PICKUP-${normCode}`);
      const hitTrack = normTrack && sTrack === normTrack;
      const hitEvent = normEventId && (s.smsEventId === normEventId || s.id === normEventId);
      if (hitCode || hitTrack || hitEvent) {
        s.status = 'signed';
        s.statusLabel = '已签收';
        s.updatedAt = Date.now();
        clearedShipments++;
        dirty = true;
      }
    }
    if (dirty) await saveShipments(items);
  } catch {}

  let clearedReminders = 0;
  try {
    const reminders = await listReminders();
    let dirty = false;
    for (const r of reminders) {
      if (r.status !== 'active') continue;
      const rCode = String(r.pickupCode || '').trim().toUpperCase();
      const titleUp = String(r.title || '').toUpperCase();
      const hitId = normRemId && r.id === normRemId;
      const hitCode = normCode && (rCode === normCode || (r.category === 'parcel' && titleUp.includes(normCode)));
      const hitTrack = normTrack && titleUp.includes(normTrack);
      if (hitId || hitCode || hitTrack) {
        r.status = 'done';
        r.updatedAt = Date.now();
        clearedReminders++;
        dirty = true;
      }
    }
    if (dirty) {
      await writeJsonAtomic(REMINDERS_PATH, { items: reminders });
      broadcastSse('reminders.changed', { at: Date.now() });
    }
  } catch {}

  return { clearedShipments, clearedReminders };
}

export function extractBillDueFromText(text, refMs = Date.now()) {
  const s = String(text || '');
  if (!s.trim() || OTP_RE.test(s)) return null;
  if (/广告|推广|退订|额度提升|借款|分期优惠|邀请|领券/.test(s)) return null;
  if (!/信用卡|账单|还款|花呗|白条|房租|电费|水费|燃气费|物业费/.test(s)) return null;

  const dateMatch = s.match(/(?:最后还款日|还款日|到期还款日|应还款日|请于|截止)[^\d]{0,8}(?:(20\d{2})\s*[年/-]\s*)?(\d{1,2})\s*[月/-]\s*(\d{1,2})\s*[日号]?/);
  if (!dateMatch) return null;

  const nowParts = getShanghaiParts(refMs);
  const year = dateMatch[1] ? Number(dateMatch[1]) : nowParts.year;
  const month = Number(dateMatch[2]);
  const day = Number(dateMatch[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  let dueAtMs = makeShanghaiTs(year, month, day, 10, 0);
  if (!dateMatch[1] && dueAtMs < refMs - 7 * 24 * 3600_000) {
    dueAtMs = makeShanghaiTs(year + 1, month, day, 10, 0);
  }
  if (!Number.isFinite(dueAtMs)) return null;

  const amtMatch = s.match(/(?:应还|账单金额|金额|共|人民币|¥)\s*([0-9]+(?:\.[0-9]{1,2})?)\s*元?/);
  const amountText = amtMatch ? `应还约 ${amtMatch[1]} 元` : '';
  let label = '账单还款';
  if (/信用卡/.test(s)) label = '信用卡还款';
  else if (/花呗/.test(s)) label = '花呗还款';
  else if (/白条/.test(s)) label = '京东白条还款';
  else if (/房租/.test(s)) label = '交房租';
  else if (/电费/.test(s)) label = '交电费';
  else if (/水费/.test(s)) label = '交水费';
  else if (/燃气/.test(s)) label = '交燃气费';
  else if (/物业/.test(s)) label = '交物业费';

  return {
    title: label,
    dueAtMs,
    note: amountText || s.slice(0, 60),
  };
}

export async function readRemindersRaw() {
  const data = await readJsonFile(REMINDERS_PATH, { items: [] });
  const raw = Array.isArray(data?.items) ? data.items : [];
  const now = Date.now();
  return raw.flatMap((r, idx) => {
    if (!r || typeof r !== 'object') return [];
    const title = String(r.title || '').trim().slice(0, 100);
    const dueAt = parseDueAtMs(r.dueAt ?? r.dueAtIso);
    if (!title || Number.isNaN(dueAt)) return [];
    const source = ['chat', 'calendar', 'sms', 'manual'].includes(r.source) ? r.source : 'chat';
    const repeat = REMINDER_REPEATS.has(String(r.repeat || '').toLowerCase()) ? String(r.repeat).toLowerCase() : 'none';
    const category = inferReminderCategory(title, source, r.category);
    return [{
      ...r,
      id: r.id ? String(r.id) : `rem-${dueAt}-${idx}`,
      title,
      dueAt,
      leadMinutes: normalizeLeadMinutes(r.leadMinutes),
      source,
      category,
      repeat,
      ...(r.pickupCode ? { pickupCode: String(r.pickupCode).trim().slice(0, 32) } : {}),
      ...(r.station ? { station: String(r.station).trim().slice(0, 80) } : {}),
      note: r.note ? String(r.note).trim().slice(0, 240) : '',
      urgent: Boolean(r.urgent),
      status: r.status === 'done' ? 'done' : 'active',
      createdAt: Number(r.createdAt) || now,
      updatedAt: Number(r.updatedAt) || now,
    }];
  });
}

export async function listReminders() {
  const now = Date.now();
  const cutoff = now - 7 * 24 * 3600_000;
  const raw = await readRemindersRaw();
  const cleaned = raw.filter((r) => {
    if (!r || !r.id || !r.title) return false;
    if (r.status === 'done') return (r.updatedAt || r.dueAt || 0) >= cutoff;
    return Number(r.dueAt || 0) >= cutoff;
  });
  if (cleaned.length !== raw.length) {
    await writeJsonAtomic(REMINDERS_PATH, { items: cleaned });
  }
  cleaned.sort((a, b) => {
    if (a.status !== b.status) return a.status === 'active' ? -1 : 1;
    return Number(a.dueAt || 0) - Number(b.dueAt || 0);
  });
  return cleaned;
}

export async function upsertReminder(input) {
  const title = String(input?.title || '').trim().slice(0, 100);
  const dueAt = parseDueAtMs(input?.dueAt ?? input?.dueAtIso);
  if (!title || Number.isNaN(dueAt)) {
    throw Object.assign(new Error('title and valid dueAt are required'), { status: 400 });
  }
  const items = await listReminders();
  const now = Date.now();
  const normTitle = title.toLowerCase().replace(/\s+/g, '');
  const existingIdx = items.findIndex((it) => {
    if (input.id && it.id === String(input.id)) return true;
    const itNorm = String(it.title || '').toLowerCase().replace(/\s+/g, '');
    return it.status === 'active' && itNorm === normTitle && Math.abs(Number(it.dueAt) - dueAt) <= 30 * 60_000;
  });
  const source = ['chat', 'calendar', 'sms', 'manual'].includes(input.source) ? input.source : 'chat';
  const repeat = REMINDER_REPEATS.has(String(input.repeat || '').toLowerCase()) ? String(input.repeat).toLowerCase() : 'none';
  const category = inferReminderCategory(title, source, input.category);
  const leadMinutes = normalizeLeadMinutes(input.leadMinutes);
  const record = {
    id: existingIdx >= 0
      ? items[existingIdx].id
      : (input.id && ID_RE.test(String(input.id)) ? String(input.id) : `rem-${now}-${Math.random().toString(36).slice(2, 6)}`),
    title,
    dueAt,
    leadMinutes,
    source,
    category,
    repeat,
    ...(input.pickupCode ? { pickupCode: String(input.pickupCode).trim().slice(0, 32) } : (existingIdx >= 0 && items[existingIdx].pickupCode ? { pickupCode: items[existingIdx].pickupCode } : {})),
    ...(input.station ? { station: String(input.station).trim().slice(0, 80) } : (existingIdx >= 0 && items[existingIdx].station ? { station: items[existingIdx].station } : {})),
    note: input.note ? String(input.note).trim().slice(0, 240) : '',
    urgent: Boolean(input.urgent),
    ...(typeof input.deepLinkUrl === 'string' && input.deepLinkUrl.trim() ? { deepLinkUrl: input.deepLinkUrl.trim() } : {}),
    ...(typeof input.deepLinkLabel === 'string' && input.deepLinkLabel.trim() ? { deepLinkLabel: input.deepLinkLabel.trim() } : {}),
    status: 'active',
    createdAt: existingIdx >= 0 ? items[existingIdx].createdAt : now,
    updatedAt: now,
  };
  if (existingIdx >= 0) {
    items[existingIdx] = record;
    await writeJsonAtomic(REMINDERS_PATH, { items });
    broadcastSse('reminders.changed', { id: record.id, at: now });
    return { item: record, created: false };
  }
  items.push(record);
  await writeJsonAtomic(REMINDERS_PATH, { items });
  broadcastSse('reminders.changed', { id: record.id, at: now });
  console.log(`[cca-hub] reminder saved: ${record.id} ${record.title}`);
  return { item: record, created: true };
}

export async function analyzePhoneEventFast(entry, { backfill = false } = {}) {
  if (isWeChatOrNoLlmEvent(entry)) return { handled: false, blocked: 'wechat-no-llm' };
  const text = `${entry?.title || ''} ${entry?.body || ''}`.trim();
  if (!text || OTP_RE.test(text)) return { handled: false };

  const cfg = await getProactiveConfig();
  const now = Date.now();
  const evTs = Number(entry.timestamp || entry.receivedAt || now);
  const isRecent = !backfill && (now - evTs) < 12 * 3600_000;
  const isRecentBackfill = backfill && (now - evTs) < 2 * 3600_000;

  // 0. Auto-clear parcels when user receives a "已取件 / 已签收" SMS
  if (/已取件|已签收|已取出|已领取|取件成功|签收成功/.test(text)) {
    const codeM = text.match(/(?:取件码|提货码|取货码|取件号|开箱码|开柜码)[:：\s为是「【]*([A-Za-z0-9]+(?:-[A-Za-z0-9]+)+|[A-Za-z]?[0-9]{4,8})/)
      || text.match(/(?<![0-9-])(\d{1,4}-\d{1,4}(?:-\d{2,5})?)(?![0-9-])/);
    const trackingHits = extractTrackingNumbers(text);
    const code = codeM && !/^20\d{2}-/.test(codeM[1]) ? codeM[1].toUpperCase() : '';
    if (code || trackingHits.length > 0) {
      await markPickupCollected({
        code,
        trackingNo: trackingHits[0]?.trackingNo || '',
      }).catch(() => {});
      return { handled: true, kind: 'pickup-collected' };
    }
  }

  // 1. Auto-capture courier tracking numbers into shipments.json
  try {
    const trackingHits = extractTrackingNumbers(text);
    for (const hit of trackingHits) {
      await upsertShipment({
        trackingNo: hit.trackingNo,
        carrierCode: hit.carrierCode,
        carrierName: hit.carrierName,
        source: entry.source || 'sms',
        latestTrace: text.slice(0, 120),
        status: 'in_transit',
        statusLabel: '运输中',
      });
    }
  } catch {}

  // 2. Travel tickets (12306 trains / flights)
  const travel = extractTravelFromText(text, evTs);
  if (travel && cfg.travelAndBillEnabled) {
    const dueMs = travel.dueAtMs && travel.dueAtMs > now + 10 * 60_000 ? travel.dueAtMs : null;
    const noteParts = [
      travel.station ? `站/航站楼：${travel.station}` : '',
      travel.seat ? `座位：${travel.seat}` : '',
      travel.gate ? `检票/登机口：${travel.gate}` : '',
    ].filter(Boolean);
    if (dueMs) {
      await upsertReminder({
        id: `sms-travel-${travel.code.toLowerCase().replace(/[^a-z0-9]/g, '')}`,
        title: travel.title,
        dueAt: dueMs,
        leadMinutes: [1440, 120, 45],
        source: 'sms',
        category: 'travel',
        note: noteParts.join(' · ') || '记得提前出发～',
        deepLinkUrl: travel.deepLinkUrl,
        deepLinkLabel: travel.deepLinkLabel,
      }).catch(() => {});
    }
    if (isRecent) {
      await createInboxItem({
        id: `travel-${travel.code.toLowerCase()}-${String(evTs).slice(-5)}`,
        title: `行程提醒：${travel.title}`,
        body: [dueMs ? `${formatShanghaiMonthDay(dueMs)} ${formatShanghaiHHMM(dueMs)}` : '', ...noteParts].filter(Boolean).join(' · ') || text.slice(0, 120),
        urgent: false,
        category: 'travel',
        deepLinkUrl: travel.deepLinkUrl,
        deepLinkLabel: travel.deepLinkLabel,
      });
      return { handled: true, kind: 'travel' };
    }
  }

  // 3. Bill repayment SMS (信用卡 / 花呗 / 白条 / 房租 / 水电燃气)
  if (cfg.travelAndBillEnabled) {
    const bill = extractBillDueFromText(text, evTs);
    if (bill && bill.dueAtMs > now + 15 * 60_000) {
      const dateTag = formatShanghaiDate(bill.dueAtMs).replace(/-/g, '');
      const billKey = `sms-bill-${dateTag}-${Math.abs(bill.title.split('').reduce((a, c) => ((a << 5) - a + c.charCodeAt(0)) | 0, 0)).toString(36).slice(0, 6)}`;
      await upsertReminder({
        id: billKey,
        title: bill.title,
        dueAt: bill.dueAtMs,
        leadMinutes: [1440, 180],
        source: 'sms',
        category: 'bill',
        note: bill.note,
      }).catch(() => {});
      if (isRecent) {
        await createInboxItem({
          id: billKey,
          title: `账单提醒：${bill.title}`,
          body: `还款日 ${formatShanghaiMonthDay(bill.dueAtMs)}${bill.note ? ` · ${bill.note}` : ''}，已帮你记下临近提醒～`,
          urgent: false,
          category: 'bill',
        });
        return { handled: true, kind: 'bill' };
      }
      return { handled: true, kind: 'bill-backfill' };
    }
  }

  // 4. Food & drink pickup codes (瑞幸 / 霸王茶姬 / 星巴克 / 肯德基 / 饿了么等)
  const food = extractFoodPickupFromText(text);
  if (food) {
    if (isRecent) {
      const conn = await getConnectorById('food-pickup');
      if (!conn || conn.access !== 'off') {
        const dayTag = formatShanghaiDate(evTs).replace(/-/g, '');
        const safeId = `food-${dayTag}-${food.code.toLowerCase().replace(/[^a-z0-9-]/g, '')}`.slice(0, 40);
        await createInboxItem({
          id: safeId,
          title: `${food.brand} 取餐码 ${food.code}`,
          body: food.store ? `${food.store}，餐已做好，凭码取餐～` : '餐已做好或即将备好，凭码取餐～',
          urgent: true,
          category: 'food',
          ...(food.deepLinkUrl ? { deepLinkUrl: food.deepLinkUrl, deepLinkLabel: food.deepLinkLabel } : {}),
        });
        return { handled: true, kind: 'food-pickup' };
      }
    }
    return { handled: true, kind: 'food-pickup-backfill' };
  }

  // 5. Parcel pickup codes
  const pickup = extractPickupFromText(text);
  if (pickup) {
    // Also mirror into shipments as arrived
    try {
      await upsertShipment({
        trackingNo: `PICKUP-${pickup.code}`,
        carrierCode: 'cainiao',
        carrierName: pickup.station || entry.app || '驿站包裹',
        status: 'arrived',
        statusLabel: '待取件',
        pickupCode: pickup.code,
        station: pickup.station || '',
        deadline: pickup.deadline || '',
        smsEventId: entry.id || '',
        latestTrace: text.slice(0, 120),
        source: entry.source || 'sms',
      });
    } catch {}

    const dueMs = parseDueTimeFromSms(text, evTs);
    if (dueMs && dueMs > now + 15 * 60_000) {
      await upsertReminder({
        id: `sms-pickup-${formatShanghaiDate(evTs).replace(/-/g, '')}-${pickup.code.toLowerCase().replace(/[^a-z0-9-]/g, '')}`.slice(0, 40),
        title: `取快递 ${pickup.code}`,
        dueAt: dueMs,
        leadMinutes: [60, 15],
        source: 'sms',
        category: 'parcel',
        pickupCode: pickup.code,
        station: pickup.station || '',
        note: pickup.station ? `地点：${pickup.station}` : '记得顺路去拿～',
        deepLinkUrl: 'cainiao://',
        deepLinkLabel: '打开菜鸟',
      }).catch(() => {});
    }
    if (cfg.enabled && cfg.parcelInstantEnabled && (isRecent || isRecentBackfill)) {
      const dayTag = formatShanghaiDate(evTs).replace(/-/g, '');
      const safeCode = pickup.code.toLowerCase().replace(/[^a-z0-9-]/g, '');
      const safeId = `pickup-${dayTag}-${safeCode}`.slice(0, 42);
      const state = await readJsonFile(PROACTIVE_STATE_PATH, { sentKeys: {} });
      const sentKeys = (state && typeof state.sentKeys === 'object' && state.sentKeys) ? state.sentKeys : {};
      const dedupKey = `parcel-inst:${dayTag}:${safeCode}`;
      if (!sentKeys[dedupKey]) {
        const stationText = pickup.station ? `${pickup.station}，` : '';
        const dueText = dueMs
          ? `记得在 ${formatShanghaiHHMM(dueMs)} 前去拿`
          : (pickup.deadline ? `请于 ${pickup.deadline} 领取` : '别忘了顺路拿回来');
        await createInboxItem({
          id: safeId,
          title: `快递到了，取件码 ${pickup.code}`,
          body: `${stationText}${dueText}～`,
          urgent: false,
          category: 'parcel',
          deepLinkUrl: 'cainiao://',
          deepLinkLabel: '打开菜鸟',
        });
        sentKeys[dedupKey] = now;
        await writeJsonAtomic(PROACTIVE_STATE_PATH, { sentKeys }).catch(() => {});
      }
      return { handled: true, kind: 'pickup' };
    }
    return { handled: true, kind: 'pickup-backfill' };
  }

  if (isRecent && isInterestingForBackground(entry)) {
    enqueueBackgroundEvent(entry);
    return { handled: true, kind: 'bg-queued' };
  }
  return { handled: false };
}

function isQuietHoursByConfig(cfg, nowMs = Date.now()) {
  if (cfg && cfg.quietHoursEnabled === false) return false;
  const startMin = parseHHMMToMinutes(cfg?.quietStart || '23:00', 23 * 60);
  const endMin = parseHHMMToMinutes(cfg?.quietEnd || '07:30', 7 * 60 + 30);
  if (startMin === endMin) return false;
  const nowMin = getShanghaiParts(nowMs).minutesOfDay;
  if (startMin > endMin) {
    return nowMin >= startMin || nowMin < endMin;
  }
  return nowMin >= startMin && nowMin < endMin;
}

function isWithinDailyWindow(nowMin, targetHHMM, windowMin = 20) {
  const targetMin = parseHHMMToMinutes(targetHHMM, -1);
  if (targetMin < 0) return false;
  const delta = (nowMin - targetMin + 1440) % 1440;
  return delta <= windowMin;
}

function wmoCodeToZh(code) {
  const c = Number(code);
  if (c === 0) return '晴';
  if (c === 1) return '晴间多云';
  if (c === 2) return '多云';
  if (c === 3) return '阴';
  if (c === 45 || c === 48) return '雾';
  if (c >= 51 && c <= 57) return '毛毛雨';
  if (c === 61 || c === 80) return '小雨';
  if (c === 63 || c === 81) return '中雨';
  if (c === 65 || c === 82 || c === 66 || c === 67) return '大雨';
  if (c === 71 || c === 85) return '小雪';
  if (c === 73) return '中雪';
  if (c === 75 || c === 86 || c === 77) return '大雪';
  if (c >= 95) return '雷阵雨';
  return '多云';
}

async function queryOpenMeteoFallback({ city, location }) {
  let lat = location && Number.isFinite(Number(location.lat)) ? Number(location.lat) : null;
  let lng = location && Number.isFinite(Number(location.lng)) ? Number(location.lng) : null;
  let cityName = String(city || '').trim();

  if ((lat === null || lng === null) && cityName) {
    const cached = OPEN_METEO_GEOCODE_CACHE.get(cityName);
    if (cached) {
      lat = cached.lat;
      lng = cached.lng;
      cityName = cached.name || cityName;
    } else {
      try {
        const geoUrl = `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(cityName)}&count=1&language=zh&format=json`;
        const geoRes = await fetchUrlSmart(geoUrl, { timeoutSec: 6 });
        if (geoRes.status >= 200 && geoRes.status < 300) {
          const geoJson = JSON.parse(geoRes.body || '{}');
          const hit = geoJson?.results?.[0];
          if (hit && Number.isFinite(Number(hit.latitude)) && Number.isFinite(Number(hit.longitude))) {
            lat = Number(hit.latitude);
            lng = Number(hit.longitude);
            const resolvedName = String(hit.name || cityName).trim();
            OPEN_METEO_GEOCODE_CACHE.set(cityName, { lat, lng, name: resolvedName });
            cityName = resolvedName;
          }
        }
      } catch {}
    }
  }

  if (lat === null || lng === null) {
    return { ok: false, source: 'open-meteo', error: '缺少有效城市或定位' };
  }

  const forecastUrl = `https://api.open-meteo.com/v1/forecast?latitude=${lat.toFixed(3)}&longitude=${lng.toFixed(3)}&current=temperature_2m,apparent_temperature,weather_code,relative_humidity_2m&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max&hourly=precipitation_probability,weather_code&forecast_days=2&timezone=Asia%2FShanghai`;
  const res = await fetchUrlSmart(forecastUrl, { timeoutSec: 8 });
  if (res.status < 200 || res.status >= 300) {
    return { ok: false, source: 'open-meteo', error: `Open-Meteo HTTP ${res.status}` };
  }
  const data = JSON.parse(res.body || '{}');
  const cur = data.current || {};
  const daily = data.daily || {};
  const hourly = data.hourly || {};

  const now = {
    text: wmoCodeToZh(cur.weather_code),
    temp: Number.isFinite(Number(cur.temperature_2m)) ? Math.round(Number(cur.temperature_2m)) : undefined,
    feelsLike: Number.isFinite(Number(cur.apparent_temperature)) ? Math.round(Number(cur.apparent_temperature)) : undefined,
    humidity: Number.isFinite(Number(cur.relative_humidity_2m)) ? Math.round(Number(cur.relative_humidity_2m)) : undefined,
  };
  const today = Array.isArray(daily.time) && daily.time.length > 0
    ? {
        fxDate: daily.time[0],
        textDay: wmoCodeToZh(daily.weather_code?.[0]),
        textNight: wmoCodeToZh(daily.weather_code?.[0]),
        tempMin: Number.isFinite(Number(daily.temperature_2m_min?.[0])) ? Math.round(Number(daily.temperature_2m_min[0])) : undefined,
        tempMax: Number.isFinite(Number(daily.temperature_2m_max?.[0])) ? Math.round(Number(daily.temperature_2m_max[0])) : undefined,
        precipProb: Number.isFinite(Number(daily.precipitation_probability_max?.[0])) ? Math.round(Number(daily.precipitation_probability_max[0])) : 0,
      }
    : null;

  let rainAlert = false;
  let minutelySummary = '';
  const shParts = getShanghaiParts(Date.now());
  const pad = (n) => String(n).padStart(2, '0');
  const curHourKey = `${shParts.year}-${pad(shParts.month)}-${pad(shParts.day)}T${pad(shParts.hour)}:00`;
  const hTimes = Array.isArray(hourly.time) ? hourly.time : [];
  const startIdx = Math.max(0, hTimes.indexOf(curHourKey));
  for (let i = startIdx; i < Math.min(hTimes.length, startIdx + 3); i++) {
    const prob = Number(hourly.precipitation_probability?.[i] || 0);
    const wCode = Number(hourly.weather_code?.[i] || 0);
    if (prob >= 60 || (wCode >= 51 && wCode <= 99)) {
      rainAlert = true;
      const hh = String(hTimes[i] || '').slice(11, 16);
      minutelySummary = `${hh || '接下来'} 附近降水概率约 ${prob || 70}%（${wmoCodeToZh(wCode)}）`;
      break;
    }
  }

  return {
    ok: true,
    source: 'open-meteo',
    city: cityName || '当前位置',
    now,
    today,
    minutelySummary,
    rainAlert,
    alerts: [],
    air: null,
    indices: [],
  };
}

async function resolveWeatherForProactive(cfg, { force = false } = {}) {
  const [connectors, savedLoc] = await Promise.all([
    getConnectors().catch(() => []),
    readJsonFile(LOCATION_CONTEXT_PATH, null),
  ]);
  const byId = new Map(connectors.map((c) => [c.id, c]));
  const qw = byId.get('qweather');
  const amap = byId.get('amap');

  const cityOverride = String(cfg?.weatherCity || '').trim();
  const locObj = !cityOverride && savedLoc && Number.isFinite(Number(savedLoc.lat)) && Number.isFinite(Number(savedLoc.lng))
    ? { lat: Number(savedLoc.lat), lng: Number(savedLoc.lng) }
    : null;
  const city = cityOverride
    || String(savedLoc?.city || '').trim()
    || String(qw?.config?.defaultCity || '').trim()
    || String(amap?.config?.defaultCity || '').trim()
    || '';

  const cacheKey = `${city}|${locObj ? `${locObj.lat.toFixed(2)},${locObj.lng.toFixed(2)}` : ''}`;
  if (!force && cachedProactiveWeather.value && cachedProactiveWeather.key === cacheKey && Date.now() - cachedProactiveWeather.at < WEATHER_CACHE_TTL_MS) {
    return cachedProactiveWeather.value;
  }

  const finish = (val) => {
    if (val?.ok) {
      cachedProactiveWeather = { key: cacheKey, at: Date.now(), value: val };
      lastWeatherSource = val.source;
      lastWeatherCity = val.city || city;
    }
    return val;
  };

  if (!city && !locObj) {
    return {
      ok: false,
      source: 'none',
      city: '',
      error: '还没有设置城市，也没获取到定位',
    };
  }

  // Tier 1: QWeather
  if (qw && qw.access !== 'off' && qw.config?.apiKey) {
    try {
      const res = await queryQWeather({
        apiKey: qw.config.apiKey,
        apiHost: qw.config.apiHost,
        city,
        location: locObj,
        curlFetchOnce,
      });
      if (res?.ok) {
        return finish({
          ok: true,
          source: 'qweather',
          city: res.city || city,
          now: res.now || null,
          today: res.forecast3d?.[0] || null,
          minutelySummary: res.minutelySummary || '',
          rainAlert: Boolean(res.rainAlert),
          alerts: Array.isArray(res.alerts) ? res.alerts : [],
          air: res.air || null,
          indices: Array.isArray(res.indices) ? res.indices : [],
        });
      }
    } catch {}
  }

  // Tier 2: Amap Weather
  const amapKey = String(amap?.config?.apiKey || process.env.AMAP_WEB_KEY || '').trim();
  if ((!amap || amap.access !== 'off') && amapKey) {
    try {
      const res = await amapWeather({ city, location: locObj, apiKey: amapKey });
      if (res?.ok) {
        const today = res.forecast3d?.[0] || null;
        const rainText = `${res.now?.text || ''} ${today?.textDay || ''} ${today?.textNight || ''}`;
        return finish({
          ok: true,
          source: 'amap',
          city: res.city || city,
          now: res.now || null,
          today,
          minutelySummary: '',
          rainAlert: /雨|雪/.test(rainText),
          alerts: [],
          air: null,
          indices: [],
        });
      }
    } catch {}
  }

  // Tier 3: Open-Meteo zero-config fallback
  try {
    const res = await queryOpenMeteoFallback({ city, location: locObj });
    if (res?.ok) return finish(res);
    return res;
  } catch (err) {
    return {
      ok: false,
      source: 'none',
      city,
      error: err?.message || '天气服务暂时不可用',
    };
  }
}

function formatMorningWeatherReminder(weather) {
  const cityLabel = weather.city ? `${weather.city}` : '今天';
  const now = weather.now || {};
  const today = weather.today || {};
  const cond = today.textDay || now.text || '';
  const hasTempRange = today.tempMin !== undefined && today.tempMax !== undefined && today.tempMin !== '' && today.tempMax !== '';
  const tempSwing = hasTempRange ? Number(today.tempMax) - Number(today.tempMin) : 0;
  const rainHint = weather.rainAlert || /雨|雪/.test(`${cond} ${today.textNight || ''} ${now.text || ''}`);

  let title = `早安天气 · ${cityLabel}`;
  if (cond && hasTempRange) {
    title = `早安 · ${cityLabel} ${cond} ${today.tempMin}~${today.tempMax}°C`;
  } else if (now.text && now.temp !== undefined) {
    title = `早安 · ${cityLabel} ${now.text} ${now.temp}°C`;
  }

  const tips = [];
  if (now.temp !== undefined && now.text) {
    tips.push(`当前 ${now.text} ${now.temp}°C${now.feelsLike !== undefined ? `（体感 ${now.feelsLike}°C）` : ''}`);
  }
  if (Array.isArray(weather.alerts) && weather.alerts.length > 0) {
    tips.push(`预警：${weather.alerts[0]}`);
  }
  if (weather.minutelySummary) {
    tips.push(weather.minutelySummary);
  }
  if (rainHint) {
    tips.push('今天可能会有降水，出门记得带把伞');
  } else if (tempSwing >= 10) {
    tips.push(`早晚温差约 ${tempSwing}°C，记得带件外套`);
  } else if (hasTempRange && Number(today.tempMax) <= 10) {
    tips.push('今天偏冷，出门多穿一点');
  } else if (hasTempRange && Number(today.tempMax) >= 32) {
    tips.push('今天挺热的，注意防晒和补水');
  }
  if (weather.air && Number(weather.air.aqi) > 100) {
    tips.push(`空气质量 AQI ${weather.air.aqi}（${weather.air.category || '偏高'}），敏感的话戴个口罩`);
  }
  if (Array.isArray(weather.indices) && weather.indices.length > 0 && tips.length < 3) {
    const dressing = weather.indices.find((i) => /穿衣/.test(i.name || ''));
    if (dressing?.text) tips.push(dressing.text.slice(0, 46));
  }
  if (tips.length === 0) {
    tips.push('新的一天慢慢开始，祝你今天顺心～');
  }
  return { title, body: tips.join('。') };
}

export async function runMorningWeatherScene(cfg, { force = false } = {}) {
  const weather = await resolveWeatherForProactive(cfg, { force });
  if (!weather?.ok) {
    return {
      ok: false,
      triggered: false,
      message: weather?.error || '暂未获取到天气（请在主动提醒里填写城市，或授予定位权限）',
    };
  }
  const { title, body } = formatMorningWeatherReminder(weather);
  const dayTag = formatShanghaiDate(Date.now()).replace(/-/g, '');
  const id = force ? `pro-wx-test-${Date.now().toString(36)}` : `pro-wx-${dayTag}`;
  const item = await createInboxItem({
    id,
    title,
    body,
    urgent: false,
    category: 'weather',
  });
  return { ok: true, triggered: true, item, message: `已发送早间天气（${weather.source}）` };
}

export async function runRainAlertScene(cfg, state, { force = false } = {}) {
  const weather = await resolveWeatherForProactive(cfg, { force });
  lastRainCheckAt = Date.now();
  if (!weather?.ok) {
    return {
      ok: false,
      triggered: false,
      message: weather?.error || '暂未获取到降雨信息',
    };
  }
  const hasAlert = Array.isArray(weather.alerts) && weather.alerts.length > 0;
  const shouldAlert = weather.rainAlert || hasAlert;
  if (!shouldAlert) {
    return {
      ok: true,
      triggered: false,
      message: `当前 ${weather.city || '所在地'} 暂无降雨或气象预警`,
    };
  }
  const alertSig = `${weather.city}|${hasAlert ? weather.alerts[0] : ''}|${weather.rainAlert ? 'rain' : ''}`;
  const cooldownKey = `rain:${alertSig.toLowerCase().replace(/\s+/g, '').slice(0, 48)}`;
  const lastAt = Number(state?.sentKeys?.[cooldownKey] || 0);
  if (!force && lastAt && Date.now() - lastAt < 4 * 3600_000) {
    return { ok: true, triggered: false, message: '近期已提醒过该降雨/预警' };
  }
  const title = hasAlert ? `气象预警：${weather.city || ''}`.trim() : `可能会下雨：${weather.city || '注意带伞'}`;
  const parts = [];
  if (hasAlert) parts.push(weather.alerts.slice(0, 2).join('；'));
  if (weather.minutelySummary) parts.push(weather.minutelySummary);
  else if (weather.rainAlert) parts.push('接下来可能有降水，出门记得带伞并留意路面。');
  const item = await createInboxItem({
    id: force ? `pro-rain-test-${Date.now().toString(36)}` : `pro-rain-${Date.now().toString(36)}`,
    title,
    body: parts.join('。'),
    urgent: hasAlert,
    category: 'weather',
  });
  if (state?.sentKeys) {
    state.sentKeys[cooldownKey] = Date.now();
  }
  return { ok: true, triggered: true, item, message: '已发送降雨/气象预警' };
}

export async function runParcelFollowupScene(cfg, { force = false } = {}) {
  const now = Date.now();
  const [shipments, reminders] = await Promise.all([
    listShipments().catch(() => []),
    listReminders().catch(() => []),
  ]);
  const sevenDaysAgo = now - 7 * 24 * 3600_000;
  const arrived = shipments.filter((s) => s.status === 'arrived' && (s.updatedAt || s.createdAt || 0) >= sevenDaysAgo);
  const parcelRems = reminders.filter((r) => r.status === 'active' && r.category === 'parcel' && r.dueAt >= sevenDaysAgo);

  const lines = [];
  const seenCodes = new Set();
  for (const s of arrived) {
    const code = String(s.pickupCode || '').trim().toUpperCase();
    if (code) seenCodes.add(code);
    lines.push(code ? `${code}${s.station ? `（${s.station}）` : ''}` : (s.label || s.carrierName));
  }
  for (const r of parcelRems) {
    const code = String(r.pickupCode || '').trim().toUpperCase();
    if (code && seenCodes.has(code)) continue;
    lines.push(code ? `${code}${r.station ? `（${r.station}）` : ''}` : r.title);
  }

  if (lines.length === 0) {
    return {
      ok: true,
      triggered: false,
      message: '目前没有待取的快递',
    };
  }
  const dayTag = formatShanghaiDate(now).replace(/-/g, '');
  const title = lines.length === 1 ? `还有 1 个快递没取` : `还有 ${lines.length} 个快递待取`;
  const shown = lines.slice(0, 5).join('、');
  const more = lines.length > 5 ? ` 等 ${lines.length} 件` : '';
  const body = `回家顺路记得拿：${shown}${more}。取完跟我说一声或点「已取」就不提醒啦～`;
  const item = await createInboxItem({
    id: force ? `pro-pcl-test-${Date.now().toString(36)}` : `pro-pcl-${dayTag}`,
    title,
    body,
    urgent: false,
    category: 'parcel',
    deepLinkUrl: 'cainiao://',
    deepLinkLabel: '查看取件码',
  });
  return { ok: true, triggered: true, item, message: `已发送 ${lines.length} 件待取汇总提醒` };
}

export async function runBedtimeScene(cfg, { force = false } = {}) {
  const now = Date.now();
  const sh = getShanghaiParts(now);
  const tomorrowStart = makeShanghaiTs(sh.year, sh.month, sh.day + 1, 0, 0);
  const tomorrowMorningEnd = makeShanghaiTs(sh.year, sh.month, sh.day + 1, 10, 0);
  const [cal, reminders] = await Promise.all([
    readCalendarContext().catch(() => ({ events: [] })),
    listReminders().catch(() => []),
  ]);

  const morningItems = [
    ...cal.events
      .filter((e) => !e.allDay && e.startMs >= tomorrowStart && e.startMs <= tomorrowMorningEnd)
      .map((e) => ({ at: e.startMs, title: e.title })),
    ...reminders
      .filter((r) => r.status === 'active' && r.dueAt >= tomorrowStart && r.dueAt <= tomorrowMorningEnd)
      .map((r) => ({ at: r.dueAt, title: r.title })),
  ].sort((a, b) => a.at - b.at);

  const dayIndex = (sh.year * 372 + sh.month * 31 + sh.day) % 4;
  let title = '该准备早点睡啦';
  let body = '';
  if (morningItems.length > 0) {
    const earliest = morningItems[0];
    const hhmm = formatShanghaiHHMM(earliest.at);
    title = `早点休息，明早 ${hhmm} 有安排`;
    body = `明天一早有「${earliest.title}」，今晚放下手机早点睡，明天精神会好很多。晚安～`;
  } else {
    const prompts = [
      '今天辛苦啦，洗个热水澡早点躺下，少刷一会儿手机，晚安～',
      '时间不早了，把剩下的事留给明天吧，好好睡一觉最要紧。晚安～',
      '夜深了，记得让眼睛歇一歇，盖好被子早点睡哦。晚安～',
      '今天的进度已经很棒了，现在可以安心关灯休息啦。晚安～',
    ];
    body = prompts[dayIndex];
  }

  const dayTag = formatShanghaiDate(now).replace(/-/g, '');
  const item = await createInboxItem({
    id: force ? `pro-sleep-test-${Date.now().toString(36)}` : `pro-sleep-${dayTag}`,
    title,
    body,
    urgent: false,
    category: 'sleep',
  });
  return { ok: true, triggered: true, item, message: '已发送早睡晚安提醒' };
}

export async function runHydrationScene(cfg, state, { force = false } = {}) {
  const now = Date.now();
  const sh = getShanghaiParts(now);
  const prompts = [
    '忙了一阵啦，喝几口温水，顺便看看远处让眼睛放松一分钟。',
    '起来伸个懒腰、喝口水吧，别一直盯着屏幕哦。',
    '提醒补水时间～喝杯水活动一下肩颈，效率会更高。',
    '稍微歇一口气，喝点水润润喉咙，再继续忙吧。',
  ];
  const slot = Math.floor(sh.minutesOfDay / Math.max(30, cfg.hydrationIntervalMinutes || 120));
  const body = prompts[slot % prompts.length];
  const dayTag = formatShanghaiDate(now).replace(/-/g, '');
  const item = await createInboxItem({
    id: force ? `pro-hydro-test-${Date.now().toString(36)}` : `pro-hydro-${dayTag}-${slot}`,
    title: '喝口水，活动一下',
    body,
    urgent: false,
    category: 'health',
  });
  if (state?.sentKeys) {
    state.sentKeys[`hydro:${dayTag}:${slot}`] = now;
    state.sentKeys['hydro:lastAt'] = now;
  }
  return { ok: true, triggered: true, item, message: '已发送喝水/护眼提醒' };
}

export function startProactiveWatcher() {
  const tick = async () => {
    try {
      const cfg = await getProactiveConfig();
      if (!cfg.enabled) return;

      const now = Date.now();
      const state = await readJsonFile(PROACTIVE_STATE_PATH, { sentKeys: {} });
      const sentKeys = (state && typeof state.sentKeys === 'object' && state.sentKeys) ? state.sentKeys : {};
      state.sentKeys = sentKeys;
      let dirty = false;

      // Prune keys older than 14 days
      const pruneBefore = now - 14 * 24 * 3600_000;
      for (const [k, ts] of Object.entries(sentKeys)) {
        if (k === 'hydro:lastAt') continue;
        if (Number(ts) < pruneBefore) {
          delete sentKeys[k];
          dirty = true;
        }
      }

      const quiet = isQuietHoursByConfig(cfg, now);
      const todayStr = formatShanghaiDate(now);
      const tomorrowStr = formatShanghaiDate(now + 24 * 3600_000);
      const sh = getShanghaiParts(now);
      const shanghaiHour = sh.hour;
      const nowMin = sh.minutesOfDay;
      const dayTag = todayStr.replace(/-/g, '');

      // Scene A: Morning weather & umbrella nudge
      if (cfg.morningWeatherEnabled && isWithinDailyWindow(nowMin, cfg.morningWeatherTime, 25)) {
        const key = `scene:weather:${dayTag}`;
        if (!sentKeys[key]) {
          const res = await runMorningWeatherScene(cfg, { force: false });
          if (res.triggered) {
            sentKeys[key] = now;
            dirty = true;
          }
        }
      }

      // Scene B: Sudden rain / weather alert polling (every 30 min outside quiet hours)
      if (cfg.rainAlertEnabled && !quiet && now - lastRainCheckAt >= RAIN_CHECK_INTERVAL_MS) {
        const res = await runRainAlertScene(cfg, state, { force: false });
        if (res.triggered) dirty = true;
      }

      // Scene C: Evening uncollected parcel summary follow-up
      if (cfg.parcelFollowupEnabled && !quiet && isWithinDailyWindow(nowMin, cfg.parcelFollowupTime, 25)) {
        const key = `scene:parcel:${dayTag}`;
        if (!sentKeys[key]) {
          const res = await runParcelFollowupScene(cfg, { force: false });
          sentKeys[key] = now;
          dirty = true;
        }
      }

      // Scene D: Bedtime sleep-early reminder (exempt from quiet hours)
      if (cfg.bedtimeEnabled && isWithinDailyWindow(nowMin, cfg.bedtimeTime, 25)) {
        const key = `scene:bedtime:${dayTag}`;
        if (!sentKeys[key]) {
          const res = await runBedtimeScene(cfg, { force: false });
          if (res.triggered) {
            sentKeys[key] = now;
            dirty = true;
          }
        }
      }

      // Scene E: Daytime hydration / eye-break reminder
      if (cfg.hydrationEnabled && !quiet) {
        const startMin = parseHHMMToMinutes(cfg.hydrationStart, 9 * 60 + 30);
        const endMin = parseHHMMToMinutes(cfg.hydrationEnd, 18 * 60 + 30);
        const inRange = startMin <= endMin ? (nowMin >= startMin && nowMin <= endMin) : (nowMin >= startMin || nowMin <= endMin);
        const intervalMs = Math.max(30, cfg.hydrationIntervalMinutes || 120) * 60_000;
        const lastHydroAt = Number(sentKeys['hydro:lastAt'] || 0);
        if (inRange && now - lastHydroAt >= intervalMs) {
          const slot = Math.floor(nowMin / Math.max(30, cfg.hydrationIntervalMinutes || 120));
          const key = `hydro:${dayTag}:${slot}`;
          if (!sentKeys[key]) {
            const res = await runHydrationScene(cfg, state, { force: false });
            if (res.triggered) dirty = true;
          }
        }
      }

      // 1. Check tracked reminders (chat / sms / manual / recurring)
      if (cfg.scheduleEnabled) {
        const reminders = await listReminders();
        let remindersDirty = false;
        for (const r of reminders) {
          if (r.status !== 'active') continue;
          const dueAt = Number(r.dueAt || 0);
          if (!dueAt || dueAt + 15 * 60_000 < now) continue;
          const leads = Array.from(new Set([...(Array.isArray(r.leadMinutes) ? r.leadMinutes : [1440, 60, 15]), 0]))
            .sort((a, b) => b - a);
          for (const lead of leads) {
            const triggerAt = dueAt - lead * 60_000;
            if (now < triggerAt || now > dueAt + 15 * 60_000) continue;
            const key = `rem:${r.id}:${lead}`;
            if (sentKeys[key]) continue;
            // Skip non-urgent advance nudges during quiet hours; they will fire after quiet hours end
            if (quiet && !r.urgent && r.category !== 'sleep' && lead >= 360) continue;
            // Skip stale far-ahead reminders if we already passed a much closer threshold
            if (lead >= 360 && dueAt - now < 120 * 60_000) {
              sentKeys[key] = now;
              dirty = true;
              continue;
            }

            const hhmm = formatShanghaiHHMM(dueAt);
            const dateLabel = formatShanghaiDate(dueAt) === todayStr
              ? `今天 ${hhmm}`
              : formatShanghaiDate(dueAt) === tomorrowStr
                ? `明天 ${hhmm}`
                : `${formatShanghaiMonthDay(dueAt)} ${hhmm}`;
            let title = `提醒：${r.title}`;
            let body = r.note ? `${dateLabel} · ${r.note}` : `${dateLabel}，记得留意一下～`;
            if (lead >= 1200) {
              title = `提前提个醒：${r.title}`;
              body = `${dateLabel} 要「${r.title}」啦${r.note ? `（${r.note}）` : ''}，提前心里有个数～`;
            } else if (lead >= 45 && lead <= 90) {
              title = `还有约 1 小时：${r.title}`;
              body = `${dateLabel} 开始${r.note ? `，${r.note}` : ''}，可以先准备一下。`;
            } else if (lead > 0 && lead <= 30) {
              title = `快到点了：${r.title}`;
              body = `大概还有 ${Math.max(1, Math.round((dueAt - now) / 60_000))} 分钟${r.note ? `，${r.note}` : ''}。`;
            } else if (lead === 0) {
              title = `到点啦：${r.title}`;
              body = r.note || `该处理「${r.title}」了～`;
            }

            const inboxId = `pro-rem-${r.id}-${lead}`.toLowerCase().replace(/[^a-z0-9-]/g, '-').slice(0, 48);
            await createInboxItem({
              id: inboxId,
              title,
              body,
              urgent: Boolean(r.urgent) || lead === 0,
              category: r.category || 'schedule',
              deepLinkUrl: r.deepLinkUrl,
              deepLinkLabel: r.deepLinkLabel,
            });
            sentKeys[key] = now;
            dirty = true;

            // Auto-advance recurring reminder once due-time alert has fired
            if (lead === 0 && r.repeat && r.repeat !== 'none') {
              r.dueAt = computeNextRepeatDueAt(dueAt, r.repeat, now);
              r.updatedAt = now;
              remindersDirty = true;
              for (const rk of Object.keys(sentKeys)) {
                if (rk.startsWith(`rem:${r.id}:`)) delete sentKeys[rk];
              }
            }
          }
        }
        if (remindersDirty) {
          await writeJsonAtomic(REMINDERS_PATH, { items: reminders });
          broadcastSse('reminders.changed', { at: now });
        }

        // 2. Check synced Android calendar events
        const cal = await readCalendarContext();
        for (const ev of cal.events) {
          const startMs = Number(ev.startMs || 0);
          if (!startMs || startMs < now - 5 * 60_000) continue;
          const diffMin = (startMs - now) / 60_000;
          const loc = ev.location ? `（${ev.location}）` : '';

          // Evening/morning heads-up for upcoming day events
          const evDate = formatShanghaiDate(startMs);
          const dayKey = `cal:${ev.id}:day`;
          if (!sentKeys[dayKey] && !quiet) {
            const isTomorrowEveningNudge = evDate === tomorrowStr && shanghaiHour >= 19 && shanghaiHour <= 21;
            const isTodayMorningNudge = evDate === todayStr && shanghaiHour >= 8 && shanghaiHour <= 9 && diffMin > 90;
            if (isTomorrowEveningNudge || isTodayMorningNudge) {
              const when = ev.allDay
                ? (isTomorrowEveningNudge ? '明天全天' : '今天全天')
                : `${isTomorrowEveningNudge ? '明天' : '今天'} ${formatShanghaiHHMM(startMs)}`;
              const inboxId = `pro-cd-${Math.abs(ev.id.split('').reduce((a, c) => ((a << 5) - a + c.charCodeAt(0)) | 0, 0))}`.slice(0, 44);
              await createInboxItem({
                id: inboxId,
                title: `${isTomorrowEveningNudge ? '明天' : '今天'}有安排：${ev.title}`,
                body: `${when}${loc}，提前跟你说一声，别忘啦～`,
                urgent: false,
                category: 'schedule',
              });
              sentKeys[dayKey] = now;
              dirty = true;
            }
          }

          // 15–45 minutes before start
          const soonKey = `cal:${ev.id}:soon`;
          if (!ev.allDay && !sentKeys[soonKey] && diffMin >= 1 && diffMin <= 40) {
            const mins = Math.max(1, Math.round(diffMin));
            const inboxId = `pro-cs-${Math.abs(ev.id.split('').reduce((a, c) => ((a << 5) - a + c.charCodeAt(0)) | 0, 0))}`.slice(0, 44);
            let body = `还有 ${mins} 分钟就要「${ev.title}」啦${loc}，提前准备一下～`;
            let deepLinkUrl;
            let deepLinkLabel;
            const evLoc = String(ev.location || '').trim();
            const isOnlineLoc = /线上|腾讯会议|飞书会议|zoom|teams|钉钉|语音|电话会议|https?:/i.test(evLoc);
            if (evLoc && !isOnlineLoc) {
              deepLinkUrl = `androidamap://poi?sourceApplication=CCA&keywords=${encodeURIComponent(evLoc)}`;
              deepLinkLabel = '高德查看地点';
              try {
                const amapCfg = await getAmapConfig();
                const savedLoc = await readJsonFile(LOCATION_CONTEXT_PATH, null);
                const freshLoc = savedLoc && Number(savedLoc.lat) && Number(savedLoc.lng)
                  && (Date.now() - Number(savedLoc.updatedAt || savedLoc.timestamp || 0) <= 6 * 3600_000);
                if (amapCfg.enabled && amapCfg.apiKey && freshLoc) {
                  const plan = await amapPlanRoute({
                    originCoords: { lat: Number(savedLoc.lat), lng: Number(savedLoc.lng), name: savedLoc.formattedAddress || '当前位置' },
                    destination: evLoc,
                    city: savedLoc.city || amapCfg.defaultCity,
                    modes: ['driving', 'transit'],
                    apiKey: amapCfg.apiKey,
                  });
                  if (plan.ok && Array.isArray(plan.routes) && plan.routes.length > 0) {
                    const etaParts = plan.routes
                      .filter((r) => r.durationSeconds)
                      .slice(0, 2)
                      .map((r) => `${r.mode === 'driving' ? '当前驾车' : '公共交通'}约 ${Math.max(1, Math.round(r.durationSeconds / 60))} 分钟`);
                    if (etaParts.length > 0) {
                      body = `还有 ${mins} 分钟开始${loc}，${etaParts.join(' / ')}，记得留意出发时间～`;
                    }
                    const primaryRoute = plan.routes[0];
                    if (primaryRoute?.deepLinkUrl) {
                      deepLinkUrl = primaryRoute.deepLinkUrl;
                      deepLinkLabel = '高德导航';
                    }
                  }
                }
              } catch {}
            }
            await createInboxItem({
              id: inboxId,
              title: `快开始了：${ev.title}`,
              body,
              urgent: mins <= 15,
              category: 'schedule',
              ...(deepLinkUrl ? { deepLinkUrl, deepLinkLabel } : {}),
            });
            sentKeys[soonKey] = now;
            dirty = true;
          }
        }
      }

      if (dirty) {
        await writeJsonAtomic(PROACTIVE_STATE_PATH, { sentKeys });
      }
    } catch (err) {
      console.error('[cca-hub] proactive watcher error:', err.message);
    }
  };

  setTimeout(tick, 15_000).unref();
  setInterval(tick, PROACTIVE_WATCH_INTERVAL_MS).unref();
}

export async function extractRemindersFromChat(userText, assistantText, nowIso, options = {}) {
  const skipReminders = Boolean(options?.skipReminders);
  const skipPlans = Boolean(options?.skipPlans);
  const skipPickups = Boolean(options?.skipPickups);
  if (skipReminders && skipPlans && skipPickups) {
    return { reminders: [], plans: [], shipments: [] };
  }

  const [allRem, allPlans, allShipments] = await Promise.all([
    listReminders(),
    listPlans().catch(() => []),
    listShipments().catch(() => []),
  ]);
  const activeRem = allRem.filter((r) => r.status === 'active').slice(0, 12);
  const activePlans = allPlans.filter((p) => p.status === 'active').slice(0, 12);
  const activeShipments = allShipments.filter((s) => s.status !== 'signed').slice(0, 12);

  const existingRemLines = activeRem.map((r) => `- ${r.title} (${new Date(r.dueAt).toISOString()})`).join('\n');
  const existingPlanLines = activePlans.map((p) => `- ${p.title}${p.timeframe ? ` [${p.timeframe}]` : ''}`).join('\n');
  const existingShipLines = activeShipments
    .map((s) => `- ${s.pickupCode ? `取件码 ${s.pickupCode}` : s.trackingNo} ${s.label || s.carrierName || ''}`.trim())
    .join('\n');

  const nowStr = nowIso || new Date().toISOString();
  const bjNow = new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Shanghai',
    dateStyle: 'full',
    timeStyle: 'short',
    hour12: false,
  }).format(new Date());

  const prompt = [
    '你是一个日程提醒、近期计划与快递取件提取器。请从下面对话中提取：',
    !skipReminders ? '1) items（日程提醒）：有明确未来时间/截止日/周期的提醒事项。' : '',
    !skipPlans ? '2) plans（近期计划）：用户表达的近期想做的事、阶段计划或明确要求加入「近期计划」的事项（无需精确时刻，可有 timeframe 如"本周"/"周末"/"月底"）。' : '',
    !skipPickups ? '3) pickups（快递/取件/取餐）：用户明确提供运单号、取件码、取餐码，或明确要求记录/添加一个快递包裹时提取。如果用户只是在询问/查询已有快递，绝不要输出到 pickups。' : '',
    `当前北京时间：${bjNow}（ISO: ${nowStr}）`,
    !skipReminders && existingRemLines ? `已登记的提醒（不要重复输出）：\n${existingRemLines}` : '',
    !skipPlans && existingPlanLines ? `已登记的近期计划（不要重复输出）：\n${existingPlanLines}` : '',
    !skipPickups && existingShipLines ? `已登记的在途/待取快递（不要重复输出）：\n${existingShipLines}` : '',
    '',
    `用户说：${String(userText || '').slice(0, 600)}`,
    `助手回复：${String(assistantText || '').slice(0, 600)}`,
    '',
    '只输出严格 JSON，不要包含任何解释或 markdown 代码块：',
    '{"items":[{"title":"简短标题","dueAtIso":"YYYY-MM-DDTHH:mm:00+08:00","leadMinutes":[1440,60,15],"note":"简短备注","urgent":false,"repeat":"none","category":"schedule"}],"plans":[{"title":"简短计划","timeframe":"本周","note":"可选备注","priority":"normal"}],"pickups":[{"kind":"parcel","trackingNo":"","pickupCode":"","carrierName":"","station":"","deadline":"","label":"","note":""}]}',
    '字段说明：repeat 可选 none|daily|weekdays|weekends|weekly|monthly；category 可选 schedule|weather|sleep|parcel|health|bill|travel|habit|other；priority 可选 normal|high；kind 可选 parcel|locker|food|shipment。',
    '规则：某类没有可提取内容时输出空数组 []；如果是泛泛闲聊或查询，全部输出空数组。',
  ].filter(Boolean).join('\n');

  const raw = await callOpenClaw(prompt, `cca-proactive-extract-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`, 60_000);
  const cleaned = String(raw || '').replace(/```json\s*/gi, '').replace(/```/g, '').trim();
  const start = cleaned.indexOf('{');
  const end = cleaned.lastIndexOf('}');
  if (start === -1 || end <= start) return { reminders: [], plans: [], shipments: [] };
  let parsed;
  try {
    parsed = JSON.parse(cleaned.slice(start, end + 1));
  } catch {
    return { reminders: [], plans: [], shipments: [] };
  }

  const now = Date.now();
  const added = [];
  if (!skipReminders) {
    const items = Array.isArray(parsed?.items) ? parsed.items : [];
    for (const it of items.slice(0, 4)) {
      let dueMs = parseDueAtMs(it?.dueAtIso || it?.dueAt);
      const repeat = REMINDER_REPEATS.has(String(it?.repeat || '').toLowerCase()) ? String(it.repeat).toLowerCase() : 'none';
      if (!it?.title || Number.isNaN(dueMs)) continue;
      if (repeat !== 'none' && dueMs <= now + 5 * 60_000) {
        dueMs = computeNextRepeatDueAt(dueMs, repeat, now);
      }
      if (dueMs <= now + 5 * 60_000) continue;
      try {
        const { item, created } = await upsertReminder({
          title: it.title,
          dueAt: dueMs,
          leadMinutes: it.leadMinutes,
          source: 'chat',
          category: it.category,
          repeat,
          note: it.note,
          urgent: Boolean(it.urgent),
        });
        if (created) added.push(item);
      } catch {}
    }
  }

  const addedPlans = [];
  if (!skipPlans) {
    const rawPlans = Array.isArray(parsed?.plans) ? parsed.plans : [];
    for (const p of rawPlans.slice(0, 4)) {
      const title = String(p?.title || '').trim();
      if (!title) continue;
      try {
        const { item, created } = await upsertPlan({
          title,
          timeframe: p?.timeframe,
          note: p?.note,
          priority: p?.priority === 'high' ? 'high' : 'normal',
          source: 'chat',
        });
        if (created) addedPlans.push(item);
      } catch {}
    }
  }

  const addedShipments = [];
  if (!skipPickups) {
    const rawPickups = Array.isArray(parsed?.pickups) ? parsed.pickups : [];
    for (const pk of rawPickups.slice(0, 4)) {
      const hasAny = Boolean(
        String(pk?.trackingNo || '').trim() ||
        String(pk?.pickupCode || '').trim() ||
        String(pk?.label || '').trim()
      );
      if (!hasAny) continue;
      try {
        const { item, created } = await upsertShipment({
          kind: pk?.kind,
          trackingNo: pk?.trackingNo,
          pickupCode: pk?.pickupCode,
          carrierName: pk?.carrierName,
          station: pk?.station,
          deadline: pk?.deadline,
          label: pk?.label,
          note: pk?.note,
          source: 'chat',
        });
        if (created) addedShipments.push(item);
      } catch {}
    }
  }

  return { reminders: added, plans: addedPlans, shipments: addedShipments };
}

const bgQueue = [];
let bgRunning = false;

export function enqueueBackgroundEvent(item) {
  if (isWeChatOrNoLlmEvent(item?.entry ?? item)) {
    return false;
  }
  if (bgQueue.length >= 15) {
    const label = item?.entry?.id || item?.record?.topic || item?.id || item?.title || 'unknown';
    console.warn('[cca-hub] background queue full (15), dropping event:', label);
    return false;
  }
  const job = item && (item.kind === 'phone' || item.kind === 'ecosystem')
    ? item
    : {
        kind: 'phone',
        entry: item,
        topics: classifyPhoneEventTopics(item),
        fastHandled: false,
      };
  bgQueue.push(job);
  drainBackgroundQueue();
  return true;
}

function formatPluginLineForPrompt(p) {
  const subs = Array.isArray(p.subscriptions) && p.subscriptions.length > 0
    ? p.subscriptions.join(', ')
    : '无';
  const schema = p.dataSchema ? `\n  dataSchema: ${p.dataSchema}` : '';
  return `- ${p.id}（${p.name}）：${p.description || '无描述'}\n  订阅: [${subs}]\n  数据文件: ~/.openclaw/workspace/cca/plugin-data/${p.id}.json${schema}`;
}

async function drainBackgroundQueue() {
  if (bgRunning) return;
  bgRunning = true;
  while (bgQueue.length > 0) {
    const job = bgQueue.shift();
    try {
      const { plugins } = await listPlugins().catch(() => ({ plugins: [] }));
      let prompt = '';
      if (job.kind === 'ecosystem') {
        const rec = job.record || {};
        const ecoTopics = [String(rec.topic || '').toLowerCase(), `ecosystem:${String(rec.topic || '').toLowerCase()}`].filter(Boolean);
        const matched = matchPluginSubscriptions(plugins, ecoTopics).filter((p) => p.id !== rec.sourcePluginId);
        const otherPlugins = plugins.filter((p) => !matched.some((m) => m.id === p.id) && p.id !== rec.sourcePluginId);
        prompt = [
          '收到一条 CCA 生态跨插件事件：',
          '```json',
          JSON.stringify(rec, null, 2),
          '```',
          matched.length > 0
            ? `【已订阅此事件的插件（请逐一按 dataSchema 联动更新）】\n${matched.map(formatPluginLineForPrompt).join('\n')}`
            : '【当前无插件显式订阅该主题，可参考其他活跃插件决定是否联动】',
          otherPlugins.length > 0
            ? `【生态中其他插件】\n${otherPlugins.slice(0, 12).map((p) => `- ${p.id}（${p.name}）：${p.description || ''}`).join('\n')}`
            : '',
          '',
          '执行规则（纯工作区文件工具，禁止 shell / curl）：',
          '1. 对需要接收该事件的插件，先 read 其 `~/.openclaw/workspace/cca/plugin-data/<id>.json`（不存在则初始化为 `{"data":{},"updatedAt":0}`），按 `dataSchema` 写入/追加记录并按 id 去重，更新 `updatedAt` 为当前毫秒时间戳；写回后手机端会通过 SSE 实时刷新。',
          '2. 若事件包含未来时间/截止日，直接编辑 `~/.openclaw/workspace/cca/reminders.json` 追加提醒。',
          '3. 若无需任何操作，直接回复 SKIP。',
        ].filter(Boolean).join('\n');
      } else {
        const entry = job.entry || {};
        const topics = Array.isArray(job.topics) && job.topics.length > 0
          ? job.topics
          : classifyPhoneEventTopics(entry);
        const matched = matchPluginSubscriptions(plugins, topics);
        const otherPlugins = plugins.filter((p) => !matched.some((m) => m.id === p.id));
        prompt = [
          `收到一条新的手机事件（topics: ${topics.join(', ')}，快捷通知已处理=${job.fastHandled ? '是' : '否'}）：`,
          '```json',
          JSON.stringify(entry, null, 2),
          '```',
          matched.length > 0
            ? `【订阅了本次事件的插件（务必逐一检查并按 dataSchema 写入结构化记录）】\n${matched.map(formatPluginLineForPrompt).join('\n')}`
            : '【当前没有插件显式订阅本次事件】',
          otherPlugins.length > 0
            ? `【生态中其他活跃插件（按需跨插件联动）】\n${otherPlugins.slice(0, 12).map((p) => `- ${p.id}（${p.name}）：${p.description || ''}`).join('\n')}`
            : '',
          '',
          '请按 cca-companion 技能温柔、克制地处理（纯工作区文件工具，禁止 shell / curl）：',
          '1. 对每个订阅了本次事件的插件，read `~/.openclaw/workspace/cca/plugin-data/<id>.json`（不存在则按 `{"data":{},"updatedAt":0}` 创建），严格按其 `dataSchema` 生成/追加结构化卡片或记录（按事件 id 去重，并更新 `updatedAt` 为当前毫秒时间戳）后写回；手机端会通过实时通道秒级刷新。',
          '2. 如果里面包含未来的截止时间、还款日、行程或约定，直接编辑 `~/.openclaw/workspace/cca/reminders.json`（格式 `{"items":[...]}`）登记下来，方便临近时再提醒。',
          job.fastHandled
            ? '3. 快捷通知已处理过这条事件，无需再重复往 inbox/ 写取件通知。'
            : '3. 如果值得关心（取件码、账单还款、消费异常、航班列车、预约、面试、重要日程），往 `~/.openclaw/workspace/cca/inbox/` 写一个温暖自然的 JSON 推送（1~2 句，不露任何技术词）。',
          '4. 如果是广告、普通闲聊、验证码或无需记录的通知且无订阅插件需要写入，直接回复 SKIP。',
        ].filter(Boolean).join('\n');
      }
      const reply = await callOpenClaw(prompt, `cca-background-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`, 300_000);
      console.log(`[cca-hub] bg event processed (${job.kind}): ${reply.replace(/\s+/g, ' ').slice(0, 240)}`);
    } catch (err) {
      console.error('[cca-hub] bg event error:', err.message);
    }
  }
  bgRunning = false;
}
