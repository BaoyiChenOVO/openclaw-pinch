
import fs from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import path from 'node:path';
import {
  APPROVALS_DIR,
  BRIEFING_CONFIG_PATH,
  BRIEFING_LATEST_PATH,
  CDP_URL,
  CONNECTORS_PATH,
  HOST,
  ID_RE,
  INBOX_DIR,
  INBOX_DONE_DIR,
  LOCATION_CONTEXT_PATH,
  MAX_HTML_BYTES,
  MAX_MEMORY_BYTES,
  MAX_PLUGIN_DATA_BYTES,
  MAX_UPLOAD_BODY_BYTES,
  MEMORY_FILES,
  OPENCLAW_URL,
  PLUGINS_DIR,
  PLUGIN_DATA_DIR,
  PORT,
  PROACTIVE_STATE_PATH,
  REMINDERS_PATH,
  TASKS_DIR,
  UPLOADS_DIR,
  WORKSPACE_ROOT,
} from '../lib/config.mjs';
import {
  getAuthToken,
  moveToTrash,
  readJsonBody,
  readJsonFile,
  safeResolve,
  sendJson,
  setCors,
  writeJsonAtomic,
  formatFriendlyToolLabel,
} from '../lib/utils.mjs';
import { broadcastSse, sseClients } from '../lib/sse.mjs';
import { computeApkDownloadKey, getLatestAppInfo, isValidDownloadKey, serveApkFile } from '../lib/apk.mjs';
import { UPLOAD_ID_RE, saveUploadFile } from '../lib/uploads.mjs';
import {
  MODEL_REF_RE,
  ensureOpenClawWs,
  pruneRecentRunEvents,
  readConfiguredModels,
  runOpenClawCli,
  subscribeRunEvents,
} from '../lib/openclaw.mjs';
import {
  ECO_TOPIC_RE,
  appendEcosystemEvent,
  listPlugins,
  matchPluginSubscriptions,
  readPluginDir,
  validateManifest,
} from '../lib/plugins.mjs';
import {
  OTP_RE,
  appendPhoneEvent,
  appendPhoneEventsBatch,
  classifyPhoneEventTopics,
  createInboxItem,
  isWeChatOrNoLlmEvent,
  listInbox,
  readRecentEvents,
} from '../lib/inbox.mjs';
import {
  analyzePhoneEventFast,
  clearReminderSentKeys,
  computeNextRepeatDueAt,
  enqueueBackgroundEvent,
  extractRemindersFromChat,
  getProactiveConfig,
  getWeatherStatus,
  listReminders,
  markPickupCollected,
  readCalendarContext,
  runBedtimeScene,
  runHydrationScene,
  runMorningWeatherScene,
  runParcelFollowupScene,
  runRainAlertScene,
  saveCalendarContext,
  saveProactiveConfig,
  upsertReminder,
} from '../lib/proactive.mjs';
import { deletePlan, listPlans, togglePlanStatus, upsertPlan } from '../lib/plans.mjs';
import { getTask, listTasks, runTaskAsync, saveTask } from '../lib/tasks.mjs';
import {
  buildClickProbeExpression,
  buildDomClickExpression,
  buildDomInsertTextFallbackExpression,
  buildDomKeyFallbackExpression,
  buildDomScrollFallbackExpression,
  buildKeyCommands,
  buildKeyProbeExpression,
  buildWheelProbeExpression,
  ensureVmBrowserRunning,
  getLastPreferredVmTabId,
  getVmStatus,
  muteCdpTab,
  openVmUrlFast,
  resolveVmTarget,
  runCdpCommands,
  sendCdpCommand,
  setLastPreferredVmTabId,
  stopVmBrowser,
  touchVmActivity,
} from '../lib/vm.mjs';
import {
  approvalWaiters,
  getBriefingConfig,
  isBriefingRunning,
  listApprovals,
  readMemoryFiles,
  runBriefing,
} from '../lib/sentinel.mjs';
import {
  deleteShipment,
  fetchConnectorSections,
  getConnectorById,
  getConnectors,
  listShipments,
  refreshAllShipments,
  sanitizeConnectorConfig,
  upsertShipment,
} from '../lib/connectors-hub.mjs';
import {
  amapAutoResolve,
  amapGet,
  amapPlanRoute,
  amapRegeo,
  amapSearchPoi,
  amapWeather,
  getAmapConfig,
  normalizeIncomingLocation,
  saveLocationContext,
  translateAmapError,
} from '../connectors/amap.mjs';
import { testQWeather, queryQWeather } from '../connectors/qweather.mjs';
import { testFeishu, getFeishuSummary, sendFeishuWebhook } from '../connectors/feishu.mjs';
import { queryKuaidi100, testExpress } from '../connectors/express.mjs';
import { fetchGitHubDigest, fetchRssDigest, fetchSteamDigest, testGitHub, testRss, testSteam } from '../connectors/feeds.mjs';
import { curlFetchOnce, fetchUrlSmart, resolveSingleLink } from '../lib/link-reader.mjs';
import {
  buildManagedMcpServers,
  syncMcpServersToOpenClaw,
  testMcpConnector,
} from '../lib/mcp-sync.mjs';
import {
  decideNextPhoneStep,
  listPhoneAgentSessions,
  recordPhoneAgentEvent,
} from '../lib/phone-agent.mjs';

export async function handleRequest(req, res) {
  setCors(req, res);

  if (req.method === 'OPTIONS') {
    res.statusCode = 204;
    res.end();
    return;
  }

  let url;
  try {
    url = new URL(req.url || '/', `http://${HOST}:${PORT}`);
  } catch {
    sendJson(res, 400, { error: 'invalid url' });
    return;
  }

  const token = await getAuthToken();

  // Scoped HMAC-keyed direct browser APK download (bypasses old app FileProvider URI cache)
  if ((req.method === 'GET' || req.method === 'HEAD') && (url.pathname === '/dl' || /^\/dl\/[A-Za-z0-9._-]+\.apk$/.test(url.pathname))) {
    const expectedKey = token ? computeApkDownloadKey(token) : '';
    const providedKey = String(url.searchParams.get('k') || '');
    if (!token || !isValidDownloadKey(providedKey, expectedKey)) {
      sendJson(res, 401, { error: 'unauthorized' });
      return;
    }
    await serveApkFile(req, res, 'browser');
    return;
  }

  const authHeader = String(req.headers.authorization || '');
  const match = authHeader.match(/^Bearer\s+(.+)$/i);
  const allowQueryToken = url.pathname === '/api/stream' || url.pathname.startsWith('/api/uploads/');
  const queryToken = allowQueryToken ? String(url.searchParams.get('token') || '').trim() : '';
  const providedToken = match ? match[1].trim() : queryToken;
  if (!token || !providedToken || providedToken !== token) {
    sendJson(res, 401, { error: 'unauthorized' });
    return;
  }

  const pathname = url.pathname;

  try {
    // SSE Real-time Event Stream
    if (req.method === 'GET' && pathname === '/api/stream') {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no',
      });
      res.write(`event: ready\ndata: ${JSON.stringify({ ok: true, ts: Date.now() })}\n\n`);
      sseClients.add(res);
      const pingTimer = setInterval(() => {
        if (res.destroyed || res.writableEnded) {
          clearInterval(pingTimer);
          sseClients.delete(res);
          return;
        }
        try {
          res.write(': ping\n\n');
        } catch {
          clearInterval(pingTimer);
          sseClients.delete(res);
        }
      }, 25_000);
      if (typeof pingTimer.unref === 'function') pingTimer.unref();
      req.on('close', () => {
        clearInterval(pingTimer);
        sseClients.delete(res);
      });
      return;
    }

    // Ecosystem Registry & Cross-plugin Event Bus
    if (req.method === 'GET' && pathname === '/api/ecosystem') {
      const [{ plugins }, reminders, tasks] = await Promise.all([
        listPlugins(),
        listReminders(),
        listTasks(),
      ]);
      sendJson(res, 200, {
        plugins: plugins.map((p) => ({
          id: p.id,
          name: p.name,
          description: p.description,
          version: p.version,
          placement: p.placement,
          ...(p.icon ? { icon: p.icon } : {}),
          permissions: p.permissions,
          subscriptions: p.subscriptions || [],
          capabilities: p.capabilities || [],
          ...(p.dataSchema ? { dataSchema: p.dataSchema } : {}),
          dataPath: `~/.openclaw/workspace/cca/plugin-data/${p.id}.json`,
          updatedAt: p.updatedAt,
        })),
        activeRemindersCount: reminders.filter((r) => r.status === 'active').length,
        runningTasksCount: tasks.filter((t) => t.status === 'running' || t.status === 'waiting_approval').length,
        updatedAt: Date.now(),
      });
      return;
    }

    if (req.method === 'POST' && pathname === '/api/ecosystem/events') {
      const body = await readJsonBody(req);
      const topic = String(body.topic || '').trim().toLowerCase();
      if (!ECO_TOPIC_RE.test(topic)) {
        sendJson(res, 400, { error: 'invalid ecosystem topic' });
        return;
      }
      const sourcePluginId = typeof body.sourcePluginId === 'string' && ID_RE.test(body.sourcePluginId.trim())
        ? body.sourcePluginId.trim()
        : undefined;
      const record = {
        id: `eco-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        topic,
        ...(sourcePluginId ? { sourcePluginId } : {}),
        payload: body.payload !== undefined ? body.payload : {},
        at: Date.now(),
      };
      await appendEcosystemEvent(record);
      broadcastSse('ecosystem.event', record);
      let queued = false;
      if (body.notifyAssistant === true) {
        queued = enqueueBackgroundEvent({ kind: 'ecosystem', record });
      }
      sendJson(res, 200, { ok: true, event: record, queued });
      return;
    }

    // App Self-Update (serve local APK over Tailscale)
    if (req.method === 'GET' && pathname === '/api/app/latest') {
      sendJson(res, 200, await getLatestAppInfo());
      return;
    }

    if ((req.method === 'GET' || req.method === 'HEAD') && pathname === '/api/app/apk') {
      await serveApkFile(req, res, 'api');
      return;
    }

    // Health
    if (req.method === 'GET' && pathname === '/api/health') {
      const [{ plugins }, inbox, tasks, approvals, vm] = await Promise.all([
        listPlugins(),
        listInbox(),
        listTasks(),
        listApprovals(),
        getVmStatus(),
      ]);
      sendJson(res, 200, {
        ok: true,
        version: '2.0.0',
        pluginCount: plugins.length,
        pendingInbox: inbox.length,
        runningTasks: tasks.filter((t) => t.status === 'running' || t.status === 'waiting_approval').length,
        pendingApprovals: approvals.pending.length,
        vmRunning: vm.running,
      });
      return;
    }

    // Plugins
    if (req.method === 'GET' && pathname === '/api/plugins') {
      sendJson(res, 200, await listPlugins());
      return;
    }

    if (req.method === 'POST' && pathname === '/api/plugins') {
      const body = await readJsonBody(req);
      const manifest = validateManifest(body.manifest);
      const html = typeof body.html === 'string' ? body.html : '';
      if (!html.trim()) {
        sendJson(res, 400, { error: 'html is required' });
        return;
      }
      if (Buffer.byteLength(html, 'utf8') > MAX_HTML_BYTES) {
        sendJson(res, 413, { error: `html exceeds ${MAX_HTML_BYTES} bytes` });
        return;
      }
      const dir = safeResolve(PLUGINS_DIR, manifest.id);
      await fs.mkdir(dir, { recursive: true });
      await Promise.all([
        fs.writeFile(safeResolve(dir, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n', 'utf8'),
        fs.writeFile(safeResolve(dir, manifest.entry), html, 'utf8'),
      ]);
      const plugin = await readPluginDir(manifest.id);
      console.log(`[cca-hub] plugin saved: ${plugin.id}@${plugin.version}`);
      broadcastSse('plugins.changed', { id: plugin.id, action: 'save', at: Date.now() });
      sendJson(res, 200, { ok: true, plugin });
      return;
    }

    const pluginDataMatch = pathname.match(/^\/api\/plugins\/([^/]+)\/data$/);
    if (pluginDataMatch && (req.method === 'GET' || req.method === 'PUT')) {
      const id = decodeURIComponent(pluginDataMatch[1]);
      if (!ID_RE.test(id)) {
        sendJson(res, 400, { error: 'invalid plugin id' });
        return;
      }
      const dataPath = safeResolve(PLUGIN_DATA_DIR, `${id}.json`);
      if (req.method === 'GET') {
        const stored = await readJsonFile(dataPath, { data: {}, updatedAt: 0 });
        const data = stored?.data && typeof stored.data === 'object' && !Array.isArray(stored.data)
          ? stored.data
          : {};
        sendJson(res, 200, { data, updatedAt: Number(stored?.updatedAt || 0) });
        return;
      }
      const body = await readJsonBody(req);
      let nextData;
      if (typeof body.key === 'string' && body.key.trim() && body.appendItem !== undefined) {
        const key = body.key.trim().slice(0, 120);
        const existing = await readJsonFile(dataPath, { data: {}, updatedAt: 0 });
        nextData = existing?.data && typeof existing.data === 'object' && !Array.isArray(existing.data)
          ? { ...existing.data }
          : {};
        const curList = Array.isArray(nextData[key]) ? [...nextData[key]] : [];
        const maxItems = Math.max(1, Math.min(500, Math.round(Number(body.maxItems || 200))));
        const dedupeKey = typeof body.dedupeKey === 'string' && body.dedupeKey.trim()
          ? body.dedupeKey.trim()
          : '';
        if (
          dedupeKey &&
          body.appendItem &&
          typeof body.appendItem === 'object' &&
          !Array.isArray(body.appendItem) &&
          body.appendItem[dedupeKey] !== undefined
        ) {
          const targetVal = body.appendItem[dedupeKey];
          const filtered = curList.filter(
            (it) => !(it && typeof it === 'object' && !Array.isArray(it) && it[dedupeKey] === targetVal)
          );
          nextData[key] = [body.appendItem, ...filtered].slice(0, maxItems);
        } else {
          nextData[key] = [body.appendItem, ...curList].slice(0, maxItems);
        }
      } else if (typeof body.key === 'string' && body.key.trim()) {
        const key = body.key.trim().slice(0, 120);
        const existing = await readJsonFile(dataPath, { data: {}, updatedAt: 0 });
        nextData = existing?.data && typeof existing.data === 'object' && !Array.isArray(existing.data)
          ? { ...existing.data }
          : {};
        if (body.remove === true || body.value === undefined) {
          delete nextData[key];
        } else {
          nextData[key] = body.value;
        }
      } else if (body.data && typeof body.data === 'object' && !Array.isArray(body.data)) {
        nextData = body.data;
      } else {
        sendJson(res, 400, { error: 'key or data object is required' });
        return;
      }
      if (Buffer.byteLength(JSON.stringify(nextData), 'utf8') > MAX_PLUGIN_DATA_BYTES) {
        sendJson(res, 413, { error: `plugin data exceeds ${MAX_PLUGIN_DATA_BYTES} bytes` });
        return;
      }
      const updatedAt = Date.now();
      await writeJsonAtomic(dataPath, { data: nextData, updatedAt });
      broadcastSse('plugin.data', { pluginId: id, updatedAt, data: nextData });
      sendJson(res, 200, { ok: true, data: nextData, updatedAt });
      return;
    }

    const delPluginMatch = pathname.match(/^\/api\/plugins\/([^/]+)$/);
    if (req.method === 'DELETE' && delPluginMatch) {
      const id = decodeURIComponent(delPluginMatch[1]);
      if (!ID_RE.test(id)) {
        sendJson(res, 400, { error: 'invalid plugin id' });
        return;
      }
      const dir = safeResolve(PLUGINS_DIR, id);
      try {
        await fs.access(dir);
      } catch {
        sendJson(res, 404, { error: 'plugin not found' });
        return;
      }
      await moveToTrash(dir, id);
      console.log(`[cca-hub] plugin trashed: ${id}`);
      broadcastSse('plugins.changed', { id, action: 'delete', at: Date.now() });
      sendJson(res, 200, { ok: true, id });
      return;
    }

    // Inbox
    if (req.method === 'GET' && pathname === '/api/inbox') {
      sendJson(res, 200, { items: await listInbox() });
      return;
    }

    if (req.method === 'POST' && pathname === '/api/inbox') {
      const body = await readJsonBody(req);
      if (!String(body.title || '').trim()) {
        sendJson(res, 400, { error: 'title is required' });
        return;
      }
      const item = await createInboxItem(body);
      sendJson(res, 200, { ok: true, item });
      return;
    }

    const ackMatch = pathname.match(/^\/api\/inbox\/([^/]+)\/ack$/);
    if (req.method === 'POST' && ackMatch) {
      const id = decodeURIComponent(ackMatch[1]);
      if (!id || id.includes('/') || id.includes('..')) {
        sendJson(res, 400, { error: 'invalid inbox id' });
        return;
      }
      const filename = id.endsWith('.json') ? id : `${id}.json`;
      let src = safeResolve(INBOX_DIR, filename);
      try {
        await fs.access(src);
      } catch {
        const items = await listInbox();
        const found = items.find((i) => i.id === id);
        if (!found) {
          sendJson(res, 404, { error: 'inbox item not found' });
          return;
        }
        src = safeResolve(INBOX_DIR, found.file);
      }
      await fs.rename(src, safeResolve(INBOX_DONE_DIR, path.basename(src)));
      sendJson(res, 200, { ok: true, id });
      return;
    }

    // Phone events
    if (req.method === 'POST' && pathname === '/api/events') {
      const body = await readJsonBody(req);
      const rawEvent = body.event ?? body;
      if (isWeChatOrNoLlmEvent(rawEvent)) {
        sendJson(res, 200, { ok: true, added: false, queued: false, blocked: 'wechat-no-llm', topics: [] });
        return;
      }
      const { entry, added, blocked } = await appendPhoneEvent(rawEvent);
      if (blocked === 'wechat-no-llm') {
        sendJson(res, 200, { ok: true, added: false, queued: false, blocked, topics: [] });
        return;
      }
      const topics = classifyPhoneEventTopics(entry);
      let queued = false;
      if (added) {
        broadcastSse('phone.event', { event: entry, topics });
        const backfill = body.backfill === true;
        const text = `${entry.title || ''} ${entry.body || ''}`;
        const isOtp = OTP_RE.test(text);
        const resFast = await analyzePhoneEventFast(entry, { backfill });
        const { plugins } = await listPlugins().catch(() => ({ plugins: [] }));
        const subscribedPlugins = matchPluginSubscriptions(plugins, topics);
        if (
          resFast.kind !== 'bg-queued' &&
          !backfill &&
          !isOtp &&
          (subscribedPlugins.length > 0 || (body.process === true && !resFast.handled))
        ) {
          queued = enqueueBackgroundEvent({
            kind: 'phone',
            entry,
            topics,
            fastHandled: resFast.handled === true,
          });
        } else {
          queued = resFast.kind === 'bg-queued';
        }
      }
      sendJson(res, 200, { ok: true, added, queued, topics });
      return;
    }

    if (req.method === 'POST' && pathname === '/api/events/batch') {
      const body = await readJsonBody(req);
      const backfill = body.backfill !== false;
      const { addedEntries, skipped } = await appendPhoneEventsBatch(body.events);
      let processed = 0;
      for (const entry of addedEntries) {
        const topics = classifyPhoneEventTopics(entry);
        broadcastSse('phone.event', { event: entry, topics });
        const r = await analyzePhoneEventFast(entry, { backfill });
        if (r.handled) processed++;
      }
      sendJson(res, 200, { ok: true, added: addedEntries.length, skipped, processed });
      return;
    }

    // Calendar Context & Proactive Summary
    if (req.method === 'GET' && pathname === '/api/context/calendar') {
      sendJson(res, 200, await readCalendarContext());
      return;
    }

    if (req.method === 'POST' && pathname === '/api/context/calendar') {
      const body = await readJsonBody(req);
      const saved = await saveCalendarContext(body.events);
      sendJson(res, 200, { ok: true, count: saved.events.length, updatedAt: saved.updatedAt });
      return;
    }

    if (req.method === 'GET' && pathname === '/api/context/summary') {
      const [recentEvents, cal, allReminders] = await Promise.all([
        readRecentEvents(30),
        readCalendarContext(),
        listReminders(),
      ]);
      const now = Date.now();
      const weekEnd = now + 7 * 24 * 3600_000;
      const calendarEvents = cal.events.filter((e) => e.endMs >= now - 3600_000 && e.startMs <= weekEnd);
      const reminders = allReminders.filter((r) => r.status === 'active');
      sendJson(res, 200, {
        recentEvents,
        calendarEvents,
        reminders,
        updatedAt: Math.max(cal.updatedAt || 0, now),
      });
      return;
    }

    // Proactive Reminders
    if (req.method === 'GET' && pathname === '/api/reminders') {
      sendJson(res, 200, { reminders: await listReminders() });
      return;
    }

    if (req.method === 'POST' && pathname === '/api/reminders') {
      const body = await readJsonBody(req);
      const { item, created } = await upsertReminder(body);
      sendJson(res, 200, { ok: true, item, created });
      return;
    }

    const remDoneMatch = pathname.match(/^\/api\/reminders\/([^/]+)\/done$/);
    if (req.method === 'POST' && remDoneMatch) {
      const id = decodeURIComponent(remDoneMatch[1]);
      const body = await readJsonBody(req).catch(() => ({}));
      const items = await listReminders();
      const target = items.find((r) => r.id === id);
      if (!target) {
        sendJson(res, 404, { error: 'reminder not found' });
        return;
      }
      const shouldAdvance = target.repeat && target.repeat !== 'none' && body?.advance !== false;
      if (shouldAdvance) {
        target.dueAt = computeNextRepeatDueAt(Number(target.dueAt), target.repeat, Date.now(), { forceAdvance: true });
        target.status = 'active';
        target.updatedAt = Date.now();
        await clearReminderSentKeys(target.id);
        await writeJsonAtomic(REMINDERS_PATH, { items });
        broadcastSse('reminders.changed', { id: target.id, status: 'active', advanced: true, at: target.updatedAt });
        sendJson(res, 200, { ok: true, item: target, advanced: true });
        return;
      }
      target.status = 'done';
      target.updatedAt = Date.now();
      await writeJsonAtomic(REMINDERS_PATH, { items });
      broadcastSse('reminders.changed', { id: target.id, status: 'done', at: target.updatedAt });
      sendJson(res, 200, { ok: true, item: target, advanced: false });
      return;
    }

    const remDelMatch = pathname.match(/^\/api\/reminders\/([^/]+)$/);
    if (req.method === 'DELETE' && remDelMatch) {
      const id = decodeURIComponent(remDelMatch[1]);
      const items = await listReminders();
      const next = items.filter((r) => r.id !== id);
      await writeJsonAtomic(REMINDERS_PATH, { items: next });
      broadcastSse('reminders.changed', { id, deleted: true, at: Date.now() });
      sendJson(res, 200, { ok: true, id });
      return;
    }

    // Plans (近期计划)
    if (req.method === 'GET' && pathname === '/api/plans') {
      sendJson(res, 200, { ok: true, plans: await listPlans() });
      return;
    }

    if (req.method === 'POST' && pathname === '/api/plans') {
      const body = await readJsonBody(req);
      const { item, created } = await upsertPlan(body);
      sendJson(res, 200, { ok: true, item, created });
      return;
    }

    if (req.method === 'POST' && pathname === '/api/plans/complete') {
      const body = await readJsonBody(req);
      const resItem = await togglePlanStatus(body.id || body.title, 'done');
      sendJson(res, 200, { ok: true, item: resItem?.item || null, matched: Boolean(resItem) });
      return;
    }

    const planToggleMatch = pathname.match(/^\/api\/plans\/([^/]+)\/toggle$/);
    if (req.method === 'POST' && planToggleMatch) {
      const id = decodeURIComponent(planToggleMatch[1]);
      const body = await readJsonBody(req).catch(() => ({}));
      const resItem = await togglePlanStatus(id, body.status);
      if (!resItem) {
        sendJson(res, 404, { error: 'plan not found' });
        return;
      }
      sendJson(res, 200, { ok: true, item: resItem.item });
      return;
    }

    const planDelMatch = pathname.match(/^\/api\/plans\/([^/]+)$/);
    if (req.method === 'DELETE' && planDelMatch) {
      const id = decodeURIComponent(planDelMatch[1]);
      await deletePlan(id);
      sendJson(res, 200, { ok: true, id });
      return;
    }

    if (req.method === 'GET' && pathname === '/api/proactive/config') {
      const [config, shipments, reminders, savedLoc] = await Promise.all([
        getProactiveConfig(),
        listShipments().catch(() => []),
        listReminders().catch(() => []),
        readJsonFile(LOCATION_CONTEXT_PATH, null),
      ]);
      const sevenDaysAgo = Date.now() - 7 * 24 * 3600_000;
      const pendingParcelsCount = shipments.filter((s) => s.status === 'arrived' && (s.updatedAt || s.createdAt || 0) >= sevenDaysAgo).length;
      const activeRemindersCount = reminders.filter((r) => r.status === 'active').length;
      sendJson(res, 200, {
        ok: true,
        config,
        status: {
          pendingParcelsCount,
          activeRemindersCount,
          weatherSource: getWeatherStatus().lastWeatherSource,
          locationCity: config.weatherCity || getWeatherStatus().lastWeatherCity || savedLoc?.city || '',
          lastRainCheckAt: getWeatherStatus().lastRainCheckAt,
        },
      });
      return;
    }

    if (req.method === 'PUT' && pathname === '/api/proactive/config') {
      const body = await readJsonBody(req);
      const config = await saveProactiveConfig(body?.config && typeof body.config === 'object' ? body.config : body);
      sendJson(res, 200, { ok: true, config });
      return;
    }

    if (req.method === 'POST' && pathname === '/api/proactive/trigger') {
      const body = await readJsonBody(req);
      const scene = String(body?.scene || '').trim().toLowerCase();
      const cfg = await getProactiveConfig();
      const state = await readJsonFile(PROACTIVE_STATE_PATH, { sentKeys: {} });
      state.sentKeys = (state && typeof state.sentKeys === 'object' && state.sentKeys) ? state.sentKeys : {};
      let result;
      if (scene === 'morning_weather' || scene === 'weather') {
        result = await runMorningWeatherScene(cfg, { force: true });
      } else if (scene === 'rain_alert' || scene === 'rain') {
        result = await runRainAlertScene(cfg, state, { force: true });
      } else if (scene === 'parcel_followup' || scene === 'parcel') {
        result = await runParcelFollowupScene(cfg, { force: true });
      } else if (scene === 'bedtime' || scene === 'sleep') {
        result = await runBedtimeScene(cfg, { force: true });
      } else if (scene === 'hydration' || scene === 'health') {
        result = await runHydrationScene(cfg, state, { force: true });
      } else {
        sendJson(res, 400, { ok: false, error: `unknown scene: ${scene}` });
        return;
      }
      await writeJsonAtomic(PROACTIVE_STATE_PATH, state).catch(() => {});
      sendJson(res, 200, {
        ok: Boolean(result?.ok),
        triggered: Boolean(result?.triggered),
        item: result?.item || null,
        message: result?.message || '',
      });
      return;
    }

    if (req.method === 'POST' && pathname === '/api/proactive/extract') {
      const body = await readJsonBody(req);
      const userText = String(body.userText || '').trim();
      const assistantText = String(body.assistantText || '').trim();
      if (!userText) {
        sendJson(res, 400, { error: 'userText is required' });
        return;
      }
      const result = await extractRemindersFromChat(userText, assistantText, body.nowIso, {
        skipReminders: Boolean(body.skipReminders),
        skipPlans: Boolean(body.skipPlans),
        skipPickups: Boolean(body.skipPickups),
      });
      sendJson(res, 200, {
        ok: true,
        added: result.reminders,
        addedPlans: result.plans,
        addedShipments: result.shipments,
      });
      return;
    }

    // Tasks / Missions
    if (req.method === 'GET' && pathname === '/api/tasks') {
      sendJson(res, 200, { tasks: await listTasks() });
      return;
    }

    if (req.method === 'POST' && pathname === '/api/tasks') {
      const body = await readJsonBody(req);
      const goal = String(body.goal || '').trim();
      if (!goal) {
        sendJson(res, 400, { error: 'goal is required' });
        return;
      }
      const id = `t-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      const title = String(body.title || goal.slice(0, 28)).trim();
      const now = Date.now();
      const task = {
        id,
        title,
        goal,
        status: 'running',
        autoPush: body.autoPush !== false,
        steps: [
          {
            id: `st-init-${now}`,
            label: '任务已创建，Claw 正在后台执行',
            status: 'running',
            at: now,
          },
        ],
        createdAt: now,
        updatedAt: now,
      };
      await saveTask(task);
      runTaskAsync(task);
      sendJson(res, 200, { ok: true, task });
      return;
    }

    const taskStepMatch = pathname.match(/^\/api\/tasks\/([^/]+)\/step$/);
    if (req.method === 'POST' && taskStepMatch) {
      const id = decodeURIComponent(taskStepMatch[1]);
      const task = await getTask(id);
      if (!task) {
        sendJson(res, 404, { error: 'task not found' });
        return;
      }
      const body = await readJsonBody(req);
      const label = String(body.label || '').trim();
      if (label) {
        task.steps = [
          ...(task.steps || []).slice(-30),
          {
            id: `st-${Date.now()}`,
            label: label.slice(0, 120),
            status: body.status === 'error' ? 'error' : body.status === 'running' ? 'running' : 'done',
            detail: body.detail ? String(body.detail).slice(0, 240) : undefined,
            at: Date.now(),
          },
        ];
      }
      if (body.taskStatus && ['running', 'waiting_approval', 'done', 'failed', 'cancelled'].includes(body.taskStatus)) {
        task.status = body.taskStatus;
      }
      await saveTask(task);
      sendJson(res, 200, { ok: true, task });
      return;
    }

    const taskCancelMatch = pathname.match(/^\/api\/tasks\/([^/]+)\/cancel$/);
    if (req.method === 'POST' && taskCancelMatch) {
      const id = decodeURIComponent(taskCancelMatch[1]);
      const task = await getTask(id);
      if (!task) {
        sendJson(res, 404, { error: 'task not found' });
        return;
      }
      task.status = 'cancelled';
      task.steps = [
        ...(task.steps || []),
        { id: `st-cancel-${Date.now()}`, label: '已由用户取消', status: 'error', at: Date.now() },
      ];
      await saveTask(task);
      sendJson(res, 200, { ok: true, task });
      return;
    }

    const taskDelMatch = pathname.match(/^\/api\/tasks\/([^/]+)$/);
    if (req.method === 'DELETE' && taskDelMatch) {
      const id = decodeURIComponent(taskDelMatch[1]);
      if (!ID_RE.test(id)) {
        sendJson(res, 400, { error: 'invalid task id' });
        return;
      }
      try {
        await fs.unlink(safeResolve(TASKS_DIR, `${id}.json`));
      } catch {
        // Ignore missing
      }
      broadcastSse('tasks.changed', { id, deleted: true, at: Date.now() });
      sendJson(res, 200, { ok: true, id });
      return;
    }

    // Live VM / Browser CDP
    if (req.method === 'GET' && pathname === '/api/vm/status') {
      sendJson(res, 200, await getVmStatus());
      return;
    }

    if (req.method === 'POST' && pathname === '/api/vm/start') {
      const body = await readJsonBody(req);
      touchVmActivity();
      if (typeof body.url === 'string' && body.url.trim()) {
        await openVmUrlFast(body.url.trim());
      } else {
        await ensureVmBrowserRunning().catch((err) => {
          console.warn('[cca-hub] browser start warning:', err.message);
        });
      }
      touchVmActivity();
      sendJson(res, 200, await getVmStatus());
      return;
    }

    if (req.method === 'POST' && pathname === '/api/vm/stop') {
      await stopVmBrowser('manual');
      sendJson(res, 200, await getVmStatus());
      return;
    }

    if (req.method === 'POST' && pathname === '/api/vm/navigate') {
      const body = await readJsonBody(req);
      await openVmUrlFast(body.url);
      touchVmActivity();
      sendJson(res, 200, await getVmStatus());
      return;
    }

    if (req.method === 'GET' && pathname === '/api/vm/frame') {
      const requestedTabId = url.searchParams.get('tabId');
      const touch = url.searchParams.get('touch') === '1';
      const target = await resolveVmTarget(requestedTabId);
      if (!target) {
        sendJson(res, 200, { ok: false, running: false, error: '浏览器未启动或无活动标签页' });
        return;
      }
      if (touch) touchVmActivity();
      muteCdpTab(target);
      let shot;
      try {
        shot = await sendCdpCommand(target.webSocketDebuggerUrl, 'Page.captureScreenshot', {
          format: 'jpeg',
          quality: 65,
        }, 6000);
      } catch {
        sendJson(res, 200, {
          ok: false,
          running: true,
          tabId: target.id,
          title: target.title || '加载中…',
          url: target.url || 'about:blank',
          error: '页面正在加载，稍候自动刷新画面',
        });
        return;
      }
      sendJson(res, 200, {
        ok: true,
        running: true,
        tabId: target.id,
        title: target.title || '新标签页',
        url: target.url || 'about:blank',
        imageBase64: shot.data,
        capturedAt: Date.now(),
      });
      return;
    }

    if (req.method === 'POST' && pathname === '/api/vm/click') {
      const body = await readJsonBody(req);
      const xRatio = Math.max(0, Math.min(1, Number(body.xRatio)));
      const yRatio = Math.max(0, Math.min(1, Number(body.yRatio)));
      const clickCount = body.double ? 2 : 1;
      const target = await resolveVmTarget(body.tabId);
      if (!target) {
        sendJson(res, 404, { error: 'no active browser tab' });
        return;
      }
      touchVmActivity();
      const metrics = await sendCdpCommand(target.webSocketDebuggerUrl, 'Page.getLayoutMetrics');
      const vp = metrics?.cssVisualViewport || metrics?.visualViewport || metrics?.cssLayoutViewport || { clientWidth: 1280, clientHeight: 720 };
      const x = Math.round(xRatio * (vp.clientWidth || 1280));
      const y = Math.round(yRatio * (vp.clientHeight || 720));
      const clickCmds = [
        { method: 'Page.bringToFront' },
        { method: 'Runtime.evaluate', params: { expression: buildClickProbeExpression() } },
        { method: 'Input.dispatchMouseEvent', params: { type: 'mouseMoved', x, y } },
        { method: 'Input.dispatchMouseEvent', params: { type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 1 } },
        { method: 'Input.dispatchMouseEvent', params: { type: 'mouseReleased', x, y, button: 'left', buttons: 0, clickCount: 1 } },
      ];
      if (clickCount === 2) {
        clickCmds.push(
          { method: 'Input.dispatchMouseEvent', params: { type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 2 } },
          { method: 'Input.dispatchMouseEvent', params: { type: 'mouseReleased', x, y, button: 'left', buttons: 0, clickCount: 2 } }
        );
      }
      clickCmds.push({
        method: 'Runtime.evaluate',
        params: { expression: buildDomClickExpression(x, y, clickCount), returnByValue: true },
      });
      const results = await runCdpCommands(target.webSocketDebuggerUrl, clickCmds);
      let clickMeta = {};
      try {
        const raw = results[results.length - 1]?.result?.value;
        if (typeof raw === 'string') clickMeta = JSON.parse(raw);
      } catch {}
      sendJson(res, 200, { ok: true, x, y, ...clickMeta });
      return;
    }

    if (req.method === 'POST' && pathname === '/api/vm/type') {
      const body = await readJsonBody(req);
      const text = typeof body.text === 'string' ? body.text : '';
      if (text.length > 2000) {
        sendJson(res, 400, { error: 'text too long (max 2000 chars)' });
        return;
      }
      const target = await resolveVmTarget(body.tabId);
      if (!target) {
        sendJson(res, 404, { error: 'no active browser tab' });
        return;
      }
      touchVmActivity();
      await sendCdpCommand(target.webSocketDebuggerUrl, 'Page.bringToFront').catch(() => {});
      if (body.clear === true) {
        await runCdpCommands(target.webSocketDebuggerUrl, [
          { method: 'Runtime.evaluate', params: { expression: buildKeyProbeExpression() } },
          ...buildKeyCommands('Clear'),
          { method: 'Runtime.evaluate', params: { expression: buildDomKeyFallbackExpression('Clear'), returnByValue: true } },
        ]);
      }
      if (text.length > 0) {
        const preRes = await sendCdpCommand(target.webSocketDebuggerUrl, 'Runtime.evaluate', {
          expression: `(() => { const el = document.activeElement; return (el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA')) ? String(el.value || '') : null; })()`,
          returnByValue: true,
        });
        const beforeVal = preRes?.result?.value ?? null;
        await runCdpCommands(target.webSocketDebuggerUrl, [
          { method: 'Input.insertText', params: { text } },
          {
            method: 'Runtime.evaluate',
            params: {
              expression: buildDomInsertTextFallbackExpression(text, JSON.stringify(beforeVal)),
              returnByValue: true,
            },
          },
        ]);
      }
      if (body.submit === true) {
        await runCdpCommands(target.webSocketDebuggerUrl, [
          { method: 'Runtime.evaluate', params: { expression: buildKeyProbeExpression() } },
          ...buildKeyCommands('Enter'),
          { method: 'Runtime.evaluate', params: { expression: buildDomKeyFallbackExpression('Enter'), returnByValue: true } },
        ]);
      }
      sendJson(res, 200, { ok: true });
      return;
    }

    if (req.method === 'POST' && pathname === '/api/vm/key') {
      const body = await readJsonBody(req);
      const key = String(body.key || '').trim();
      const cmds = buildKeyCommands(key);
      if (!cmds) {
        sendJson(res, 400, { error: `unsupported key: ${key}` });
        return;
      }
      const target = await resolveVmTarget(body.tabId);
      if (!target) {
        sendJson(res, 404, { error: 'no active browser tab' });
        return;
      }
      touchVmActivity();
      await runCdpCommands(target.webSocketDebuggerUrl, [
        { method: 'Page.bringToFront' },
        { method: 'Runtime.evaluate', params: { expression: buildKeyProbeExpression() } },
        ...cmds,
        { method: 'Runtime.evaluate', params: { expression: buildDomKeyFallbackExpression(key), returnByValue: true } },
      ]);
      sendJson(res, 200, { ok: true, key });
      return;
    }

    if (req.method === 'POST' && pathname === '/api/vm/scroll') {
      const body = await readJsonBody(req);
      const deltaY = Math.max(-2000, Math.min(2000, Math.round(Number(body.deltaY) || 0)));
      const deltaX = Math.max(-2000, Math.min(2000, Math.round(Number(body.deltaX) || 0)));
      const xRatio = Number.isFinite(Number(body.xRatio)) ? Math.max(0, Math.min(1, Number(body.xRatio))) : 0.5;
      const yRatio = Number.isFinite(Number(body.yRatio)) ? Math.max(0, Math.min(1, Number(body.yRatio))) : 0.5;
      const target = await resolveVmTarget(body.tabId);
      if (!target) {
        sendJson(res, 404, { error: 'no active browser tab' });
        return;
      }
      touchVmActivity();
      const metrics = await sendCdpCommand(target.webSocketDebuggerUrl, 'Page.getLayoutMetrics');
      const vp = metrics?.cssVisualViewport || metrics?.visualViewport || metrics?.cssLayoutViewport || { clientWidth: 1280, clientHeight: 720 };
      const x = Math.round(xRatio * (vp.clientWidth || 1280));
      const y = Math.round(yRatio * (vp.clientHeight || 720));
      await runCdpCommands(target.webSocketDebuggerUrl, [
        { method: 'Page.bringToFront' },
        { method: 'Runtime.evaluate', params: { expression: buildWheelProbeExpression() } },
        {
          method: 'Input.dispatchMouseEvent',
          params: { type: 'mouseWheel', x, y, deltaX, deltaY },
        },
        {
          method: 'Runtime.evaluate',
          params: { expression: buildDomScrollFallbackExpression(x, y, deltaX, deltaY), returnByValue: true },
        },
      ]);
      sendJson(res, 200, { ok: true });
      return;
    }

    if (req.method === 'POST' && pathname === '/api/vm/action') {
      const body = await readJsonBody(req);
      const action = String(body.action || '').trim();
      const target = await resolveVmTarget(body.tabId);
      if (!target) {
        sendJson(res, 404, { error: 'no active browser tab' });
        return;
      }
      touchVmActivity();
      if (action === 'back' || action === 'forward') {
        const hist = await sendCdpCommand(target.webSocketDebuggerUrl, 'Page.getNavigationHistory');
        const entries = Array.isArray(hist?.entries) ? hist.entries : [];
        const curIdx = Number(hist?.currentIndex ?? -1);
        const nextIdx = action === 'back' ? curIdx - 1 : curIdx + 1;
        if (nextIdx >= 0 && nextIdx < entries.length) {
          await sendCdpCommand(target.webSocketDebuggerUrl, 'Page.navigateToHistoryEntry', {
            entryId: entries[nextIdx].id,
          });
        }
      } else if (action === 'reload') {
        await sendCdpCommand(target.webSocketDebuggerUrl, 'Page.reload', {});
      } else if (action === 'closeTab') {
        if (target.id === getLastPreferredVmTabId()) setLastPreferredVmTabId(null);
        await fetch(`${CDP_URL}/json/close/${encodeURIComponent(target.id)}`, {
          signal: AbortSignal.timeout(3000),
        }).catch(() => {});
      } else {
        sendJson(res, 400, { error: `unsupported vm action: ${action}` });
        return;
      }
      sendJson(res, 200, { ok: true, status: await getVmStatus() });
      return;
    }

    // Sentinel Approvals
    if (req.method === 'GET' && pathname === '/api/approvals') {
      sendJson(res, 200, await listApprovals());
      return;
    }

    if (req.method === 'POST' && pathname === '/api/approvals') {
      const body = await readJsonBody(req);
      const id = `appr-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      const item = {
        id,
        source: 'sentinel',
        actionType: String(body.actionType || 'external_api'),
        title: String(body.title || '待确认敏感操作').slice(0, 120),
        summary: String(body.summary || '').slice(0, 500),
        target: body.target ? String(body.target).slice(0, 200) : '',
        details: body.details ? String(body.details).slice(0, 1000) : '',
        risk: body.risk === 'medium' ? 'medium' : 'high',
        taskId: body.taskId ? String(body.taskId) : undefined,
        status: 'pending',
        createdAt: Date.now(),
      };
      await writeJsonAtomic(safeResolve(APPROVALS_DIR, `${id}.json`), item);
      if (item.taskId) {
        const linked = await getTask(item.taskId);
        if (linked) {
          linked.status = 'waiting_approval';
          linked.steps = [
            ...(linked.steps || []),
            { id: `st-wait-${Date.now()}`, label: `等待审批：${item.title}`, status: 'running', at: Date.now() },
          ];
          await saveTask(linked);
        }
      }
      await createInboxItem({
        id: `appr-push-${id}`,
        title: `待你审批：${item.title}`,
        body: item.summary || '请打开 CCA 审批页确认是否放行。',
        urgent: true,
      });

      if (body.wait === true) {
        const timeoutMs = Math.max(5000, Math.min(300_000, Number(body.timeoutMs || 180_000)));
        const outcome = await new Promise((resolve) => {
          const timer = setTimeout(async () => {
            approvalWaiters.delete(id);
            item.status = 'expired';
            item.resolvedAt = Date.now();
            await writeJsonAtomic(safeResolve(APPROVALS_DIR, `${id}.json`), item).catch(() => {});
            resolve({ decision: 'expired', scope: 'once' });
          }, timeoutMs);
          approvalWaiters.set(id, (resObj) => {
            clearTimeout(timer);
            resolve(resObj);
          });
        });
        sendJson(res, 200, { ok: true, id, ...outcome });
        return;
      }

      sendJson(res, 200, { ok: true, item });
      return;
    }

    const resolveMatch = pathname.match(/^\/api\/approvals\/([^/]+)\/resolve$/);
    if (req.method === 'POST' && resolveMatch) {
      const id = decodeURIComponent(resolveMatch[1]);
      const body = await readJsonBody(req);
      const decision = body.decision === 'approved' ? 'approved' : 'denied';
      const scope = body.scope === 'session' ? 'session' : 'once';

      if (!ID_RE.test(id)) {
        // Might be an OpenClaw CLI approval ID
        await runOpenClawCli(['approvals', 'resolve', id, decision === 'approved' ? (scope === 'session' ? 'allow-always' : 'allow-once') : 'deny'], 8000).catch(() => {});
        sendJson(res, 200, { ok: true, id, decision, scope });
        return;
      }

      const filePath = safeResolve(APPROVALS_DIR, `${id}.json`);
      const existing = await readJsonFile(filePath, null);
      if (!existing) {
        await runOpenClawCli(['approvals', 'resolve', id, decision === 'approved' ? 'allow-once' : 'deny'], 8000).catch(() => {});
        sendJson(res, 200, { ok: true, id, decision, scope });
        return;
      }
      existing.status = decision;
      existing.scope = scope;
      existing.resolvedAt = Date.now();
      await writeJsonAtomic(filePath, existing);

      if (existing.taskId) {
        const linked = await getTask(existing.taskId);
        if (linked) {
          linked.status = decision === 'approved' ? 'running' : 'cancelled';
          linked.steps = [
            ...(linked.steps || []),
            {
              id: `st-res-${Date.now()}`,
              label: decision === 'approved' ? `已批准：${existing.title}` : `已拒绝：${existing.title}`,
              status: decision === 'approved' ? 'done' : 'error',
              at: Date.now(),
            },
          ];
          await saveTask(linked);
        }
      }

      const waiter = approvalWaiters.get(id);
      if (waiter) {
        approvalWaiters.delete(id);
        waiter({ decision, scope });
      }
      sendJson(res, 200, { ok: true, item: existing });
      return;
    }

    // Memory & Soul
    if (req.method === 'GET' && pathname === '/api/memory') {
      sendJson(res, 200, await readMemoryFiles());
      return;
    }

    if (req.method === 'PUT' && pathname === '/api/memory') {
      const body = await readJsonBody(req);
      const fileKey = String(body.file || '');
      const filename = MEMORY_FILES[fileKey];
      if (!filename) {
        sendJson(res, 400, { error: 'invalid memory file key' });
        return;
      }
      const content = typeof body.content === 'string' ? body.content : '';
      if (Buffer.byteLength(content, 'utf8') > MAX_MEMORY_BYTES) {
        sendJson(res, 413, { error: 'memory file exceeds 64 KB' });
        return;
      }
      const target = safeResolve(WORKSPACE_ROOT, filename);
      const tmp = `${target}.${process.pid}.tmp`;
      await fs.writeFile(tmp, content, 'utf8');
      await fs.rename(tmp, target);
      sendJson(res, 200, { ok: true, file: fileKey, updatedAt: Date.now() });
      return;
    }

    // Proactive Briefings
    if (req.method === 'GET' && pathname === '/api/briefings') {
      const [config, latest] = await Promise.all([
        getBriefingConfig(),
        readJsonFile(BRIEFING_LATEST_PATH, null),
      ]);
      sendJson(res, 200, { config, latest, running: isBriefingRunning() });
      return;
    }

    if (req.method === 'PUT' && pathname === '/api/briefings/config') {
      const body = await readJsonBody(req);
      const prev = await getBriefingConfig();
      const next = {
        ...prev,
        enabled: body.enabled !== undefined ? Boolean(body.enabled) : prev.enabled,
        morningTime: typeof body.morningTime === 'string' ? body.morningTime.slice(0, 5) : prev.morningTime,
        eveningTime: typeof body.eveningTime === 'string' ? body.eveningTime.slice(0, 5) : prev.eveningTime,
        includeTasks: body.includeTasks !== undefined ? Boolean(body.includeTasks) : prev.includeTasks,
        includeEvents: body.includeEvents !== undefined ? Boolean(body.includeEvents) : prev.includeEvents,
        includeMemory: body.includeMemory !== undefined ? Boolean(body.includeMemory) : prev.includeMemory,
      };
      await writeJsonAtomic(BRIEFING_CONFIG_PATH, next);
      sendJson(res, 200, { ok: true, config: next });
      return;
    }

    if (req.method === 'POST' && pathname === '/api/briefings/run') {
      const body = await readJsonBody(req);
      const kind = ['morning', 'evening', 'manual'].includes(body.kind) ? body.kind : 'manual';
      const item = await runBriefing(kind, body.push !== false);
      sendJson(res, 200, { ok: true, latest: item });
      return;
    }

    // Models
    if (req.method === 'GET' && pathname === '/api/models') {
      sendJson(res, 200, await readConfiguredModels());
      return;
    }

    if (req.method === 'PUT' && pathname === '/api/models/default') {
      const body = await readJsonBody(req);
      const ref = String(body.ref || '').trim();
      if (!MODEL_REF_RE.test(ref)) {
        sendJson(res, 400, { error: 'invalid model ref' });
        return;
      }
      await runOpenClawCli(['models', 'set', ref], 15_000);
      sendJson(res, 200, { ok: true, primary: ref });
      return;
    }

    // Connectors
    if (req.method === 'GET' && pathname === '/api/connectors') {
      sendJson(res, 200, { items: await getConnectors() });
      return;
    }

    // Uploads (images & files)
    if (req.method === 'POST' && pathname === '/api/uploads') {
      const body = await readJsonBody(req, MAX_UPLOAD_BODY_BYTES);
      const item = await saveUploadFile({
        name: body.name,
        mimeType: body.mimeType,
        dataBase64: body.dataBase64,
      });
      sendJson(res, 200, { ok: true, item });
      return;
    }

    if (req.method === 'GET' && pathname.startsWith('/api/uploads/')) {
      const id = decodeURIComponent(pathname.slice('/api/uploads/'.length)).trim();
      if (!UPLOAD_ID_RE.test(id)) {
        sendJson(res, 400, { error: 'invalid upload id' });
        return;
      }
      const meta = await readJsonFile(safeResolve(UPLOADS_DIR, `${id}.meta.json`), null);
      if (!meta || !meta.storedName) {
        sendJson(res, 404, { error: 'upload not found' });
        return;
      }
      const filePath = safeResolve(UPLOADS_DIR, meta.storedName);
      const stat = await fs.stat(filePath);
      res.statusCode = 200;
      res.setHeader('Content-Type', meta.mimeType || 'application/octet-stream');
      res.setHeader('Content-Length', stat.size);
      res.setHeader('Cache-Control', 'private, max-age=86400');
      res.setHeader('Content-Disposition', `inline; filename*=UTF-8''${encodeURIComponent(meta.name || meta.storedName)}`);
      createReadStream(filePath).pipe(res);
      return;
    }

    // Streaming Chat Proxy with OpenClaw WS Thinking & Tool Steps
    if (req.method === 'POST' && pathname === '/api/chat/stream') {
      const body = await readJsonBody(req, MAX_UPLOAD_BODY_BYTES);
      const modelOverride = String(req.headers['x-openclaw-model'] || '').trim();
      const ocToken = await getAuthToken();
      await ensureOpenClawWs();
      pruneRecentRunEvents();

      const upstreamCtrl = new AbortController();
      let clientClosed = false;
      let chatPingTimer = null;
      const abortUpstream = () => {
        if (clientClosed) return;
        clientClosed = true;
        if (chatPingTimer) {
          clearInterval(chatPingTimer);
          chatPingTimer = null;
        }
        upstreamCtrl.abort();
      };
      req.on('aborted', abortUpstream);
      res.on('close', () => {
        if (!res.writableEnded) abortUpstream();
      });

      const upstreamResp = await fetch(`${OPENCLAW_URL}/v1/chat/completions`, {
        method: 'POST',
        signal: upstreamCtrl.signal,
        headers: {
          'Content-Type': 'application/json',
          Accept: 'text/event-stream',
          ...(ocToken ? { Authorization: `Bearer ${ocToken}` } : {}),
          ...(modelOverride ? { 'x-openclaw-model': modelOverride } : {}),
        },
        body: JSON.stringify({ ...body, stream: true }),
      });

      if (!upstreamResp.ok || !upstreamResp.body) {
        const errText = await upstreamResp.text().catch(() => '');
        sendJson(res, upstreamResp.status || 502, {
          error: `OpenClaw HTTP ${upstreamResp.status}: ${errText.slice(0, 180)}`.trim(),
        });
        return;
      }

      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no',
      });
      res.flushHeaders?.();

      chatPingTimer = setInterval(() => {
        if (clientClosed || res.destroyed || res.writableEnded) {
          if (chatPingTimer) {
            clearInterval(chatPingTimer);
            chatPingTimer = null;
          }
          return;
        }
        try {
          res.write(': ping\n\n');
        } catch {}
      }, 15_000);
      if (typeof chatPingTimer.unref === 'function') chatPingTimer.unref();

      const writeSseObj = (obj) => {
        if (clientClosed || res.destroyed || res.writableEnded) return;
        try {
          res.write(`data: ${JSON.stringify(obj)}\n\n`);
        } catch {}
      };

      let boundRunId = '';
      let unsubRun = null;
      let lastThinkingText = '';
      const seenTools = new Set();

      const bindRun = (rid) => {
        if (!rid || boundRunId === rid) return;
        boundRunId = rid;
        unsubRun = subscribeRunEvents(rid, (payload) => {
          if (clientClosed) return;
          const stream = payload?.stream;
          const data = payload?.data || {};
          if (stream === 'thinking') {
            const fullText = typeof data.text === 'string' ? data.text : '';
            let delta = typeof data.delta === 'string' ? data.delta : '';
            if (!delta && fullText) {
              delta = fullText.startsWith(lastThinkingText)
                ? fullText.slice(lastThinkingText.length)
                : fullText;
            }
            if (fullText) lastThinkingText = fullText;
            else if (delta) lastThinkingText += delta;
            if (delta) {
              writeSseObj({
                id: boundRunId,
                choices: [{ index: 0, delta: { reasoning_content: delta } }],
              });
            }
          } else if (stream === 'tool') {
            const rawId = String(data.toolCallId || data.id || data.name || 'tool');
            const phase = String(data.phase || '').toLowerCase();
            const label = formatFriendlyToolLabel(data.name || data.toolName || '');
            if (phase === 'result' || phase === 'end' || phase === 'error') {
              writeSseObj({
                id: boundRunId,
                choices: [{ index: 0, delta: { cca_step: { id: rawId, kind: 'tool', label, status: 'done' } } }],
              });
            } else if (phase === 'start' || (!seenTools.has(rawId) && phase !== 'input_delta')) {
              seenTools.add(rawId);
              writeSseObj({
                id: boundRunId,
                choices: [{ index: 0, delta: { cca_step: { id: rawId, kind: 'tool', label, status: 'running' } } }],
              });
            }
          } else if (stream === 'plan' && data.title) {
            writeSseObj({
              id: boundRunId,
              choices: [{ index: 0, delta: { cca_step: { id: `plan-${Date.now()}`, kind: 'status', label: String(data.title).slice(0, 32), status: 'done' } } }],
            });
          }
        });
      };

      const reader = upstreamResp.body.getReader();
      const decoder = new TextDecoder('utf-8');
      let buf = '';
      let sawDone = false;
      try {
        while (!clientClosed) {
          const { done, value } = await reader.read();
          if (done) break;
          buf += decoder.decode(value, { stream: true });
          const lines = buf.split(/\r?\n/);
          buf = lines.pop() ?? '';
          for (const rawLine of lines) {
            const line = rawLine.trim();
            if (!line) continue;
            if (line.startsWith(':')) {
              if (!clientClosed && !res.destroyed && !res.writableEnded) {
                try { res.write(`${line}\n\n`); } catch {}
              }
              continue;
            }
            if (!line.startsWith('data:')) continue;
            const payload = line.slice(5).trim();
            if (!payload) continue;
            if (payload === '[DONE]') {
              sawDone = true;
              continue;
            }
            if (!boundRunId) {
              try {
                const parsed = JSON.parse(payload);
                if (typeof parsed?.id === 'string' && parsed.id) {
                  bindRun(parsed.id);
                }
              } catch {}
            }
            if (!clientClosed && !res.destroyed && !res.writableEnded) {
              try { res.write(`data: ${payload}\n\n`); } catch {}
            }
          }
        }
      } catch (err) {
        if (!clientClosed) {
          writeSseObj({ error: { message: err?.message || 'stream interrupted' } });
        }
      } finally {
        if (chatPingTimer) {
          clearInterval(chatPingTimer);
          chatPingTimer = null;
        }
        if (unsubRun) unsubRun();
        try { reader.cancel().catch(() => {}); } catch {}
        if (!clientClosed && !res.destroyed && !res.writableEnded) {
          try {
            if (sawDone || !upstreamCtrl.signal.aborted) {
              res.write('data: [DONE]\n\n');
            }
            res.end();
          } catch {}
        }
      }
      return;
    }

    // Universal Link Reader
    if (req.method === 'POST' && pathname === '/api/links/resolve') {
      const body = await readJsonBody(req);
      const rawUrls = Array.isArray(body.urls) ? body.urls : [];
      const urls = rawUrls
        .map((u) => String(u || '').trim())
        .filter((u) => /^https?:\/\//i.test(u))
        .slice(0, 3);
      if (urls.length === 0) {
        sendJson(res, 200, { ok: true, items: [] });
        return;
      }
      const items = await Promise.all(urls.map((u) => resolveSingleLink(u)));
      sendJson(res, 200, { ok: true, items });
      return;
    }

    // Amap (高德地图) Official Web Service Endpoints
    if (req.method === 'POST' && pathname === '/api/amap/test') {
      const body = await readJsonBody(req);
      const cfg = await getAmapConfig();
      const apiKey = String(body.apiKey !== undefined ? body.apiKey : cfg.apiKey).trim();
      if (!apiKey) {
        sendJson(res, 200, { ok: false, message: '请先填写高德 Web 服务 Key' });
        return;
      }
      try {
        const data = await amapGet('/v3/config/district', { keywords: '北京', subdistrict: '0' }, apiKey);
        if (data.status === '1') {
          sendJson(res, 200, { ok: true, message: '高德 Web 服务 Key 验证通过' });
        } else {
          sendJson(res, 200, { ok: false, message: translateAmapError(data.infocode, data.info) });
        }
      } catch (err) {
        sendJson(res, 200, { ok: false, message: err?.message || '连接高德失败' });
      }
      return;
    }

    if (req.method === 'POST' && pathname === '/api/context/location') {
      const body = await readJsonBody(req);
      const norm = normalizeIncomingLocation(body);
      if (!norm) {
        sendJson(res, 400, { error: 'invalid coordinates' });
        return;
      }
      const cfg = await getAmapConfig();
      let enriched = norm;
      if (cfg.enabled && cfg.apiKey) {
        try {
          const regeo = await amapRegeo(norm.lng, norm.lat, cfg.apiKey);
          enriched = { ...norm, ...regeo };
        } catch {}
      }
      const saved = await saveLocationContext(enriched);
      sendJson(res, 200, { ok: true, location: saved });
      return;
    }

    if (req.method === 'POST' && pathname === '/api/amap/regeo') {
      const body = await readJsonBody(req);
      const norm = normalizeIncomingLocation(body);
      if (!norm) {
        sendJson(res, 400, { ok: false, error: '坐标无效' });
        return;
      }
      const cfg = await getAmapConfig();
      if (!cfg.apiKey) {
        await saveLocationContext(norm);
        sendJson(res, 200, { ok: true, configured: false, location: norm });
        return;
      }
      const regeo = await amapRegeo(norm.lng, norm.lat, cfg.apiKey);
      const saved = await saveLocationContext({ ...norm, ...regeo });
      sendJson(res, 200, { ok: true, configured: true, location: saved });
      return;
    }

    if (req.method === 'POST' && pathname === '/api/amap/plan') {
      const body = await readJsonBody(req);
      const cfg = await getAmapConfig();
      if (!cfg.enabled || !cfg.apiKey) {
        sendJson(res, 200, { ok: false, configured: false, error: '未配置高德 Web 服务 Key' });
        return;
      }
      const originCoords = normalizeIncomingLocation(body.originCoords || body.location);
      const result = await amapPlanRoute({
        origin: String(body.origin || '').trim() || undefined,
        originCoords: originCoords ? { ...originCoords, name: body.originName } : undefined,
        destination: String(body.destination || '').trim(),
        city: String(body.city || cfg.defaultCity || '').trim(),
        modes: Array.isArray(body.modes) ? body.modes : undefined,
        apiKey: cfg.apiKey,
      });
      sendJson(res, 200, result);
      return;
    }

    if (req.method === 'POST' && pathname === '/api/amap/poi') {
      const body = await readJsonBody(req);
      const cfg = await getAmapConfig();
      if (!cfg.enabled || !cfg.apiKey) {
        sendJson(res, 200, { ok: false, configured: false, error: '未配置高德 Web 服务 Key' });
        return;
      }
      const loc = normalizeIncomingLocation(body.location);
      const result = await amapSearchPoi({
        keywords: String(body.keywords || '').trim(),
        location: loc || undefined,
        city: String(body.city || cfg.defaultCity || '').trim(),
        radius: Number(body.radius) || 3000,
        apiKey: cfg.apiKey,
      });
      sendJson(res, 200, result);
      return;
    }

    if (req.method === 'POST' && pathname === '/api/amap/weather') {
      const body = await readJsonBody(req);
      const cfg = await getAmapConfig();
      if (!cfg.enabled || !cfg.apiKey) {
        sendJson(res, 200, { ok: false, configured: false, error: '未配置高德 Web 服务 Key' });
        return;
      }
      const loc = normalizeIncomingLocation(body.location);
      const result = await amapWeather({
        city: String(body.city || cfg.defaultCity || '').trim(),
        location: loc || undefined,
        apiKey: cfg.apiKey,
      });
      sendJson(res, 200, result);
      return;
    }

    if (req.method === 'POST' && pathname === '/api/amap/auto') {
      const body = await readJsonBody(req);
      const result = await amapAutoResolve({
        text: String(body.text || ''),
        location: body.location,
        defaultCity: String(body.defaultCity || ''),
      });
      sendJson(res, 200, result);
      return;
    }

    // QWeather (和风天气)
    if (req.method === 'POST' && pathname === '/api/qweather/test') {
      const body = await readJsonBody(req);
      const c = await getConnectorById('qweather');
      const resTest = await testQWeather({
        apiKey: body.apiKey !== undefined ? body.apiKey : c?.config?.apiKey,
        apiHost: body.apiHost !== undefined ? body.apiHost : c?.config?.apiHost,
        curlFetchOnce,
      });
      sendJson(res, 200, resTest);
      return;
    }

    if (req.method === 'POST' && pathname === '/api/qweather/query') {
      const body = await readJsonBody(req);
      const c = await getConnectorById('qweather');
      const loc = normalizeIncomingLocation(body.location);
      const result = await queryQWeather({
        apiKey: c?.config?.apiKey || '',
        apiHost: c?.config?.apiHost || '',
        city: String(body.city || c?.config?.defaultCity || '').trim(),
        location: loc || null,
        curlFetchOnce,
      });
      sendJson(res, 200, result);
      return;
    }

    // Feishu (飞书)
    if (req.method === 'POST' && pathname === '/api/feishu/test') {
      const body = await readJsonBody(req);
      const c = await getConnectorById('feishu');
      const resTest = await testFeishu({
        appId: body.appId !== undefined ? body.appId : c?.config?.appId,
        appSecret: body.appSecret !== undefined ? body.appSecret : c?.config?.appSecret,
        webhookUrl: body.webhookUrl !== undefined ? body.webhookUrl : c?.config?.webhookUrl,
        curlFetchOnce,
      });
      sendJson(res, 200, resTest);
      return;
    }

    if (req.method === 'GET' && pathname === '/api/feishu/summary') {
      const c = await getConnectorById('feishu');
      const result = await getFeishuSummary({
        appId: c?.config?.appId || '',
        appSecret: c?.config?.appSecret || '',
        calendarId: c?.config?.calendarId || 'primary',
        curlFetchOnce,
      });
      sendJson(res, 200, result);
      return;
    }

    if (req.method === 'POST' && pathname === '/api/feishu/webhook') {
      const body = await readJsonBody(req);
      const c = await getConnectorById('feishu');
      const result = await sendFeishuWebhook({
        webhookUrl: body.webhookUrl || c?.config?.webhookUrl || '',
        title: String(body.title || ''),
        text: String(body.text || ''),
        curlFetchOnce,
      });
      sendJson(res, 200, result);
      return;
    }

    // Express Tracking (快递100 / 菜鸟 / 丰巢 / 顺丰)
    if (req.method === 'POST' && pathname === '/api/express/test') {
      const body = await readJsonBody(req);
      const c = await getConnectorById('express-track');
      const resTest = await testExpress({
        key: body.key !== undefined ? body.key : c?.config?.key,
        customer: body.customer !== undefined ? body.customer : c?.config?.customer,
      });
      sendJson(res, 200, resTest);
      return;
    }

    if (req.method === 'GET' && pathname === '/api/express/list') {
      sendJson(res, 200, { ok: true, items: await listShipments() });
      return;
    }

    if (req.method === 'POST' && pathname === '/api/express/add') {
      const body = await readJsonBody(req);
      const { item, created } = await upsertShipment({
        trackingNo: body.trackingNo,
        pickupCode: body.pickupCode,
        carrierCode: body.carrierCode,
        carrierName: body.carrierName,
        station: body.station,
        deadline: body.deadline,
        label: body.label,
        kind: body.kind,
        note: body.note,
        latestTrace: body.latestTrace,
        status: body.status,
        statusLabel: body.statusLabel,
        source: body.source || 'manual',
      });
      // Immediately try querying Kuaidi100 if configured
      const c = await getConnectorById('express-track');
      if (
        c &&
        c.access !== 'off' &&
        c.config?.key &&
        c.config?.customer &&
        !item.trackingNo.startsWith('PICKUP-') &&
        !item.trackingNo.startsWith('MANUAL-')
      ) {
        const resQ = await queryKuaidi100({
          key: c.config.key,
          customer: c.config.customer,
          trackingNo: item.trackingNo,
          carrier: item.carrierCode,
          phone: body.phone || c.config.phoneTail || '',
        }).catch(() => null);
        if (resQ?.ok) {
          const updated = await upsertShipment({
            ...item,
            status: resQ.status,
            statusLabel: resQ.statusLabel,
            latestTrace: resQ.latestTrace,
            latestTime: resQ.latestTime,
            traces: resQ.traces,
          });
          sendJson(res, 200, { ok: true, created, item: updated.item });
          return;
        }
      }
      sendJson(res, 200, { ok: true, created, item });
      return;
    }

    if (req.method === 'POST' && pathname === '/api/express/refresh') {
      const result = await refreshAllShipments({ notify: true });
      sendJson(res, 200, result);
      return;
    }

    if (req.method === 'POST' && pathname === '/api/express/delete') {
      const body = await readJsonBody(req);
      const items = await deleteShipment(body.id || body.trackingNo);
      sendJson(res, 200, { ok: true, items });
      return;
    }

    if (req.method === 'POST' && pathname === '/api/express/collect') {
      const body = await readJsonBody(req);
      const result = await markPickupCollected({
        code: body.code,
        trackingNo: body.trackingNo,
        eventId: body.eventId,
        reminderId: body.reminderId,
      });
      sendJson(res, 200, { ok: true, ...result });
      return;
    }

    // GitHub
    if (req.method === 'POST' && pathname === '/api/github/test') {
      const body = await readJsonBody(req);
      const c = await getConnectorById('github');
      const resTest = await testGitHub({
        token: body.token !== undefined ? body.token : c?.config?.token,
        repos: body.repos !== undefined ? body.repos : c?.config?.repos,
        fetchUrlSmart,
      });
      sendJson(res, 200, resTest);
      return;
    }

    if (req.method === 'GET' && pathname === '/api/github/digest') {
      const c = await getConnectorById('github');
      const result = await fetchGitHubDigest({
        token: c?.config?.token || '',
        repos: c?.config?.repos || '',
        fetchUrlSmart,
      });
      sendJson(res, 200, result);
      return;
    }

    // RSS / RSSHub
    if (req.method === 'POST' && pathname === '/api/rss/test') {
      const body = await readJsonBody(req);
      const c = await getConnectorById('rss');
      const resTest = await testRss({
        urls: body.urls !== undefined ? body.urls : c?.config?.urls,
        fetchUrlSmart,
      });
      sendJson(res, 200, resTest);
      return;
    }

    if (req.method === 'GET' && pathname === '/api/rss/digest') {
      const c = await getConnectorById('rss');
      const result = await fetchRssDigest({
        urls: c?.config?.urls || '',
        maxPerFeed: Number(c?.config?.maxPerFeed) || 3,
        fetchUrlSmart,
      });
      sendJson(res, 200, result);
      return;
    }

    // Steam
    if (req.method === 'POST' && pathname === '/api/steam/test') {
      const body = await readJsonBody(req);
      const c = await getConnectorById('steam');
      const resTest = await testSteam({
        apiKey: body.apiKey !== undefined ? body.apiKey : c?.config?.apiKey,
        steamId: body.steamId !== undefined ? body.steamId : c?.config?.steamId,
        watchAppIds: body.watchAppIds !== undefined ? body.watchAppIds : c?.config?.watchAppIds,
        fetchUrlSmart,
      });
      sendJson(res, 200, resTest);
      return;
    }

    if (req.method === 'GET' && pathname === '/api/steam/digest') {
      const c = await getConnectorById('steam');
      const result = await fetchSteamDigest({
        apiKey: c?.config?.apiKey || '',
        steamId: c?.config?.steamId || '',
        watchAppIds: c?.config?.watchAppIds || '',
        fetchUrlSmart,
      });
      sendJson(res, 200, result);
      return;
    }

    // On-demand Multi-Connector Live Context for Chat
    if (req.method === 'POST' && pathname === '/api/connectors/context') {
      const body = await readJsonBody(req);
      const text = String(body.text || '');
      const loc = normalizeIncomingLocation(body.location);
      const wanted = [];
      if (/天气|下雨|降雨|气温|空气|PM2\.?5|穿衣|冷不冷|热不热/i.test(text)) wanted.push('qweather');
      if (/飞书|feishu|lark|工作日程|公司日程|飞书任务/i.test(text)) wanted.push('feishu');
      if (/快递|物流|单号|包裹|发货|派送|驿站|顺丰|菜鸟|丰巢/i.test(text)) wanted.push('express');
      if (/github|\bpr\b|pull request|\bci\b|actions|workflow|仓库|issue/i.test(text)) wanted.push('github');
      if (/rss|rsshub|订阅|公众号|更新|博客|论文/i.test(text)) wanted.push('rss');
      if (/steam|打折|特惠|愿望单|史低|游戏价/i.test(text)) wanted.push('steam');
      const sections = wanted.length > 0
        ? await fetchConnectorSections(wanted, { location: loc })
        : [];
      sendJson(res, 200, { ok: true, sections });
      return;
    }

    if (req.method === 'PUT' && pathname === '/api/connectors') {
      const body = await readJsonBody(req);
      if (!Array.isArray(body.items)) {
        sendJson(res, 400, { error: 'items array required' });
        return;
      }
      const allowedAccess = new Set(['off', 'read', 'approve', 'auto']);
      const items = body.items.slice(0, 40).map((it) => {
        const cfg = sanitizeConnectorConfig(it.config);
        return {
          id: String(it.id || `conn-${Date.now()}`).slice(0, 48),
          name: String(it.name || '连接器').slice(0, 60),
          category: String(it.category || '其他').slice(0, 24),
          access: allowedAccess.has(it.access) ? it.access : 'approve',
          account: String(it.account || '').slice(0, 120),
          note: String(it.note || '').slice(0, 200),
          ...(cfg ? { config: cfg } : {}),
        };
      });
      await writeJsonAtomic(CONNECTORS_PATH, { items });
      const mcpSync = await syncMcpServersToOpenClaw(items);
      broadcastSse('connectors.changed', { count: items.length, at: Date.now() });
      sendJson(res, 200, { ok: true, items, mcpSync });
      return;
    }

    // Managed Personal BYOK MCP Connectors
    if (req.method === 'GET' && pathname === '/api/mcp/status') {
      const items = await getConnectors();
      const { activeList } = buildManagedMcpServers(items);
      sendJson(res, 200, { ok: true, active: activeList });
      return;
    }

    if (req.method === 'POST' && pathname === '/api/mcp/test') {
      const body = await readJsonBody(req);
      const connectorId = String(body.connectorId || '').trim();
      const allConnectors = await getConnectors();
      const existing = allConnectors.find((c) => c.id === connectorId);
      const config =
        body.config && typeof body.config === 'object'
          ? { ...(existing?.config || {}), ...sanitizeConnectorConfig(body.config) }
          : existing?.config || {};
      const result = await testMcpConnector({ connectorId, config, allConnectors });
      sendJson(res, 200, result);
      return;
    }

    if (req.method === 'POST' && pathname === '/api/mcp/sync') {
      const items = await getConnectors();
      const mcpSync = await syncMcpServersToOpenClaw(items);
      sendJson(res, 200, mcpSync);
      return;
    }

    // Phone Agent (Android Accessibility GUI Order Assistant)
    if (req.method === 'POST' && pathname === '/api/phone-agent/step') {
      const body = await readJsonBody(req, MAX_UPLOAD_BODY_BYTES);
      const modelOverride = String(req.headers['x-openclaw-model'] || '').trim();
      const result = await decideNextPhoneStep(body, { modelOverride });
      sendJson(res, 200, result);
      return;
    }

    if (req.method === 'POST' && pathname === '/api/phone-agent/event') {
      const body = await readJsonBody(req);
      const session = recordPhoneAgentEvent(body);
      sendJson(res, 200, { ok: true, session });
      return;
    }

    if (req.method === 'GET' && pathname === '/api/phone-agent/sessions') {
      sendJson(res, 200, { ok: true, sessions: listPhoneAgentSessions() });
      return;
    }

    sendJson(res, 404, { error: 'not found' });
  } catch (err) {
    const isTimeout = Boolean(err?.killed || err?.code === 'ETIMEDOUT' || /timeout|timed out/i.test(String(err?.message || '')));
    const status = Number.isInteger(err?.status) ? err.status : (err instanceof SyntaxError ? 400 : isTimeout ? 504 : 500);
    const message = isTimeout ? '云端操作超时，请稍后重试' : (err?.message || '服务器内部错误');
    console.error(`[cca-hub] ${req.method} ${pathname} -> ${status}: ${err?.message || err}`);
    sendJson(res, status, { error: message });
  }
}
