
import fs from 'node:fs/promises';
import { OPENCLAW_BIN, OPENCLAW_CONFIG, OPENCLAW_URL } from './config.mjs';
import { execFileAsync, getAuthToken } from './utils.mjs';

const runListeners = new Map();
const recentRunEvents = new Map();
const RECENT_RUN_TTL_MS = 10_000;
let ocWs = null;
let ocWsConnected = false;
let ocWsConnecting = false;
let ocWsBackoffMs = 2000;
let ocWsRetryTimer = null;

export function pruneRecentRunEvents() {
  const cutoff = Date.now() - RECENT_RUN_TTL_MS;
  for (const [rid, entry] of recentRunEvents) {
    if (entry.ts < cutoff) recentRunEvents.delete(rid);
  }
}

function recordAndDispatchRunEvent(runId, payload) {
  if (!runId || typeof runId !== 'string') return;
  let entry = recentRunEvents.get(runId);
  if (!entry) {
    entry = { ts: Date.now(), events: [] };
    recentRunEvents.set(runId, entry);
  }
  entry.ts = Date.now();
  entry.events.push(payload);
  if (entry.events.length > 80) entry.events.shift();

  const listeners = runListeners.get(runId);
  if (listeners) {
    for (const fn of listeners) {
      try {
        fn(payload);
      } catch {}
    }
  }
}

export function subscribeRunEvents(runId, handler) {
  let set = runListeners.get(runId);
  if (!set) {
    set = new Set();
    runListeners.set(runId, set);
  }
  set.add(handler);
  const buffered = recentRunEvents.get(runId);
  if (buffered && buffered.events.length > 0) {
    for (const ev of buffered.events) {
      try {
        handler(ev);
      } catch {}
    }
  }
  return () => {
    const cur = runListeners.get(runId);
    if (!cur) return;
    cur.delete(handler);
    if (cur.size === 0) runListeners.delete(runId);
  };
}

function scheduleOpenClawWsReconnect() {
  if (ocWsRetryTimer) return;
  const delay = ocWsBackoffMs;
  ocWsBackoffMs = Math.min(ocWsBackoffMs * 1.6, 15_000);
  ocWsRetryTimer = setTimeout(() => {
    ocWsRetryTimer = null;
    ensureOpenClawWs().catch(() => {});
  }, delay);
  if (typeof ocWsRetryTimer.unref === 'function') ocWsRetryTimer.unref();
}

export async function ensureOpenClawWs() {
  if (typeof WebSocket !== 'function') return false;
  if (ocWsConnected && ocWs && ocWs.readyState === WebSocket.OPEN) return true;
  if (ocWsConnecting) return false;
  const token = await getAuthToken();
  if (!token) return false;

  const wsUrl = OPENCLAW_URL.replace(/^http/i, 'ws');
  ocWsConnecting = true;
  try {
    const ws = new WebSocket(wsUrl);
    ocWs = ws;

    ws.addEventListener('message', (ev) => {
      try {
        const msg = JSON.parse(String(ev.data));
        if (msg.type === 'event' && msg.event === 'connect.challenge') {
          ws.send(JSON.stringify({
            type: 'req',
            id: 'hub-connect',
            method: 'connect',
            params: {
              minProtocol: 3,
              maxProtocol: 4,
              client: { id: 'gateway-client', version: '1.0.0', platform: 'linux', mode: 'backend' },
              role: 'operator',
              scopes: ['operator.read', 'operator.write', 'operator.admin'],
              caps: ['tool-events'],
              auth: { token },
            },
          }));
        } else if (msg.type === 'res' && msg.id === 'hub-connect') {
          ocWsConnecting = false;
          if (msg.ok) {
            ocWsConnected = true;
            ocWsBackoffMs = 2000;
            try {
              ws.send(JSON.stringify({ type: 'req', id: 'hub-sub', method: 'sessions.subscribe', params: {} }));
            } catch {}
          } else {
            try { ws.close(); } catch {}
          }
        } else if (msg.type === 'event' && msg.event === 'agent') {
          const payload = msg.payload;
          if (payload && typeof payload.runId === 'string') {
            recordAndDispatchRunEvent(payload.runId, payload);
          }
        }
      } catch {}
    });

    const onEnd = () => {
      if (ocWs === ws) {
        ocWs = null;
        ocWsConnected = false;
        ocWsConnecting = false;
      }
      scheduleOpenClawWsReconnect();
    };
    ws.addEventListener('close', onEnd);
    ws.addEventListener('error', onEnd);
  } catch {
    ocWsConnecting = false;
    ocWsConnected = false;
    scheduleOpenClawWsReconnect();
    return false;
  }
  return ocWsConnected;
}

export async function callOpenClaw(prompt, userKey, timeoutMs = 300_000) {
  const token = await getAuthToken();
  const resp = await fetch(`${OPENCLAW_URL}/v1/chat/completions`, {
    method: 'POST',
    signal: AbortSignal.timeout(timeoutMs),
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify({
      model: 'openclaw',
      stream: false,
      user: userKey,
      messages: [{ role: 'user', content: prompt }],
    }),
  });
  const text = await resp.text();
  if (!resp.ok) {
    throw new Error(`OpenClaw HTTP ${resp.status}: ${text.slice(0, 180)}`);
  }
  try {
    const parsed = JSON.parse(text);
    return String(parsed?.choices?.[0]?.message?.content || '').trim();
  } catch {
    return text.trim();
  }
}

export async function runOpenClawCli(args, timeoutMs = 20_000) {
  const { stdout, stderr } = await execFileAsync(OPENCLAW_BIN, args, {
    timeout: timeoutMs,
    maxBuffer: 2 * 1024 * 1024,
    env: {
      ...process.env,
      OPENCLAW_CONFIG_PATH: OPENCLAW_CONFIG,
      PATH: process.env.PATH || '/usr/local/bin:/usr/bin:/bin',
    },
  });
  return { stdout: String(stdout || '').trim(), stderr: String(stderr || '').trim() };
}

export const MODEL_REF_RE = /^[a-z0-9._-]+\/[a-z0-9._:/-]+$/i;

export async function readConfiguredModels() {
  const raw = await fs.readFile(OPENCLAW_CONFIG, 'utf8');
  const cfg = JSON.parse(raw);
  const modelDef = cfg?.agents?.defaults?.model || {};
  const primary = typeof modelDef === 'string' ? modelDef : String(modelDef.primary || '').trim();
  const fallbacks = Array.isArray(modelDef.fallbacks)
    ? modelDef.fallbacks.map((x) => String(x || '').trim()).filter(Boolean)
    : [];
  const providers = cfg?.models?.providers || {};
  const models = [];
  const seen = new Set();

  for (const [providerKey, providerCfg] of Object.entries(providers)) {
    const providerName = String(providerCfg?.name || providerKey).trim();
    const list = Array.isArray(providerCfg?.models) ? providerCfg.models : [];
    for (const m of list) {
      const id = String(m?.id || '').trim();
      if (!id) continue;
      const ref = `${providerKey}/${id}`;
      if (seen.has(ref)) continue;
      seen.add(ref);
      models.push({
        ref,
        id,
        name: String(m?.name || id).trim(),
        provider: providerKey,
        providerName,
        reasoning: Boolean(m?.reasoning),
      });
    }
  }

  for (const ref of [primary, ...fallbacks]) {
    if (!ref || seen.has(ref) || !ref.includes('/')) continue;
    const idx = ref.indexOf('/');
    const provider = ref.slice(0, idx);
    const id = ref.slice(idx + 1);
    seen.add(ref);
    models.push({
      ref,
      id,
      name: id,
      provider,
      providerName: provider,
      reasoning: false,
    });
  }

  return { primary, fallbacks, models };
}
