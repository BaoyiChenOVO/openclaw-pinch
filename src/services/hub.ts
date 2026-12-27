import { isNativeAndroid } from '../bridge/ccaBridge';
import type {
  AmapAutoResult,
  BriefingConfig,
  BriefingItem,
  CalendarEventItem,
  CapturedEvent,
  CloudConnectorItem,
  ConnectorContextSection,
  EcosystemEvent,
  EcosystemSnapshot,
  HubFeedItem,
  HubStreamEvent,
  McpTestResult,
  MemoryFiles,
  CCAModelOption,
  CcaSettings,
  CcaTask,
  PhoneLocation,
  PlanItem,
  ProactiveCategory,
  ProactiveConfig,
  ProactiveReminder,
  ProactiveSceneId,
  ProactiveStatus,
  ReminderRepeat,
  RemoteAppUpdate,
  RemotePlugin,
  ResolvedLinkPreview,
  SentinelApproval,
  ShipmentItem,
  VmFrame,
  VmStatus,
} from '../types/cca';

type HubConn = Pick<CcaSettings, 'hubUrl' | 'token'>;

export function hubBase(settings: Pick<CcaSettings, 'hubUrl'>): string {
  if (isNativeAndroid) {
    return (settings.hubUrl || '').trim().replace(/\/+$/, '');
  }
  return '/api/hub';
}

async function hubFetch<T>(
  settings: HubConn,
  path: string,
  init: RequestInit = {}
): Promise<T> {
  const base = hubBase(settings);
  if (!base) throw new Error('未配置 CCA Hub 地址');
  const headers: Record<string, string> = {
    ...(init.body ? { 'Content-Type': 'application/json' } : {}),
    ...(settings.token.trim() ? { Authorization: `Bearer ${settings.token.trim()}` } : {}),
    ...(init.headers as Record<string, string> | undefined),
  };
  const resp = await fetch(`${base}${path}`, {
    ...init,
    headers,
  });
  if (!resp.ok) {
    const text = await resp.text().catch(() => '');
    throw new Error(`HTTP ${resp.status} ${text.slice(0, 120)}`.trim());
  }
  return (await resp.json()) as T;
}

export async function hubHealth(settings: HubConn): Promise<{
  ok: boolean;
  pluginCount: number;
  pendingInbox: number;
  runningTasks: number;
  pendingApprovals: number;
  vmRunning: boolean;
  message: string;
}> {
  try {
    const data = await hubFetch<{
      ok: boolean;
      pluginCount: number;
      pendingInbox: number;
      runningTasks?: number;
      pendingApprovals?: number;
      vmRunning?: boolean;
    }>(settings, '/api/health');
    return {
      ok: Boolean(data.ok),
      pluginCount: data.pluginCount ?? 0,
      pendingInbox: data.pendingInbox ?? 0,
      runningTasks: data.runningTasks ?? 0,
      pendingApprovals: data.pendingApprovals ?? 0,
      vmRunning: Boolean(data.vmRunning),
      message: `已连接（${data.pluginCount ?? 0} 插件 · ${data.runningTasks ?? 0} 任务 · ${data.pendingApprovals ?? 0} 待审）`,
    };
  } catch (err) {
    return {
      ok: false,
      pluginCount: 0,
      pendingInbox: 0,
      runningTasks: 0,
      pendingApprovals: 0,
      vmRunning: false,
      message: err instanceof Error ? err.message : '无法连接 CCA Hub',
    };
  }
}

// Plugins
export async function fetchPlugins(settings: HubConn): Promise<{
  plugins: RemotePlugin[];
  errors: Array<{ id: string; error: string }>;
}> {
  return hubFetch(settings, '/api/plugins');
}

export async function deleteRemotePlugin(settings: HubConn, id: string): Promise<void> {
  await hubFetch(settings, `/api/plugins/${encodeURIComponent(id)}`, { method: 'DELETE' });
}

export async function fetchPluginData(
  settings: HubConn,
  id: string
): Promise<{ data: Record<string, unknown>; updatedAt: number }> {
  return hubFetch(settings, `/api/plugins/${encodeURIComponent(id)}/data`);
}

export type SavePluginDataPayload =
  | { key: string; value?: unknown; remove?: boolean }
  | { key: string; appendItem: unknown; dedupeKey?: string; maxItems?: number }
  | { data: Record<string, unknown> };

export async function savePluginData(
  settings: HubConn,
  id: string,
  payload: SavePluginDataPayload
): Promise<{ ok: boolean; data: Record<string, unknown>; updatedAt: number }> {
  return hubFetch(settings, `/api/plugins/${encodeURIComponent(id)}/data`, {
    method: 'PUT',
    body: JSON.stringify(payload),
  });
}

// Ecosystem Registry & Event Bus
export async function fetchEcosystem(settings: HubConn): Promise<EcosystemSnapshot> {
  return hubFetch(settings, '/api/ecosystem');
}

export async function emitEcosystemEvent(
  settings: HubConn,
  payload: {
    topic: string;
    sourcePluginId?: string;
    payload?: unknown;
    notifyAssistant?: boolean;
  }
): Promise<{ ok: boolean; event: EcosystemEvent; queued: boolean }> {
  return hubFetch(settings, '/api/ecosystem/events', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export function connectHubStream(
  settings: HubConn,
  onEvent: (ev: HubStreamEvent) => void,
  onStatus?: (connected: boolean) => void
): () => void {
  let closed = false;
  let controller: AbortController | null = null;
  let retryTimer: number | null = null;
  let backoffIdx = 0;
  const delays = [1500, 3000, 6000, 15000];

  const clearRetry = () => {
    if (retryTimer !== null) {
      window.clearTimeout(retryTimer);
      retryTimer = null;
    }
  };

  const scheduleReconnect = () => {
    if (closed) return;
    clearRetry();
    const delay = delays[Math.min(backoffIdx, delays.length - 1)];
    backoffIdx = Math.min(backoffIdx + 1, delays.length - 1);
    retryTimer = window.setTimeout(() => {
      retryTimer = null;
      if (!closed) void open();
    }, delay);
  };

  const dispatchBlock = (rawBlock: string) => {
    const lines = rawBlock.split(/\r?\n/);
    let eventName = 'message';
    const dataLines: string[] = [];
    for (const line of lines) {
      if (!line || line.startsWith(':')) continue;
      if (line.startsWith('event:')) {
        eventName = line.slice(6).trim() || 'message';
      } else if (line.startsWith('data:')) {
        dataLines.push(line.slice(5).trimStart());
      }
    }
    if (dataLines.length === 0) return;
    const rawData = dataLines.join('\n');
    let parsed: unknown = rawData;
    try {
      parsed = JSON.parse(rawData);
    } catch {
      // Keep raw string
    }
    onEvent({ event: eventName, data: parsed });
  };

  const open = async () => {
    if (closed) return;
    const base = hubBase(settings);
    const token = settings.token.trim();
    if (!base || !token) {
      onStatus?.(false);
      return;
    }
    controller?.abort();
    const ctrl = new AbortController();
    controller = ctrl;
    try {
      const resp = await fetch(`${base}/api/stream`, {
        method: 'GET',
        headers: {
          Accept: 'text/event-stream',
          Authorization: `Bearer ${token}`,
        },
        cache: 'no-store',
        signal: ctrl.signal,
      });
      if (!resp.ok || !resp.body) {
        onStatus?.(false);
        scheduleReconnect();
        return;
      }
      backoffIdx = 0;
      onStatus?.(true);
      const reader = resp.body.getReader();
      const decoder = new TextDecoder();
      let buf = '';
      while (!closed && !ctrl.signal.aborted) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true }).replace(/\r\n/g, '\n');
        let sepIdx = buf.indexOf('\n\n');
        while (sepIdx !== -1) {
          const block = buf.slice(0, sepIdx);
          buf = buf.slice(sepIdx + 2);
          if (block.trim()) dispatchBlock(block);
          sepIdx = buf.indexOf('\n\n');
        }
      }
      onStatus?.(false);
      if (!closed && !ctrl.signal.aborted) scheduleReconnect();
    } catch {
      onStatus?.(false);
      if (!closed && controller === ctrl) scheduleReconnect();
    }
  };

  const onVis = () => {
    if (closed) return;
    if (document.visibilityState === 'visible') {
      clearRetry();
      if (!controller || controller.signal.aborted) {
        backoffIdx = 0;
        void open();
      }
    }
  };
  document.addEventListener('visibilitychange', onVis);
  void open();

  return () => {
    closed = true;
    clearRetry();
    document.removeEventListener('visibilitychange', onVis);
    controller?.abort();
    controller = null;
    onStatus?.(false);
  };
}

// Inbox & Events
export async function fetchInbox(settings: HubConn): Promise<{ items: HubFeedItem[] }> {
  return hubFetch(settings, '/api/inbox');
}

export async function ackInbox(settings: HubConn, id: string): Promise<void> {
  await hubFetch(settings, `/api/inbox/${encodeURIComponent(id)}/ack`, { method: 'POST' });
}

export async function postPhoneEvent(
  settings: HubConn,
  event: CapturedEvent,
  process: boolean
): Promise<void> {
  await hubFetch(settings, '/api/events', {
    method: 'POST',
    body: JSON.stringify({ event, process }),
  });
}

export async function batchPostPhoneEvents(
  settings: HubConn,
  events: CapturedEvent[],
  backfill = true
): Promise<{ ok: boolean; added: number; skipped: number; processed: number }> {
  return hubFetch(settings, '/api/events/batch', {
    method: 'POST',
    body: JSON.stringify({ events, backfill }),
  });
}

// Calendar Context & Proactive Reminders
export async function syncCalendarContext(
  settings: HubConn,
  events: CalendarEventItem[]
): Promise<{ ok: boolean; count: number; updatedAt: number }> {
  return hubFetch(settings, '/api/context/calendar', {
    method: 'POST',
    body: JSON.stringify({ events }),
  });
}

export async function fetchReminders(
  settings: HubConn
): Promise<{ reminders: ProactiveReminder[] }> {
  return hubFetch(settings, '/api/reminders');
}

export async function createReminder(
  settings: HubConn,
  payload: {
    title: string;
    dueAt: string | number;
    leadMinutes?: number[];
    source?: ProactiveReminder['source'];
    category?: ProactiveCategory;
    repeat?: ReminderRepeat;
    note?: string;
    urgent?: boolean;
    deepLinkUrl?: string;
    deepLinkLabel?: string;
  }
): Promise<{ ok: boolean; item: ProactiveReminder; created: boolean }> {
  return hubFetch(settings, '/api/reminders', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function completeReminder(
  settings: HubConn,
  id: string,
  advance = true
): Promise<{ ok: boolean; item: ProactiveReminder; advanced?: boolean }> {
  return hubFetch(settings, `/api/reminders/${encodeURIComponent(id)}/done`, {
    method: 'POST',
    body: JSON.stringify({ advance }),
  });
}

export async function fetchProactiveConfig(
  settings: HubConn
): Promise<{ ok: boolean; config: ProactiveConfig; status: ProactiveStatus }> {
  return hubFetch(settings, '/api/proactive/config');
}

export async function saveProactiveConfig(
  settings: HubConn,
  patch: Partial<ProactiveConfig>
): Promise<{ ok: boolean; config: ProactiveConfig }> {
  return hubFetch(settings, '/api/proactive/config', {
    method: 'PUT',
    body: JSON.stringify(patch),
  });
}

export async function triggerProactiveScene(
  settings: HubConn,
  scene: ProactiveSceneId
): Promise<{ ok: boolean; triggered: boolean; item: HubFeedItem | null; message: string }> {
  return hubFetch(settings, '/api/proactive/trigger', {
    method: 'POST',
    body: JSON.stringify({ scene }),
  });
}

export async function markPickupCollectedHub(
  settings: HubConn,
  payload: { code?: string; trackingNo?: string; eventId?: string; reminderId?: string }
): Promise<{ ok: boolean; clearedShipments: number; clearedReminders: number }> {
  return hubFetch(settings, '/api/express/collect', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function deleteReminder(settings: HubConn, id: string): Promise<void> {
  await hubFetch(settings, `/api/reminders/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  });
}

// Plans (近期计划)
export async function fetchPlans(
  settings: HubConn
): Promise<{ ok: boolean; plans: PlanItem[] }> {
  return hubFetch(settings, '/api/plans');
}

export async function createPlan(
  settings: HubConn,
  payload: {
    title: string;
    timeframe?: string;
    note?: string;
    priority?: 'normal' | 'high';
    source?: 'chat' | 'manual';
  }
): Promise<{ ok: boolean; item: PlanItem; created: boolean }> {
  return hubFetch(settings, '/api/plans', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function togglePlan(
  settings: HubConn,
  id: string,
  status?: 'active' | 'done'
): Promise<{ ok: boolean; item: PlanItem }> {
  return hubFetch(settings, `/api/plans/${encodeURIComponent(id)}/toggle`, {
    method: 'POST',
    body: JSON.stringify(status ? { status } : {}),
  });
}

export async function completePlanByTitle(
  settings: HubConn,
  payload: { id?: string; title?: string }
): Promise<{ ok: boolean; item: PlanItem | null; matched: boolean }> {
  return hubFetch(settings, '/api/plans/complete', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function deletePlan(settings: HubConn, id: string): Promise<void> {
  await hubFetch(settings, `/api/plans/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  });
}

export async function extractChatReminders(
  settings: HubConn,
  userText: string,
  assistantText: string,
  opts?: { skipReminders?: boolean; skipPlans?: boolean; skipPickups?: boolean }
): Promise<{
  ok: boolean;
  added: ProactiveReminder[];
  addedPlans?: PlanItem[];
  addedShipments?: ShipmentItem[];
}> {
  return hubFetch(settings, '/api/proactive/extract', {
    method: 'POST',
    body: JSON.stringify({
      userText,
      assistantText,
      nowIso: new Date().toISOString(),
      ...(opts?.skipReminders ? { skipReminders: true } : {}),
      ...(opts?.skipPlans ? { skipPlans: true } : {}),
      ...(opts?.skipPickups ? { skipPickups: true } : {}),
    }),
  });
}

// Tasks / Missions
export async function fetchTasks(settings: HubConn): Promise<{ tasks: CcaTask[] }> {
  return hubFetch(settings, '/api/tasks');
}

export async function createTask(
  settings: HubConn,
  payload: { title?: string; goal: string; autoPush?: boolean }
): Promise<{ ok: boolean; task: CcaTask }> {
  return hubFetch(settings, '/api/tasks', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function cancelTask(settings: HubConn, id: string): Promise<{ ok: boolean; task: CcaTask }> {
  return hubFetch(settings, `/api/tasks/${encodeURIComponent(id)}/cancel`, { method: 'POST' });
}

export async function deleteTask(settings: HubConn, id: string): Promise<void> {
  await hubFetch(settings, `/api/tasks/${encodeURIComponent(id)}`, { method: 'DELETE' });
}

// Live VM / Browser
export async function fetchVmStatus(settings: HubConn): Promise<VmStatus> {
  return hubFetch(settings, '/api/vm/status');
}

export async function startVm(settings: HubConn, url?: string): Promise<VmStatus> {
  return hubFetch(settings, '/api/vm/start', {
    method: 'POST',
    body: JSON.stringify(url ? { url } : {}),
  });
}

export async function stopVm(settings: HubConn): Promise<VmStatus> {
  return hubFetch(settings, '/api/vm/stop', {
    method: 'POST',
  });
}

export async function navigateVm(settings: HubConn, url: string): Promise<VmStatus> {
  return hubFetch(settings, '/api/vm/navigate', {
    method: 'POST',
    body: JSON.stringify({ url }),
  });
}

export async function fetchVmFrame(
  settings: HubConn,
  tabId?: string | null,
  touch = false
): Promise<VmFrame> {
  const params = new URLSearchParams();
  if (tabId) params.set('tabId', tabId);
  if (touch) params.set('touch', '1');
  const q = params.toString() ? `?${params.toString()}` : '';
  return hubFetch(settings, `/api/vm/frame${q}`);
}

export async function clickVm(
  settings: HubConn,
  tabId: string | null,
  xRatio: number,
  yRatio: number,
  double = false
): Promise<{ ok: boolean; mode?: 'cdp' | 'dom'; focusedInput?: boolean }> {
  return hubFetch(settings, '/api/vm/click', {
    method: 'POST',
    body: JSON.stringify({ tabId: tabId || undefined, xRatio, yRatio, double: double || undefined }),
  });
}

export async function typeVm(
  settings: HubConn,
  tabId: string | null,
  text: string,
  opts?: { submit?: boolean; clear?: boolean }
): Promise<{ ok: boolean }> {
  return hubFetch(settings, '/api/vm/type', {
    method: 'POST',
    body: JSON.stringify({
      tabId: tabId || undefined,
      text,
      submit: Boolean(opts?.submit),
      clear: Boolean(opts?.clear),
    }),
  });
}

export async function pressVmKey(
  settings: HubConn,
  tabId: string | null,
  key: 'Enter' | 'Backspace' | 'Tab' | 'Escape' | 'Space' | 'ArrowUp' | 'ArrowDown' | 'ArrowLeft' | 'ArrowRight' | 'SelectAll' | 'Clear'
): Promise<{ ok: boolean }> {
  return hubFetch(settings, '/api/vm/key', {
    method: 'POST',
    body: JSON.stringify({ tabId: tabId || undefined, key }),
  });
}

export async function scrollVm(
  settings: HubConn,
  tabId: string | null,
  deltaY: number,
  opts?: { deltaX?: number; xRatio?: number; yRatio?: number }
): Promise<{ ok: boolean }> {
  return hubFetch(settings, '/api/vm/scroll', {
    method: 'POST',
    body: JSON.stringify({
      tabId: tabId || undefined,
      deltaY,
      deltaX: opts?.deltaX ?? 0,
      xRatio: opts?.xRatio,
      yRatio: opts?.yRatio,
    }),
  });
}

export async function vmTabAction(
  settings: HubConn,
  tabId: string | null,
  action: 'back' | 'forward' | 'reload' | 'closeTab'
): Promise<{ ok: boolean; status: VmStatus }> {
  return hubFetch(settings, '/api/vm/action', {
    method: 'POST',
    body: JSON.stringify({ tabId: tabId || undefined, action }),
  });
}

// Sentinel Approvals
export async function fetchApprovals(settings: HubConn): Promise<{
  pending: SentinelApproval[];
  history: SentinelApproval[];
}> {
  return hubFetch(settings, '/api/approvals');
}

export async function createApproval(
  settings: HubConn,
  payload: {
    actionType: string;
    title: string;
    summary: string;
    target?: string;
    details?: string;
    risk?: 'high' | 'medium';
  }
): Promise<{ ok: boolean; item: SentinelApproval }> {
  return hubFetch(settings, '/api/approvals', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function resolveApproval(
  settings: HubConn,
  id: string,
  decision: 'approved' | 'denied',
  scope: 'once' | 'session' = 'once'
): Promise<void> {
  await hubFetch(settings, `/api/approvals/${encodeURIComponent(id)}/resolve`, {
    method: 'POST',
    body: JSON.stringify({ decision, scope }),
  });
}

// Memory & Soul
export async function fetchMemory(settings: HubConn): Promise<{
  files: MemoryFiles;
  updatedAt: number;
}> {
  return hubFetch(settings, '/api/memory');
}

export async function saveMemoryFile(
  settings: HubConn,
  file: keyof MemoryFiles,
  content: string
): Promise<{ ok: boolean; updatedAt: number }> {
  return hubFetch(settings, '/api/memory', {
    method: 'PUT',
    body: JSON.stringify({ file, content }),
  });
}

// Briefings
export async function fetchBriefings(settings: HubConn): Promise<{
  config: BriefingConfig;
  latest: BriefingItem | null;
  running: boolean;
}> {
  return hubFetch(settings, '/api/briefings');
}

export async function saveBriefingConfig(
  settings: HubConn,
  config: Partial<BriefingConfig>
): Promise<{ ok: boolean; config: BriefingConfig }> {
  return hubFetch(settings, '/api/briefings/config', {
    method: 'PUT',
    body: JSON.stringify(config),
  });
}

export async function runBriefingNow(
  settings: HubConn,
  kind: 'morning' | 'evening' | 'manual' = 'manual',
  push = true
): Promise<{ ok: boolean; latest: BriefingItem | null }> {
  return hubFetch(settings, '/api/briefings/run', {
    method: 'POST',
    body: JSON.stringify({ kind, push }),
  });
}

// Cloud Connectors
export async function fetchConnectors(settings: HubConn): Promise<{ items: CloudConnectorItem[] }> {
  return hubFetch(settings, '/api/connectors');
}

// Models
export async function fetchModels(settings: HubConn): Promise<{
  primary: string;
  fallbacks: string[];
  models: CCAModelOption[];
}> {
  return hubFetch(settings, '/api/models');
}

export async function setDefaultModel(
  settings: HubConn,
  ref: string
): Promise<{ ok: boolean; primary: string }> {
  return hubFetch(settings, '/api/models/default', {
    method: 'PUT',
    body: JSON.stringify({ ref }),
  });
}

// App Self-Update
export async function fetchLatestApp(settings: HubConn): Promise<RemoteAppUpdate> {
  return hubFetch(settings, '/api/app/latest');
}

export async function saveConnectors(
  settings: HubConn,
  items: CloudConnectorItem[]
): Promise<{ ok: boolean; items: CloudConnectorItem[] }> {
  return hubFetch(settings, '/api/connectors', {
    method: 'PUT',
    body: JSON.stringify({ items }),
  });
}

// Amap (高德地图) Official Connector
export async function testAmapConnector(
  settings: HubConn,
  apiKey?: string
): Promise<{ ok: boolean; message: string }> {
  return hubFetch(settings, '/api/amap/test', {
    method: 'POST',
    body: JSON.stringify(apiKey !== undefined ? { apiKey } : {}),
  });
}

export async function autoResolveAmap(
  settings: HubConn,
  payload: { text: string; location?: PhoneLocation; defaultCity?: string }
): Promise<AmapAutoResult> {
  return hubFetch(settings, '/api/amap/auto', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function regeoLocation(
  settings: HubConn,
  loc: PhoneLocation
): Promise<{
  ok: boolean;
  configured?: boolean;
  location?: {
    lat: number;
    lng: number;
    formattedAddress?: string;
    city?: string;
    district?: string;
  };
  error?: string;
}> {
  return hubFetch(settings, '/api/amap/regeo', {
    method: 'POST',
    body: JSON.stringify(loc),
  });
}

export async function syncLocationContext(
  settings: HubConn,
  loc: PhoneLocation
): Promise<{ ok: boolean }> {
  return hubFetch(settings, '/api/context/location', {
    method: 'POST',
    body: JSON.stringify(loc),
  });
}

// QWeather (和风天气)
export async function testQWeather(
  settings: HubConn,
  payload: { apiKey?: string; apiHost?: string }
): Promise<{ ok: boolean; message: string }> {
  return hubFetch(settings, '/api/qweather/test', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function queryQWeather(
  settings: HubConn,
  payload: { city?: string; location?: PhoneLocation }
): Promise<{ ok: boolean; configured?: boolean; summaryText?: string; rainAlert?: boolean; error?: string }> {
  return hubFetch(settings, '/api/qweather/query', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

// Feishu (飞书)
export async function testFeishu(
  settings: HubConn,
  payload: { appId?: string; appSecret?: string; webhookUrl?: string }
): Promise<{ ok: boolean; message: string }> {
  return hubFetch(settings, '/api/feishu/test', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function fetchFeishuSummary(
  settings: HubConn
): Promise<{ ok: boolean; configured?: boolean; summaryText?: string; warning?: string }> {
  return hubFetch(settings, '/api/feishu/summary');
}

// Express Tracking (快递全链路)
export async function testExpress(
  settings: HubConn,
  payload: { key?: string; customer?: string }
): Promise<{ ok: boolean; message: string }> {
  return hubFetch(settings, '/api/express/test', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function fetchShipments(
  settings: HubConn
): Promise<{ ok: boolean; items: ShipmentItem[] }> {
  return hubFetch(settings, '/api/express/list');
}

export async function addShipment(
  settings: HubConn,
  payload: {
    trackingNo?: string;
    pickupCode?: string;
    label?: string;
    carrierCode?: string;
    carrierName?: string;
    station?: string;
    deadline?: string;
    kind?: 'parcel' | 'locker' | 'food' | 'shipment';
    note?: string;
    source?: 'chat' | 'manual';
    phone?: string;
  }
): Promise<{ ok: boolean; created?: boolean; item: ShipmentItem }> {
  return hubFetch(settings, '/api/express/add', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function refreshShipments(
  settings: HubConn
): Promise<{ ok: boolean; configured?: boolean; items: ShipmentItem[]; updated?: number }> {
  return hubFetch(settings, '/api/express/refresh', { method: 'POST' });
}

export async function deleteShipment(
  settings: HubConn,
  idOrTrackingNo: string
): Promise<{ ok: boolean; items: ShipmentItem[] }> {
  return hubFetch(settings, '/api/express/delete', {
    method: 'POST',
    body: JSON.stringify({ id: idOrTrackingNo }),
  });
}

// GitHub / RSS / Steam
export async function testGitHub(
  settings: HubConn,
  payload: { token?: string; repos?: string }
): Promise<{ ok: boolean; message: string }> {
  return hubFetch(settings, '/api/github/test', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function fetchGitHubDigest(
  settings: HubConn
): Promise<{ ok: boolean; summaryText?: string }> {
  return hubFetch(settings, '/api/github/digest');
}

export async function testRss(
  settings: HubConn,
  payload: { urls?: string }
): Promise<{ ok: boolean; message: string }> {
  return hubFetch(settings, '/api/rss/test', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function fetchRssDigest(
  settings: HubConn
): Promise<{ ok: boolean; summaryText?: string }> {
  return hubFetch(settings, '/api/rss/digest');
}

export async function testSteam(
  settings: HubConn,
  payload: { apiKey?: string; steamId?: string; watchAppIds?: string }
): Promise<{ ok: boolean; message: string }> {
  return hubFetch(settings, '/api/steam/test', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function fetchSteamDigest(
  settings: HubConn
): Promise<{ ok: boolean; summaryText?: string }> {
  return hubFetch(settings, '/api/steam/digest');
}

export async function fetchConnectorContext(
  settings: HubConn,
  payload: { text: string; location?: PhoneLocation }
): Promise<{ ok: boolean; sections: ConnectorContextSection[] }> {
  return hubFetch(settings, '/api/connectors/context', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

// Personal BYOK MCP Connectors
export async function testMcpConnector(
  settings: HubConn,
  payload: { connectorId: string; config?: Record<string, string> }
): Promise<McpTestResult> {
  return hubFetch(settings, '/api/mcp/test', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function syncMcpConnectors(
  settings: HubConn
): Promise<{ ok: boolean; changed?: boolean; skipped?: boolean; reason?: string; active?: Array<{ connectorId: string; serverName: string; label: string; transport: string }> }> {
  return hubFetch(settings, '/api/mcp/sync', {
    method: 'POST',
  });
}

// Universal Link Reader
export async function resolveLinks(
  settings: HubConn,
  urls: string[]
): Promise<{ ok: boolean; items: ResolvedLinkPreview[] }> {
  return hubFetch(settings, '/api/links/resolve', {
    method: 'POST',
    body: JSON.stringify({ urls: urls.slice(0, 3) }),
  });
}

// File & Image Uploads
export interface UploadedAttachmentItem {
  id: string;
  name: string;
  mimeType: string;
  size: number;
  kind: 'image' | 'file';
  workspacePath: string;
  previewPath: string;
  extractedText?: string;
}

export async function uploadAttachment(
  settings: HubConn,
  payload: { name: string; mimeType: string; dataBase64: string }
): Promise<{ ok: boolean; item: UploadedAttachmentItem }> {
  return hubFetch(settings, '/api/uploads', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export function buildUploadPreviewUrl(settings: HubConn, previewPath: string): string {
  const base = hubBase(settings);
  if (!base || !previewPath) return '';
  const token = settings.token.trim();
  const sep = previewPath.includes('?') ? '&' : '?';
  return token ? `${base}${previewPath}${sep}token=${encodeURIComponent(token)}` : `${base}${previewPath}`;
}
