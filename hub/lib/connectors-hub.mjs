
import {
  FEEDS_DIGEST_PATH,
  LOCATION_CONTEXT_PATH,
  SHIPMENTS_PATH,
} from './config.mjs';
import { getConnectorById, getConnectors, sanitizeConnectorConfig } from './connectors-store.mjs';
import { createInboxItem } from './inbox.mjs';
import { curlFetchOnce, fetchUrlSmart } from './link-reader.mjs';
import { broadcastSse } from './sse.mjs';
import { readJsonFile, withTimeout, writeJsonAtomic } from './utils.mjs';
import { queryQWeather } from '../connectors/qweather.mjs';
import { getFeishuSummary } from '../connectors/feishu.mjs';
import { inferCarrier, queryKuaidi100 } from '../connectors/express.mjs';
import { fetchGitHubDigest, fetchRssDigest, fetchSteamDigest } from '../connectors/feeds.mjs';

export { getConnectorById, getConnectors, sanitizeConnectorConfig };

export async function listShipments() {
  const saved = await readJsonFile(SHIPMENTS_PATH, { items: [] });
  return Array.isArray(saved?.items) ? saved.items : [];
}

export async function saveShipments(items) {
  const trimmed = (Array.isArray(items) ? items : []).slice(0, 60);
  await writeJsonAtomic(SHIPMENTS_PATH, { items: trimmed, updatedAt: Date.now() });
  broadcastSse('shipments.changed', { count: trimmed.length, at: Date.now() });
  return trimmed;
}

export async function upsertShipment(input) {
  const rawTracking = String(input?.trackingNo || '').trim().toUpperCase().slice(0, 32);
  const rawCode = String(input?.pickupCode || '').trim().toUpperCase().slice(0, 32);
  const rawLabel = input?.label !== undefined ? String(input.label).trim().slice(0, 60) : '';
  const rawCarrier = String(input?.carrierName || '').trim().slice(0, 40);
  const rawNote = input?.note !== undefined ? String(input.note || '').trim().slice(0, 200) : '';
  const rawLatestTrace = input?.latestTrace !== undefined ? String(input.latestTrace).slice(0, 200) : '';
  const now = Date.now();

  let trackingNo = rawTracking;
  if (!trackingNo) {
    if (rawCode) {
      trackingNo = `PICKUP-${rawCode}`;
    } else if (rawLabel || rawCarrier || rawNote) {
      trackingNo = `MANUAL-${now}-${Math.random().toString(36).slice(2, 6).toUpperCase()}`;
    } else {
      throw Object.assign(new Error('trackingNo or pickupCode or label required'), { status: 400 });
    }
  }

  const validKinds = new Set(['parcel', 'locker', 'food', 'shipment']);
  const inputKind = validKinds.has(String(input?.kind || '')) ? String(input.kind) : '';
  const kind = inputKind || (rawCode ? 'parcel' : 'shipment');

  const items = await listShipments();
  const inferred = inferCarrier(rawCarrier, trackingNo);
  let idx = items.findIndex((it) => it.trackingNo === trackingNo);
  if (idx === -1 && rawCode && !rawTracking) {
    idx = items.findIndex((it) => String(it.pickupCode || '').trim().toUpperCase() === rawCode);
  }
  const prev = idx >= 0 ? items[idx] : null;
  const isFreshReadd = Boolean(
    prev &&
    prev.status === 'signed' &&
    (input?.status || input?.source === 'chat' || input?.source === 'manual')
  );

  const defaultStatus = rawCode ? 'arrived' : (trackingNo.startsWith('MANUAL-') ? 'in_transit' : 'shipped');
  const defaultStatusLabel = rawCode
    ? (kind === 'food' ? '待取餐' : '待取件')
    : (trackingNo.startsWith('MANUAL-') ? '待收货' : '运输中');

  const status = input?.status || (prev && prev.status !== 'signed' ? prev.status : defaultStatus);
  const statusLabel = input?.statusLabel || (prev && prev.status !== 'signed' ? prev.statusLabel : defaultStatusLabel);

  const record = {
    id: prev?.id || `shp-${now}-${Math.random().toString(36).slice(2, 6)}`,
    trackingNo,
    carrierCode: input?.carrierCode || prev?.carrierCode || inferred.code,
    carrierName: rawCarrier || prev?.carrierName || inferred.name,
    kind: inputKind || prev?.kind || kind,
    label: input?.label !== undefined ? rawLabel : (prev?.label || ''),
    status,
    statusLabel,
    latestTrace: input?.latestTrace !== undefined ? rawLatestTrace : (rawNote || prev?.latestTrace || ''),
    latestTime: input?.latestTime || prev?.latestTime || '',
    pickupCode: rawCode || prev?.pickupCode || '',
    station: input?.station !== undefined ? String(input.station || '').trim().slice(0, 80) : (prev?.station || ''),
    deadline: input?.deadline !== undefined ? String(input.deadline || '').slice(0, 40) : (prev?.deadline || ''),
    smsEventId: input?.smsEventId || prev?.smsEventId || '',
    traces: Array.isArray(input?.traces) ? input.traces.slice(0, 6) : (prev?.traces || []),
    source: input?.source || prev?.source || 'manual',
    createdAt: isFreshReadd ? now : (prev?.createdAt || now),
    updatedAt: now,
  };
  if (idx >= 0) items[idx] = record;
  else items.unshift(record);
  await saveShipments(items);
  return { item: record, created: !prev };
}

export async function deleteShipment(trackingOrId) {
  const key = String(trackingOrId || '').trim();
  const items = await listShipments();
  const next = items.filter((it) => it.id !== key && it.trackingNo !== key);
  await saveShipments(next);
  return next;
}

export async function refreshAllShipments({ notify = true } = {}) {
  const conn = await getConnectorById('express-track');
  const key = String(conn?.config?.key || '').trim();
  const customer = String(conn?.config?.customer || '').trim();
  const phone = String(conn?.config?.phoneTail || '').trim();
  const items = await listShipments();
  if (!conn || conn.access === 'off' || !key || !customer) {
    return { ok: false, configured: false, items, updated: 0 };
  }

  let updated = 0;
  for (const shp of items) {
    if (shp.status === 'signed' || shp.trackingNo.startsWith('PICKUP-') || shp.trackingNo.startsWith('MANUAL-')) continue;
    try {
      const res = await queryKuaidi100({
        key,
        customer,
        trackingNo: shp.trackingNo,
        carrier: shp.carrierCode,
        phone,
      });
      if (!res.ok) continue;
      const prevStatus = shp.status;
      shp.status = res.status;
      shp.statusLabel = res.statusLabel;
      shp.latestTrace = res.latestTrace;
      shp.latestTime = res.latestTime;
      shp.traces = res.traces;
      shp.updatedAt = Date.now();
      updated++;

      if (notify && prevStatus !== res.status) {
        if (res.status === 'out_for_delivery') {
          await createInboxItem({
            id: `exp-od-${shp.trackingNo.slice(-8)}`,
            title: `快递派送中：${shp.label || shp.carrierName}`,
            body: res.latestTrace || `单号 ${shp.trackingNo} 正在派送中，留意电话～`,
            urgent: false,
            deepLinkUrl: 'cainiao://',
            deepLinkLabel: '打开菜鸟',
          });
        } else if (res.status === 'arrived') {
          await createInboxItem({
            id: `exp-ar-${shp.trackingNo.slice(-8)}`,
            title: `快递已到驿站：${shp.label || shp.carrierName}`,
            body: res.latestTrace || `单号 ${shp.trackingNo} 已到驿站，记得去取～`,
            urgent: false,
            deepLinkUrl: 'cainiao://',
            deepLinkLabel: '打开菜鸟',
          });
        }
      }
    } catch {}
  }
  await saveShipments(items);
  return { ok: true, configured: true, items, updated };
}

export function startExpressWatcher() {
  setInterval(() => {
    refreshAllShipments({ notify: true }).catch(() => {});
  }, 30 * 60_000).unref();
}

export async function fetchConnectorSections(kinds = ['qweather', 'feishu', 'express', 'github', 'rss', 'steam'], { location = null } = {}) {
  const connectors = await getConnectors();
  const byId = new Map(connectors.map((c) => [c.id, c]));
  const savedLoc = location || (await readJsonFile(LOCATION_CONTEXT_PATH, null));
  const locObj = savedLoc && Number.isFinite(Number(savedLoc.lat)) && Number.isFinite(Number(savedLoc.lng))
    ? { lat: Number(savedLoc.lat), lng: Number(savedLoc.lng) }
    : null;

  const jobs = [];

  if (kinds.includes('qweather')) {
    const c = byId.get('qweather');
    if (c && c.access !== 'off' && c.config?.apiKey) {
      jobs.push(withTimeout((async () => {
        const res = await queryQWeather({
          apiKey: c.config.apiKey,
          apiHost: c.config.apiHost,
          city: c.config.defaultCity || savedLoc?.city || '',
          location: locObj,
          curlFetchOnce,
        });
        return res.ok ? { id: 'qweather', title: '和风天气', text: res.summaryText } : null;
      })(), 6500));
    }
  }

  if (kinds.includes('feishu')) {
    const c = byId.get('feishu');
    if (c && c.access !== 'off' && c.config?.appId && c.config?.appSecret) {
      jobs.push(withTimeout((async () => {
        const res = await getFeishuSummary({
          appId: c.config.appId,
          appSecret: c.config.appSecret,
          calendarId: c.config.calendarId || 'primary',
          curlFetchOnce,
        });
        return res.ok && (res.events.length || res.tasks.length)
          ? { id: 'feishu', title: '飞书日程与任务', text: res.summaryText }
          : null;
      })(), 6500));
    }
  }

  if (kinds.includes('express')) {
    jobs.push(withTimeout((async () => {
      const items = await listShipments();
      const active = items.filter((s) => s.status !== 'signed').slice(0, 8);
      if (active.length === 0) return null;
      const lines = active.map((s) =>
        `- [${s.statusLabel}] ${s.label || s.carrierName}${s.pickupCode ? ` 取件码 ${s.pickupCode}` : ''} ${s.trackingNo.startsWith('PICKUP-') ? '' : `(${s.trackingNo})`} ${s.latestTrace ? s.latestTrace.slice(0, 60) : ''}`.trim()
      );
      return { id: 'express', title: '在途与待取快递', text: lines.join('\n') };
    })(), 4000));
  }

  if (kinds.includes('github')) {
    const c = byId.get('github');
    if (c && c.access !== 'off' && (c.config?.token || c.config?.repos)) {
      jobs.push(withTimeout((async () => {
        const res = await fetchGitHubDigest({
          token: c.config.token,
          repos: c.config.repos,
          fetchUrlSmart,
        });
        return res.ok && (res.failedRuns.length || res.openPrs.length || res.notifications.length)
          ? { id: 'github', title: 'GitHub 动态', text: res.summaryText }
          : null;
      })(), 7000));
    }
  }

  if (kinds.includes('rss')) {
    const c = byId.get('rss');
    if (c && c.access !== 'off' && c.config?.urls) {
      jobs.push(withTimeout((async () => {
        const res = await fetchRssDigest({
          urls: c.config.urls,
          maxPerFeed: Number(c.config.maxPerFeed) || 3,
          fetchUrlSmart,
        });
        return res.ok && res.items.length > 0
          ? { id: 'rss', title: 'RSS / RSSHub 更新', text: res.summaryText }
          : null;
      })(), 7500));
    }
  }

  if (kinds.includes('steam')) {
    const c = byId.get('steam');
    if (c && c.access !== 'off' && (c.config?.watchAppIds || c.config?.steamId)) {
      jobs.push(withTimeout((async () => {
        const res = await fetchSteamDigest({
          apiKey: c.config.apiKey,
          steamId: c.config.steamId,
          watchAppIds: c.config.watchAppIds,
          fetchUrlSmart,
        });
        return res.ok ? { id: 'steam', title: 'Steam 游戏动态', text: res.summaryText } : null;
      })(), 7500));
    }
  }

  const results = (await Promise.all(jobs)).filter(Boolean);
  return results;
}

export async function collectConnectorBriefingDigests() {
  const sections = await fetchConnectorSections(['qweather', 'feishu', 'express', 'github', 'rss', 'steam']);
  await writeJsonAtomic(FEEDS_DIGEST_PATH, {
    sections,
    updatedAt: Date.now(),
  }).catch(() => {});
  return sections;
}
