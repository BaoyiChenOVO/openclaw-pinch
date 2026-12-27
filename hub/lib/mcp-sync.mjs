import { spawn } from 'node:child_process';
import { OPENCLAW_CONFIG } from './config.mjs';
import { runOpenClawCli } from './openclaw.mjs';
import { readJsonFile, writeJsonAtomic } from './utils.mjs';

export const MCP_SERVER_PREFIX = 'cca-';

export const MCP_CONNECTOR_SPECS = [
  {
    connectorId: 'amap-ride',
    serverName: 'cca-amap-ride',
    label: '高德打车',
    defaultUrl: 'https://mcp.amap.com/rest/amap_car/dev/mcp',
    authType: 'query_key',
    keyField: 'apiKey',
    allowAmapKeyReuse: true,
  },
  {
    connectorId: 'didi-ride',
    serverName: 'cca-didi-ride',
    label: '滴滴出行',
    defaultUrl: 'https://mcp.didichuxing.com/mcp-servers',
    authType: 'query_key',
    keyField: 'apiKey',
  },
  {
    connectorId: 'luckin-mcp',
    serverName: 'cca-luckin',
    label: '瑞幸咖啡',
    defaultUrl: 'https://gwmcp.lkcoffee.com/order/user/mcp',
    authType: 'bearer',
    keyField: 'token',
  },
  {
    connectorId: 'mcd-mcp',
    serverName: 'cca-mcd',
    label: '麦当劳中国',
    defaultUrl: 'https://mcp.mcd.cn',
    authType: 'bearer',
    keyField: 'token',
  },
  {
    connectorId: 'variflight-mcp',
    serverName: 'cca-variflight',
    label: '飞常准航班',
    defaultUrl: 'https://ai.variflight.com/servers/aviation/mcp',
    authType: 'x_api_key',
    keyField: 'apiKey',
  },
  {
    connectorId: 'train-12306',
    serverName: 'cca-12306',
    label: '12306 火车票',
    authType: 'stdio_or_http',
    command: 'npx',
    args: ['-y', '12306-mcp'],
  },
  {
    connectorId: 'fliggy-travel',
    serverName: 'cca-fliggy',
    label: '飞猪旅行',
    defaultUrl: 'https://flyai.open.fliggy.com/mcp',
    authType: 'bearer',
    keyField: 'apiKey',
  },
  {
    connectorId: 'express-track',
    serverName: 'cca-kuaidi100',
    label: '快递 100 MCP',
    defaultUrl: 'https://api.kuaidi100.com/mcp/streamable',
    authType: 'query_key',
    keyField: 'key',
    optionalToggleField: 'mcpEnabled',
  },
];

const SPEC_MAP = new Map(MCP_CONNECTOR_SPECS.map((s) => [s.connectorId, s]));

export function getMcpSpec(connectorId) {
  return SPEC_MAP.get(String(connectorId || '')) || null;
}

export function stripBearerPrefix(val) {
  return String(val || '')
    .trim()
    .replace(/^Bearer\s+/i, '')
    .trim();
}

function normalizeHttpUrl(raw) {
  const s = String(raw || '').trim();
  if (!s) return '';
  try {
    const u = new URL(s);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return '';
    return u.toString();
  } catch {
    return '';
  }
}

function buildQueryKeyUrl(baseUrl, apiKey) {
  const u = new URL(baseUrl);
  u.searchParams.set('key', apiKey);
  return u.toString();
}

function resolveCredential(spec, cfg, allConnectors) {
  const raw = String(cfg?.[spec.keyField] || '').trim();
  if (raw) {
    return spec.authType === 'bearer' ? stripBearerPrefix(raw) : raw;
  }
  if (spec.allowAmapKeyReuse && cfg?.reuseAmapKey !== 'false') {
    const list = Array.isArray(allConnectors) ? allConnectors : [];
    const amap = list.find((c) => c && c.id === 'amap');
    const amapKey = String(amap?.config?.apiKey || process.env.AMAP_WEB_KEY || '').trim();
    if (amapKey) return amapKey;
  }
  return '';
}

export function resolveMcpServerEntry(connector, allConnectors = []) {
  if (!connector || connector.access === 'off') return null;
  const spec = getMcpSpec(connector.id);
  if (!spec) return null;
  const cfg = connector.config && typeof connector.config === 'object' ? connector.config : {};

  if (spec.optionalToggleField && cfg[spec.optionalToggleField] === 'false') {
    return null;
  }

  const customUrlRaw = String(cfg.customUrl || '').trim();
  const customUrl = customUrlRaw ? normalizeHttpUrl(customUrlRaw) : '';

  if (spec.authType === 'stdio_or_http') {
    if (customUrlRaw) {
      if (!customUrl) return null;
      return {
        url: customUrl,
        transport: 'streamable-http',
      };
    }
    return {
      command: spec.command,
      args: [...spec.args],
    };
  }

  const credential = resolveCredential(spec, cfg, allConnectors);
  if (!credential) return null;

  const baseUrl = customUrlRaw ? customUrl : spec.defaultUrl;
  if (!baseUrl) return null;

  if (spec.authType === 'query_key') {
    return {
      url: buildQueryKeyUrl(baseUrl, credential),
      transport: 'streamable-http',
    };
  }

  if (spec.authType === 'x_api_key') {
    return {
      url: baseUrl,
      transport: 'streamable-http',
      headers: {
        'X-API-Key': credential,
      },
    };
  }

  if (spec.authType === 'bearer') {
    return {
      url: baseUrl,
      transport: 'streamable-http',
      headers: {
        Authorization: `Bearer ${credential}`,
      },
    };
  }

  return null;
}

export function buildManagedMcpServers(connectors) {
  const list = Array.isArray(connectors) ? connectors : [];
  const byId = new Map(list.map((c) => [c?.id, c]));
  const servers = {};
  const activeList = [];

  for (const spec of MCP_CONNECTOR_SPECS) {
    const conn = byId.get(spec.connectorId);
    const entry = resolveMcpServerEntry(conn, list);
    if (!entry) continue;
    servers[spec.serverName] = entry;
    activeList.push({
      connectorId: spec.connectorId,
      serverName: spec.serverName,
      label: spec.label,
      transport: entry.url ? 'streamable-http' : 'stdio',
    });
  }

  return { servers, activeList };
}

let syncQueue = Promise.resolve();

async function runSyncOnce(connectors) {
  const cfg = await readJsonFile(OPENCLAW_CONFIG, null);
  if (!cfg || typeof cfg !== 'object') {
    return { ok: false, skipped: true, reason: 'openclaw.json not found' };
  }

  const { servers: managedServers, activeList } = buildManagedMcpServers(connectors);
  const prevServers =
    cfg.mcp && typeof cfg.mcp === 'object' && cfg.mcp.servers && typeof cfg.mcp.servers === 'object'
      ? cfg.mcp.servers
      : {};

  const nextServers = {};
  for (const [key, val] of Object.entries(prevServers)) {
    if (!key.startsWith(MCP_SERVER_PREFIX)) {
      nextServers[key] = val;
    }
  }
  for (const [key, val] of Object.entries(managedServers)) {
    nextServers[key] = val;
  }

  const same = JSON.stringify(prevServers) === JSON.stringify(nextServers);
  if (same) {
    return { ok: true, changed: false, active: activeList };
  }

  const nextCfg = {
    ...cfg,
    mcp: {
      ...(cfg.mcp && typeof cfg.mcp === 'object' ? cfg.mcp : {}),
      servers: nextServers,
    },
  };
  await writeJsonAtomic(OPENCLAW_CONFIG, nextCfg);

  if (process.env.CCA_SKIP_OPENCLAW_RELOAD !== '1') {
    runOpenClawCli(['mcp', 'reload'], 12_000).catch(() => {});
  }

  return { ok: true, changed: true, active: activeList };
}

export function syncMcpServersToOpenClaw(connectors) {
  const run = syncQueue.then(
    () => runSyncOnce(connectors),
    () => runSyncOnce(connectors),
  );
  syncQueue = run.catch(() => {});
  return run;
}

function extractJsonRpcPayload(text, contentType = '') {
  const trimmed = String(text || '').trim();
  if (!trimmed) return null;

  const tryParse = (raw) => {
    try {
      return JSON.parse(raw);
    } catch {
      return null;
    }
  };

  if (contentType.includes('text/event-stream') || /^event:|^data:/m.test(trimmed)) {
    let lastObj = null;
    for (const line of trimmed.split(/\r?\n/)) {
      const l = line.trim();
      if (!l.startsWith('data:')) continue;
      const data = l.slice(5).trim();
      if (!data || data === '[DONE]') continue;
      const parsed = tryParse(data);
      if (parsed && typeof parsed === 'object') {
        lastObj = parsed;
        if (parsed.result !== undefined || parsed.error !== undefined) {
          return parsed;
        }
      }
    }
    return lastObj;
  }

  return tryParse(trimmed);
}

function formatMcpAuthError(connectorId, status, bodyText) {
  const raw = String(bodyText || '');
  if (connectorId === 'amap-ride' && (/10001|INVALID_USER_KEY/i.test(raw) || status === 401)) {
    return '高德 Key 无效或未开通打车 MCP 权限（10001），请确认填写的是本人「Web 服务」Key';
  }
  if (connectorId === 'didi-ride' && (/Missing KEY|invalid.*key|unauth/i.test(raw) || status === 401)) {
    return '滴滴 MCP Key 无效或缺失，请在 mcp.didichuxing.com 登录后重新激活并复制';
  }
  if (connectorId === 'variflight-mcp' && (status === 401 || /X-API-Key|Authentication required/i.test(raw))) {
    return '飞常准 API Key 无效或未生效（需在 ai.variflight.com/keys 创建）';
  }
  if (connectorId === 'luckin-mcp' && (status === 401 || /oauth token/i.test(raw))) {
    return '瑞幸 MCP Token 无效或已过期，请前往 open.lkcoffee.com/mcp 重新授权复制';
  }
  if (connectorId === 'mcd-mcp' && (status === 401 || status === 403)) {
    return '麦当劳 MCP Token 无效或已过期，请前往 open.mcd.cn/mcp 重新复制';
  }
  if (connectorId === 'fliggy-travel' && (status === 401 || /Invalid API key/i.test(raw))) {
    return '飞猪 FlyAI API Key 无效，请前往 flyai.open.fliggy.com 获取并确认未多复制空格';
  }
  if (status === 401 || status === 403 || /INVALID_USER_KEY|Missing KEY|Invalid API key|oauth token|Authentication required|Unauthorized/i.test(raw)) {
    return '授权 Key / Token 无效或已过期，请检查后重试';
  }
  return '';
}

function summarizeMcpSuccess(serverName, tools) {
  const names = tools.map((t) => String(t?.name || '')).filter(Boolean);
  const sample = names.slice(0, 4).join('、');
  if (names.length > 0) {
    return {
      ok: true,
      serverName,
      toolCount: names.length,
      tools: names.slice(0, 12),
      message: `连接成功，已发现 ${names.length} 个工具${sample ? `（${sample}${names.length > 4 ? '…' : ''}）` : ''}`,
    };
  }
  return {
    ok: true,
    serverName,
    toolCount: 0,
    tools: [],
    message: `MCP 握手成功${serverName ? `（${serverName}）` : ''}`,
  };
}

async function testStreamableHttpMcp(connectorId, entry) {
  const baseHeaders = {
    'Content-Type': 'application/json',
    Accept: 'application/json, text/event-stream',
    ...(entry.headers || {}),
  };

  let initResp;
  try {
    initResp = await fetch(entry.url, {
      method: 'POST',
      headers: baseHeaders,
      signal: AbortSignal.timeout(12_000),
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2025-03-26',
          capabilities: {},
          clientInfo: { name: 'cca-hub', version: '1.0.0' },
        },
      }),
    });
  } catch (err) {
    const msg = err?.name === 'TimeoutError' || /timeout|aborted/i.test(String(err?.message || ''))
      ? '连接 MCP 服务超时，请检查网络或地址'
      : `无法连接 MCP 服务：${err?.message || '网络错误'}`;
    return { ok: false, message: msg };
  }

  const initText = await initResp.text().catch(() => '');
  const authErr = formatMcpAuthError(connectorId, initResp.status, initText);
  if (authErr) {
    return { ok: false, message: authErr };
  }

  const initContentType = String(initResp.headers.get('content-type') || '');
  const initJson = extractJsonRpcPayload(initText, initContentType);

  if (!initResp.ok) {
    const errDetail = initJson?.error?.message || initText.replace(/\s+/g, ' ').trim().slice(0, 100);
    return { ok: false, message: `MCP 服务返回 HTTP ${initResp.status}${errDetail ? `：${errDetail}` : ''}` };
  }

  if (initJson?.error) {
    return { ok: false, message: String(initJson.error.message || 'MCP 握手返回错误') };
  }

  if (!initJson || typeof initJson !== 'object' || initJson.result === undefined) {
    const snippet = initText.replace(/\s+/g, ' ').trim().slice(0, 100);
    return { ok: false, message: `授权或协议校验失败${snippet ? `：${snippet}` : '（未返回有效 MCP 响应）'}` };
  }

  const serverName = String(initJson.result?.serverInfo?.name || '');
  const sessionId = String(initResp.headers.get('mcp-session-id') || '').trim();
  const followHeaders = {
    ...baseHeaders,
    ...(sessionId ? { 'Mcp-Session-Id': sessionId } : {}),
  };

  // Best-effort initialized notification
  fetch(entry.url, {
    method: 'POST',
    headers: followHeaders,
    signal: AbortSignal.timeout(4000),
    body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized', params: {} }),
  }).catch(() => {});

  // Best-effort tools/list
  try {
    const listResp = await fetch(entry.url, {
      method: 'POST',
      headers: followHeaders,
      signal: AbortSignal.timeout(8000),
      body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }),
    });
    if (listResp.ok) {
      const listText = await listResp.text().catch(() => '');
      const listJson = extractJsonRpcPayload(listText, String(listResp.headers.get('content-type') || ''));
      const tools = Array.isArray(listJson?.result?.tools) ? listJson.result.tools : [];
      if (tools.length > 0) {
        return summarizeMcpSuccess(serverName, tools);
      }
    }
  } catch {
    // initialize already succeeded; fall through to handshake success
  }

  return summarizeMcpSuccess(serverName, []);
}

async function testStdioMcp(entry) {
  return new Promise((resolve) => {
    let settled = false;
    let buf = '';
    let stderrBuf = '';
    let serverName = '';
    let child;

    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (child && !child.killed) {
        try {
          child.kill('SIGTERM');
        } catch {}
      }
      resolve(result);
    };

    const timer = setTimeout(() => {
      const hint = stderrBuf.trim().slice(0, 120);
      finish({
        ok: false,
        message: `启动本地 MCP 超时${hint ? `：${hint}` : '（首次运行 npx 拉取包可能较慢）'}`,
      });
    }, 25_000);

    try {
      child = spawn(entry.command, entry.args || [], {
        stdio: ['pipe', 'pipe', 'pipe'],
        env: {
          ...process.env,
          PATH: process.env.PATH || '/usr/local/bin:/usr/bin:/bin',
        },
      });
    } catch (err) {
      finish({ ok: false, message: `无法启动 ${entry.command}：${err?.message || '未知错误'}` });
      return;
    }

    child.on('error', (err) => {
      finish({ ok: false, message: `无法启动 ${entry.command}：${err?.message || '命令不可用'}` });
    });

    child.stderr.on('data', (chunk) => {
      if (stderrBuf.length < 1000) stderrBuf += chunk.toString('utf8');
    });

    child.stdout.on('data', (chunk) => {
      buf += chunk.toString('utf8');
      const lines = buf.split(/\r?\n/);
      buf = lines.pop() ?? '';
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed.startsWith('{')) continue;
        let msg;
        try {
          msg = JSON.parse(trimmed);
        } catch {
          continue;
        }
        if (msg.id === 1) {
          if (msg.error) {
            finish({ ok: false, message: String(msg.error.message || 'MCP 握手失败') });
            return;
          }
          serverName = String(msg.result?.serverInfo?.name || '');
          try {
            child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized', params: {} })}\n`);
            child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} })}\n`);
          } catch {
            finish(summarizeMcpSuccess(serverName, []));
          }
        } else if (msg.id === 2) {
          const tools = Array.isArray(msg.result?.tools) ? msg.result.tools : [];
          finish(summarizeMcpSuccess(serverName, tools));
          return;
        }
      }
    });

    child.on('close', (code) => {
      if (!settled) {
        const hint = stderrBuf.trim().slice(0, 140);
        finish({
          ok: false,
          message: `本地 MCP 提前退出（code=${code ?? '?'}）${hint ? `：${hint}` : ''}`,
        });
      }
    });

    try {
      child.stdin.write(
        `${JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'initialize',
          params: {
            protocolVersion: '2025-03-26',
            capabilities: {},
            clientInfo: { name: 'cca-hub', version: '1.0.0' },
          },
        })}\n`,
      );
    } catch (err) {
      finish({ ok: false, message: `写入 MCP 握手失败：${err?.message || '管道错误'}` });
    }
  });
}

export async function testMcpConnector({ connectorId, config, allConnectors = [] }) {
  const spec = getMcpSpec(connectorId);
  if (!spec) {
    return { ok: false, message: '不支持的 MCP 连接器' };
  }
  const safeCfg = config && typeof config === 'object' ? { ...config } : {};
  // For testing express-track MCP explicitly, treat mcpEnabled as enabled
  if (spec.optionalToggleField) {
    safeCfg[spec.optionalToggleField] = 'true';
  }
  if (safeCfg.customUrl && !normalizeHttpUrl(safeCfg.customUrl)) {
    return { ok: false, message: '自定义 MCP 地址格式无效，需以 http:// 或 https:// 开头' };
  }

  const entry = resolveMcpServerEntry({ id: connectorId, access: 'auto', config: safeCfg }, allConnectors);
  if (!entry) {
    if (spec.allowAmapKeyReuse) {
      return { ok: false, message: '请填写高德 Web 服务 Key，或先在「高德地图」中配置 Key 后开启复用' };
    }
    return { ok: false, message: '请先填写授权 Key / Token' };
  }

  if (entry.url) {
    return testStreamableHttpMcp(connectorId, entry);
  }
  return testStdioMcp(entry);
}
