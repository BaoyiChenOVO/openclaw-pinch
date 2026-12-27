
import fs from 'node:fs/promises';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { MAX_BODY_BYTES, OPENCLAW_CONFIG, TRASH_DIR } from './config.mjs';

export const execFileAsync = promisify(execFile);

let cachedToken = '';
let cachedTokenMtime = 0;

export async function getAuthToken() {
  try {
    const stat = await fs.stat(OPENCLAW_CONFIG);
    if (cachedToken && stat.mtimeMs === cachedTokenMtime) {
      return cachedToken;
    }
    const raw = await fs.readFile(OPENCLAW_CONFIG, 'utf8');
    const cfg = JSON.parse(raw);
    const token = String(cfg?.gateway?.auth?.token || '').trim();
    cachedToken = token;
    cachedTokenMtime = stat.mtimeMs;
    return token;
  } catch (err) {
    console.error('[cca-hub] failed to read openclaw token:', err.message);
    return cachedToken;
  }
}

export function safeResolve(base, ...parts) {
  const resolvedBase = path.resolve(base);
  const resolved = path.resolve(resolvedBase, ...parts);
  if (resolved !== resolvedBase && !resolved.startsWith(resolvedBase + path.sep)) {
    throw Object.assign(new Error('path escapes root'), { status: 400 });
  }
  return resolved;
}

export function setCors(req, res) {
  const origin = req.headers.origin;
  if (origin) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
  } else {
    res.setHeader('Access-Control-Allow-Origin', '*');
  }
  res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type, x-openclaw-model');
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PUT,DELETE,OPTIONS');
}

export function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Content-Length', Buffer.byteLength(body));
  res.end(body);
}

export async function readJsonBody(req, maxBytes = MAX_BODY_BYTES) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > maxBytes) {
      throw Object.assign(new Error('request body too large'), { status: 413 });
    }
    chunks.push(chunk);
  }
  const text = Buffer.concat(chunks).toString('utf8').trim();
  if (!text) return {};
  try {
    return JSON.parse(text);
  } catch {
    throw Object.assign(new Error('invalid JSON body'), { status: 400 });
  }
}

export function formatFriendlyToolLabel(name) {
  const raw = String(name || '').toLowerCase();
  if (!raw) return '处理工具';
  if (/amap_car|taxi|ride|didi|driver/.test(raw)) return '查询打车服务';
  if (/luckin|lkcoffee|coffee/.test(raw)) return '查询瑞幸咖啡';
  if (/mcd|mcdonald|coupon|nutrition/.test(raw)) return '查询麦当劳服务';
  if (/12306|train|station|ticket/.test(raw)) return '查询 12306 列车';
  if (/variflight|flight|airport|aviation/.test(raw)) return '查询飞常准航班';
  if (/fliggy|flyai|hotel/.test(raw)) return '查询飞猪机酒';
  if (/kuaidi|express|logistics/.test(raw)) return '查询快递物流';
  if (/browser|web_fetch|fetch|playwright|cdp/.test(raw)) return '浏览网页';
  if (/web_search|search/.test(raw)) return '搜索信息';
  if (/read|memory_search|memory_get/.test(raw)) return '查阅资料';
  if (/write|edit|apply_patch|patch/.test(raw)) return '整理内容';
  if (/exec|bash|shell|terminal/.test(raw)) return '执行处理';
  if (/session|subagent/.test(raw)) return '协同处理';
  return '处理工具';
}

export async function readJsonFile(filePath, fallback) {
  try {
    return JSON.parse(await fs.readFile(filePath, 'utf8'));
  } catch {
    return fallback;
  }
}

export async function writeJsonAtomic(filePath, data) {
  const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  await fs.writeFile(tmp, JSON.stringify(data, null, 2) + '\n', 'utf8');
  await fs.rename(tmp, filePath);
}

export function getShanghaiParts(ts = Date.now()) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(new Date(ts));
  const get = (t) => Number(parts.find((p) => p.type === t)?.value || 0);
  const hour = get('hour') % 24;
  return {
    year: get('year'),
    month: get('month'),
    day: get('day'),
    hour,
    minute: get('minute'),
    minutesOfDay: hour * 60 + get('minute'),
  };
}

export function makeShanghaiTs(year, month, day, hour, minute) {
  const pad = (n) => String(n).padStart(2, '0');
  return Date.parse(`${year}-${pad(month)}-${pad(day)}T${pad(hour)}:${pad(minute)}:00+08:00`);
}

export function getShanghaiWeekday(year, month, day) {
  const pad = (n) => String(n).padStart(2, '0');
  return new Date(`${year}-${pad(month)}-${pad(day)}T12:00:00+08:00`).getUTCDay();
}


export function formatShanghaiHHMM(ts) {
  return new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Shanghai',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(new Date(ts));
}

export function formatShanghaiDate(ts) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date(ts));
}

export function formatShanghaiMonthDay(ts) {
  return new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Shanghai',
    month: 'numeric',
    day: 'numeric',
  }).format(new Date(ts));
}

export function parseHHMMToMinutes(hhmm, fallback = 0) {
  const s = String(hhmm || '').trim();
  const m = s.match(/^([01]\d|2[0-3]):([0-5]\d)$/);
  if (!m) return fallback;
  return Number(m[1]) * 60 + Number(m[2]);
}


export function getShanghaiClock() {
  const now = new Date();
  const dateFmt = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' });
  const timeFmt = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Shanghai', hour: '2-digit', minute: '2-digit', hour12: false });
  return { date: dateFmt.format(now), time: timeFmt.format(now) };
}


export function withTimeout(promise, ms, fallback = null) {
  return Promise.race([
    promise.catch(() => fallback),
    new Promise((resolve) => setTimeout(() => resolve(fallback), ms).unref()),
  ]);
}


export async function moveToTrash(srcDir, id) {
  const dest = safeResolve(TRASH_DIR, `${id}-${Date.now()}`);
  await fs.rename(srcDir, dest);
}
