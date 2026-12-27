import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { extractFoodPickupFromText } from '../hub/connectors/express.mjs';
import {
  isPaymentActionBlocked,
  parseAgentDecisionJson,
} from '../hub/lib/phone-agent.mjs';

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const TEST_TOKEN = 'test-cca-smoke-token-123456';

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      srv.close(() => resolve(port));
    });
    srv.on('error', reject);
  });
}

async function waitForServer(url, timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url);
      if (res.status > 0) return;
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 120));
  }
  throw new Error(`Hub did not start within ${timeoutMs}ms`);
}

async function main() {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'cca-smoke-'));
  const ccaRoot = path.join(tmpDir, 'cca');
  const ocConfigPath = path.join(tmpDir, 'openclaw.json');
  const port = await getFreePort();
  const baseUrl = `http://127.0.0.1:${port}`;

  await fs.writeFile(
    ocConfigPath,
    JSON.stringify(
      {
        gateway: { auth: { token: TEST_TOKEN } },
        mcp: {
          servers: {
            'user-custom': { url: 'https://example.com/mcp', transport: 'streamable-http' },
          },
        },
      },
      null,
      2,
    ),
    'utf8',
  );

  const child = spawn(process.execPath, [path.join(root, 'hub', 'server.mjs')], {
    env: {
      ...process.env,
      CCA_HUB_PORT: String(port),
      CCA_ROOT: ccaRoot,
      CCA_APK_DIR: path.join(tmpDir, 'apk'),
      CCA_PROACTIVE_INTERVAL_MS: '3600000',
      CCA_SKIP_OPENCLAW_RELOAD: '1',
      OPENCLAW_WORKSPACE: path.join(tmpDir, 'workspace'),
      OPENCLAW_CONFIG: ocConfigPath,
      OPENCLAW_URL: 'http://127.0.0.1:19999',
      OPENCLAW_CDP_URL: 'http://127.0.0.1:19998',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  let stderrBuf = '';
  child.stderr.on('data', (chunk) => {
    stderrBuf += chunk.toString();
  });

  const authHeaders = {
    Authorization: `Bearer ${TEST_TOKEN}`,
    'Content-Type': 'application/json',
  };

  async function req(method, apiPath, body, headers = authHeaders) {
    const res = await fetch(`${baseUrl}${apiPath}`, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    let json = null;
    try {
      json = JSON.parse(text);
    } catch {
      json = { raw: text };
    }
    return { status: res.status, json, res };
  }

  try {
    await waitForServer(`${baseUrl}/api/health`);

    // 1. Auth guard
    const unauth = await req('GET', '/api/health', undefined, {});
    assert.equal(unauth.status, 401, 'unauthorized request must return 401');

    // 2. Health
    const health = await req('GET', '/api/health');
    assert.equal(health.status, 200);
    assert.equal(health.json.ok, true);

    // 3. Plugins CRUD + data
    const pluginId = 'smoke-widget';
    const createdPlugin = await req('POST', '/api/plugins', {
      manifest: {
        id: pluginId,
        name: 'Smoke Widget',
        description: 'Smoke test plugin',
        version: '1.0.0',
        placement: 'page',
        icon: '🧪',
        permissions: [],
      },
      html: '<div>hello smoke</div>',
    });
    assert.equal(createdPlugin.status, 200, `create plugin failed: ${JSON.stringify(createdPlugin.json)}`);

    const pluginsList = await req('GET', '/api/plugins');
    assert.equal(pluginsList.status, 200);
    assert.ok(pluginsList.json.plugins.some((p) => p.id === pluginId));

    const saveData = await req('PUT', `/api/plugins/${pluginId}/data`, {
      data: { count: 42 },
    });
    assert.equal(saveData.status, 200);

    const readData = await req('GET', `/api/plugins/${pluginId}/data`);
    assert.equal(readData.status, 200);
    assert.equal(readData.json.data.count, 42);

    const delPlugin = await req('DELETE', `/api/plugins/${pluginId}`);
    assert.equal(delPlugin.status, 200);

    // 4. Proactive config & reminders
    const pCfg = await req('GET', '/api/proactive/config');
    assert.equal(pCfg.status, 200);
    const pSave = await req('PUT', '/api/proactive/config', {
      ...pCfg.json.config,
      hydrationEnabled: true,
    });
    assert.equal(pSave.status, 200);
    assert.equal(pSave.json.config.hydrationEnabled, true);

    const remCreate = await req('POST', '/api/reminders', {
      title: 'Smoke reminder',
      dueAt: new Date(Date.now() + 3600_000).toISOString(),
      leadMinutes: [15],
    });
    assert.equal(remCreate.status, 200);

    const remList = await req('GET', '/api/reminders');
    assert.equal(remList.status, 200);
    assert.ok(remList.json.reminders.some((r) => r.title === 'Smoke reminder'));

    // 4b. Plans CRUD, dedup, toggle, complete-by-title, delete
    const planCreate = await req('POST', '/api/plans', {
      title: '整理报销发票',
      timeframe: '本周',
      note: '先汇总电子发票',
      source: 'chat',
    });
    assert.equal(planCreate.status, 200);
    assert.equal(planCreate.json.created, true);
    const planId = planCreate.json.item.id;

    const planDup = await req('POST', '/api/plans', {
      title: '  整理报销发票  ',
      timeframe: '这周五前',
      source: 'chat',
    });
    assert.equal(planDup.status, 200);
    assert.equal(planDup.json.created, false, 'duplicate active plan title must dedup');
    assert.equal(planDup.json.item.id, planId);
    assert.equal(planDup.json.item.timeframe, '这周五前');

    const plansList = await req('GET', '/api/plans');
    assert.equal(plansList.status, 200);
    assert.equal(plansList.json.plans.filter((p) => p.title === '整理报销发票').length, 1);

    const planDone = await req('POST', `/api/plans/${planId}/toggle`, { status: 'done' });
    assert.equal(planDone.status, 200);
    assert.equal(planDone.json.item.status, 'done');

    const planReopen = await req('POST', `/api/plans/${planId}/toggle`, { status: 'active' });
    assert.equal(planReopen.status, 200);
    assert.equal(planReopen.json.item.status, 'active');

    const planCompleteTitle = await req('POST', '/api/plans/complete', { title: '报销发票' });
    assert.equal(planCompleteTitle.status, 200);
    assert.equal(planCompleteTitle.json.matched, true);
    assert.equal(planCompleteTitle.json.item.status, 'done');

    const planDel = await req('DELETE', `/api/plans/${planId}`);
    assert.equal(planDel.status, 200);

    // 4c. Express/Pickup chat-add, collect, and re-add reset
    const pkAdd = await req('POST', '/api/express/add', {
      pickupCode: '6759',
      carrierName: '驿小哥',
      station: '东二门',
      deadline: '20:30前',
      source: 'chat',
    });
    assert.equal(pkAdd.status, 200);
    assert.equal(pkAdd.json.item.trackingNo, 'PICKUP-6759');
    assert.equal(pkAdd.json.item.status, 'arrived');

    const manualAdd = await req('POST', '/api/express/add', {
      label: '新键盘',
      carrierName: '顺丰',
      source: 'chat',
    });
    assert.equal(manualAdd.status, 200);
    assert.ok(manualAdd.json.item.trackingNo.startsWith('MANUAL-'));
    assert.equal(manualAdd.json.item.status, 'in_transit');

    const collectManual = await req('POST', '/api/express/collect', {
      eventId: manualAdd.json.item.id,
    });
    assert.equal(collectManual.status, 200);
    assert.equal(collectManual.json.clearedShipments, 1);

    const collectPk = await req('POST', '/api/express/collect', {
      code: '6759',
    });
    assert.equal(collectPk.status, 200);
    assert.equal(collectPk.json.clearedShipments, 1);

    const pkReadd = await req('POST', '/api/express/add', {
      pickupCode: '6759',
      carrierName: '驿小哥',
      station: '东二门',
      source: 'chat',
    });
    assert.equal(pkReadd.status, 200);
    assert.equal(pkReadd.json.item.status, 'arrived', 're-adding a collected pickup code must reset status to arrived');

    // 5. Inbox & phone events (including OTP filtering)
    const inboxCreate = await req('POST', '/api/inbox', {
      title: 'Test Inbox',
      body: 'Hello from smoke test',
    });
    assert.equal(inboxCreate.status, 200);

    const inboxList = await req('GET', '/api/inbox');
    assert.equal(inboxList.status, 200);
    assert.ok(inboxList.json.items.some((it) => it.title === 'Test Inbox'));

    const otpEvent = await req('POST', '/api/events', {
      source: 'sms',
      app: '短信',
      title: '10690000',
      body: '【某平台】您的验证码是 123456，请勿泄露。',
      timestamp: Date.now(),
    });
    assert.equal(otpEvent.status, 200);
    assert.equal(otpEvent.json.queued, false, 'OTP message must not queue background processing');

    // 5b. WeChat privacy gate & food pickup regex tests
    const wechatEv = await req('POST', '/api/events', {
      source: 'notification',
      app: '微信',
      packageName: 'com.tencent.mm',
      noLlm: true,
      title: '瑞幸咖啡',
      body: '您的取餐码 A108 已完成制作，请及时取餐。',
      timestamp: Date.now(),
    });
    assert.equal(wechatEv.status, 200);
    assert.equal(wechatEv.json.added, false, 'WeChat event must not be stored');
    assert.equal(wechatEv.json.queued, false, 'WeChat event must not queue LLM');
    assert.equal(wechatEv.json.blocked, 'wechat-no-llm');

    const ctxAfterWechat = await req('GET', '/api/context/summary');
    assert.equal(ctxAfterWechat.status, 200);
    assert.ok(
      !ctxAfterWechat.json.recentEvents.some((e) => e.packageName === 'com.tencent.mm' || String(e.body || '').includes('A108')),
      'WeChat event must not appear in context summary'
    );

    const mixedBatch = await req('POST', '/api/events/batch', {
      backfill: false,
      events: [
        {
          id: 'wx-batch-1',
          source: 'notification',
          app: '微信',
          packageName: 'com.tencent.mm',
          noLlm: true,
          title: '喜茶',
          body: '取茶号 B012 已完成制作',
          timestamp: Date.now(),
        },
        {
          id: 'food-batch-2',
          source: 'notification',
          app: '蜜雪冰城',
          packageName: 'com.mixue.app',
          title: '蜜雪冰城',
          body: '蜜雪冰城: 取餐码 #089 已完成制作，请及时取餐',
          timestamp: Date.now(),
        },
      ],
    });
    assert.equal(mixedBatch.status, 200);
    assert.equal(mixedBatch.json.added, 1, 'Batch must skip WeChat event and accept non-WeChat event');
    assert.equal(mixedBatch.json.skipped, 1, 'Batch must report WeChat event as skipped');

    const inboxAfterBatch = await req('GET', '/api/inbox');
    assert.equal(inboxAfterBatch.status, 200);
    assert.ok(
      inboxAfterBatch.json.items.some((it) => it.category === 'food' && String(it.title || '').includes('089')),
      'Non-WeChat food pickup notification must generate food inbox item even when text contains 已完成制作'
    );

    const r1 = extractFoodPickupFromText('霸王茶姬 取茶号 A032 请前往取茶');
    assert.ok(r1 && r1.code === 'A032', `Expected A032, got ${JSON.stringify(r1)}`);
    const r2 = extractFoodPickupFromText('蜜雪冰城: 取餐码 #089 已完成制作，请及时取餐');
    assert.ok(r2 && r2.code === '089', `Expected 089, got ${JSON.stringify(r2)}`);
    const r3 = extractFoodPickupFromText('瑞幸咖啡 取餐码 A8 正在等待领取');
    assert.ok(r3 && r3.code === 'A8', `Expected A8, got ${JSON.stringify(r3)}`);
    const r4 = extractFoodPickupFromText('瑞幸咖啡 订单已完成，取餐码 A8');
    assert.equal(r4, null, 'Completed order must be excluded');

    // 6. Tasks (verify list + read; avoid spawning real OpenClaw agent call)
    const tasksList = await req('GET', '/api/tasks');
    assert.equal(tasksList.status, 200);
    assert.ok(Array.isArray(tasksList.json.tasks));

    // 7. Approvals
    const approvalCreate = await req('POST', '/api/approvals', {
      actionType: 'smoke.test',
      title: 'Smoke approval',
      summary: 'Test approval entry',
      risk: 'medium',
    });
    assert.equal(approvalCreate.status, 200);
    const approvalsList = await req('GET', '/api/approvals');
    assert.equal(approvalsList.status, 200);
    assert.ok(approvalsList.json.pending.some((a) => a.title === 'Smoke approval'));

    // 8. Memory
    const memPut = await req('PUT', '/api/memory', {
      file: 'user',
      content: '# User\nSmoke test profile.\n',
    });
    assert.equal(memPut.status, 200);
    const memGet = await req('GET', '/api/memory');
    assert.equal(memGet.status, 200);
    assert.ok(memGet.json.files.user.includes('Smoke test profile'));

    // 9. Briefings, connectors, ecosystem, app/latest
    const briefings = await req('GET', '/api/briefings');
    assert.equal(briefings.status, 200);

    const connectors = await req('GET', '/api/connectors');
    assert.equal(connectors.status, 200);
    assert.ok(Array.isArray(connectors.json.items));

    const ecosystem = await req('GET', '/api/ecosystem');
    assert.equal(ecosystem.status, 200);

    const latestApp = await req('GET', '/api/app/latest');
    assert.equal(latestApp.status, 200);
    assert.equal(latestApp.json.available, false);

    // 10. SSE stream hello frame
    const sseController = new AbortController();
    const sseRes = await fetch(`${baseUrl}/api/stream?token=${encodeURIComponent(TEST_TOKEN)}`, {
      signal: sseController.signal,
    });
    assert.equal(sseRes.status, 200);
    assert.ok((sseRes.headers.get('content-type') || '').includes('text/event-stream'));
    const reader = sseRes.body.getReader();
    const { value } = await reader.read();
    const chunk = new TextDecoder().decode(value || new Uint8Array());
    assert.ok(chunk.includes('event:') || chunk.includes(':'), `unexpected SSE chunk: ${chunk}`);
    sseController.abort();

    // 11. Phone Agent decision parser, payment guardrail & live endpoints
    const safeLabels = ['去结算', '加入购物车', '选好了', '西铁营店'];
    for (const label of safeLabels) {
      const check = isPaymentActionBlocked({
        packageName: 'com.lucky.luckyclient',
        activityName: 'com.lucky.order.CartActivity',
        uiNodes: [{ text: label, bounds: [100, 800, 900, 920], clickable: true }],
        decision: { action: 'tap', x: 500, y: 860, targetText: label },
      });
      assert.equal(check.blocked, false, `safe action "${label}" must NOT be blocked`);
    }

    const dangerousLabels = ['去支付', '立即支付', '确认支付', '提交订单', '微信支付', '支付 ¥15.9'];
    for (const label of dangerousLabels) {
      const check = isPaymentActionBlocked({
        packageName: 'com.lucky.luckyclient',
        activityName: 'com.lucky.order.ConfirmActivity',
        uiNodes: [{ text: label, bounds: [100, 800, 900, 920], clickable: true }],
        decision: { action: 'tap', x: 500, y: 860, targetText: label },
      });
      assert.equal(check.blocked, true, `payment action "${label}" MUST be blocked`);
    }

    const parsedFenced = parseAgentDecisionJson(
      '```json\n{"action":"tap","x":1234,"y":-5,"targetText":"去结算","statusText":"前往结算"}\n```'
    );
    assert.equal(parsedFenced.action, 'tap');
    assert.equal(parsedFenced.x, 1000);
    assert.equal(parsedFenced.y, 0);

    const parsedBad = parseAgentDecisionJson('not json at all');
    assert.equal(parsedBad.action, 'wait');

    const walletScreenCheck = isPaymentActionBlocked({
      packageName: 'com.tencent.mm',
      activityName: 'com.tencent.mm.plugin.wallet.pay.ui.WalletPayUI',
      uiNodes: [],
      decision: { action: 'tap', x: 500, y: 500 },
    });
    assert.equal(walletScreenCheck.blocked, true, 'WalletPayUI activity MUST be blocked');

    const paStep = await req('POST', '/api/phone-agent/step', {
      sessionId: 'smoke-pa-1',
      brand: '瑞幸咖啡',
      store: '西铁营店',
      item: '小黄油拿铁',
      packageName: 'com.tencent.mm',
      activityName: 'com.tencent.mm.plugin.wallet.pay.ui.WalletPayUI',
      uiNodes: [],
      step: 4,
      maxSteps: 18,
    });
    assert.equal(paStep.status, 200);
    assert.equal(paStep.json.decision?.action, 'handoff_payment');
    assert.equal(paStep.json.guardrailTriggered, true);

    const paEvent = await req('POST', '/api/phone-agent/event', {
      sessionId: 'smoke-pa-2',
      state: 'stopped',
      statusText: '已手动停止',
      brand: '瑞幸咖啡',
      step: 2,
      maxSteps: 18,
    });
    assert.equal(paEvent.status, 200);
    assert.equal(paEvent.json.ok, true);

    const paSessions = await req('GET', '/api/phone-agent/sessions');
    assert.equal(paSessions.status, 200);
    assert.ok(paSessions.json.sessions.some((s) => s.sessionId === 'smoke-pa-1'));
    assert.ok(paSessions.json.sessions.some((s) => s.sessionId === 'smoke-pa-2'));

    // 12. Personal BYOK MCP Connectors: categories, OpenClaw sync & live probe
    const mcpConnList = await req('GET', '/api/connectors');
    assert.equal(mcpConnList.status, 200);
    const allItems = mcpConnList.json.items;
    const expectedIds = [
      ['amap-ride', '出行打车'],
      ['didi-ride', '出行打车'],
      ['amap', '出行打车'],
      ['luckin-mcp', '餐饮点单'],
      ['mcd-mcp', '餐饮点单'],
      ['train-12306', '差旅票务'],
      ['variflight-mcp', '差旅票务'],
      ['fliggy-travel', '差旅票务'],
      ['express-track', '生活服务'],
    ];
    for (const [id, cat] of expectedIds) {
      const found = allItems.find((c) => c.id === id);
      assert.ok(found, `missing connector ${id}`);
      assert.equal(found.category, cat, `connector ${id} category must be ${cat}, got ${found.category}`);
    }

    // Mock Streamable HTTP MCP server (supports JSON + SSE + auth checks)
    const mockMcp = http.createServer(async (mreq, mres) => {
      const u = new URL(mreq.url || '/', 'http://127.0.0.1');
      if (u.pathname === '/missing-key') {
        mres.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
        mres.end('Missing KEY parameter');
        return;
      }

      const qKey = u.searchParams.get('key') || '';
      const auth = String(mreq.headers.authorization || '');
      const xKey = String(mreq.headers['x-api-key'] || '');
      const authorized =
        (u.pathname === '/amap' && qKey === 'amap-shared-key') ||
        (u.pathname === '/vf' && xKey === 'vf-key') ||
        (u.pathname === '/sse-mcd' && auth === 'Bearer mcd-tok') ||
        (u.pathname === '/luckin' && auth === 'Bearer luckin-tok');

      if (!authorized) {
        mres.writeHead(401, { 'Content-Type': 'application/json' });
        mres.end(JSON.stringify({ code: 401, message: 'Unauthorized' }));
        return;
      }

      const chunks = [];
      for await (const c of mreq) chunks.push(c);
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');

      if (body.method === 'notifications/initialized') {
        mres.writeHead(202);
        mres.end();
        return;
      }

      const payload =
        body.method === 'initialize'
          ? {
              jsonrpc: '2.0',
              id: body.id,
              result: {
                protocolVersion: '2025-03-26',
                serverInfo: { name: `mock-${u.pathname.slice(1)}`, version: '1.0.0' },
              },
            }
          : {
              jsonrpc: '2.0',
              id: body.id,
              result: {
                tools: [
                  { name: 'tool_alpha', description: 'alpha' },
                  { name: 'tool_beta', description: 'beta' },
                ],
              },
            };

      if (u.pathname === '/sse-mcd') {
        mres.writeHead(200, {
          'Content-Type': 'text/event-stream',
          'Mcp-Session-Id': 'sess-mcd-1',
        });
        mres.end(`event: message\ndata: ${JSON.stringify(payload)}\n\n`);
        return;
      }

      mres.writeHead(200, {
        'Content-Type': 'application/json',
        'Mcp-Session-Id': 'sess-json-1',
      });
      mres.end(JSON.stringify(payload));
    });

    await new Promise((resolve) => mockMcp.listen(0, '127.0.0.1', resolve));
    const mockAddr = mockMcp.address();
    const mockBase = `http://127.0.0.1:${mockAddr.port}`;

    try {
      // VariFlight X-API-Key test
      const vfOk = await req('POST', '/api/mcp/test', {
        connectorId: 'variflight-mcp',
        config: { apiKey: 'vf-key', customUrl: `${mockBase}/vf` },
      });
      assert.equal(vfOk.status, 200);
      assert.equal(vfOk.json.ok, true, `variflight test should succeed: ${JSON.stringify(vfOk.json)}`);
      assert.equal(vfOk.json.toolCount, 2);

      // McDonald's SSE + auto-strip "Bearer " prefix
      const mcdOk = await req('POST', '/api/mcp/test', {
        connectorId: 'mcd-mcp',
        config: { token: 'Bearer mcd-tok', customUrl: `${mockBase}/sse-mcd` },
      });
      assert.equal(mcdOk.status, 200);
      assert.equal(mcdOk.json.ok, true, `mcd SSE test should succeed: ${JSON.stringify(mcdOk.json)}`);
      assert.equal(mcdOk.json.toolCount, 2);

      // Invalid token returns ok:false with friendly Chinese message
      const lkBad = await req('POST', '/api/mcp/test', {
        connectorId: 'luckin-mcp',
        config: { token: 'bad-tok', customUrl: `${mockBase}/luckin` },
      });
      assert.equal(lkBad.status, 200);
      assert.equal(lkBad.json.ok, false);
      assert.ok(lkBad.json.message.includes('Token 无效'), `unexpected message: ${lkBad.json.message}`);

      // Plain-text HTTP 200 error body from DiDi-like endpoint
      const didiBad = await req('POST', '/api/mcp/test', {
        connectorId: 'didi-ride',
        config: { apiKey: 'anything', customUrl: `${mockBase}/missing-key` },
      });
      assert.equal(didiBad.status, 200);
      assert.equal(didiBad.json.ok, false);
      assert.ok(didiBad.json.message.includes('滴滴'), `unexpected message: ${didiBad.json.message}`);

      // Sync all 8 connectors + Amap key reuse
      const updatedItems = allItems.map((it) => {
        if (it.id === 'amap') return { ...it, access: 'auto', config: { ...it.config, apiKey: 'amap-shared-key' } };
        if (it.id === 'amap-ride') return { ...it, access: 'approve', config: { apiKey: '', reuseAmapKey: 'true', customUrl: '' } };
        if (it.id === 'didi-ride') return { ...it, access: 'approve', config: { apiKey: 'didi-key', customUrl: '' } };
        if (it.id === 'luckin-mcp') return { ...it, access: 'approve', config: { token: 'Bearer luckin-tok', customUrl: '' } };
        if (it.id === 'mcd-mcp') return { ...it, access: 'approve', config: { token: 'mcd-tok', customUrl: '' } };
        if (it.id === 'variflight-mcp') return { ...it, access: 'auto', config: { apiKey: 'vf-key', customUrl: '' } };
        if (it.id === 'fliggy-travel') return { ...it, access: 'auto', config: { apiKey: 'fliggy-key', customUrl: '' } };
        if (it.id === 'train-12306') return { ...it, access: 'auto', config: { customUrl: '' } };
        if (it.id === 'express-track') return { ...it, access: 'auto', config: { ...it.config, key: 'kd-key', mcpEnabled: 'true' } };
        return it;
      });

      const putRes = await req('PUT', '/api/connectors', { items: updatedItems });
      assert.equal(putRes.status, 200);
      assert.equal(putRes.json.mcpSync?.ok, true);
      assert.equal(putRes.json.mcpSync?.changed, true);

      // Verify amap-ride key reuse probe against mock server
      const amapReuseOk = await req('POST', '/api/mcp/test', {
        connectorId: 'amap-ride',
        config: { apiKey: '', reuseAmapKey: 'true', customUrl: `${mockBase}/amap` },
      });
      assert.equal(amapReuseOk.json.ok, true, `amap reuse test failed: ${JSON.stringify(amapReuseOk.json)}`);

      // Inspect temp openclaw.json
      const ocAfter = JSON.parse(await fs.readFile(ocConfigPath, 'utf8'));
      const srv = ocAfter.mcp?.servers || {};
      assert.ok(srv['user-custom'], 'user-custom MCP server must be preserved');
      assert.equal(srv['cca-amap-ride']?.url, 'https://mcp.amap.com/rest/amap_car/dev/mcp?key=amap-shared-key');
      assert.equal(srv['cca-amap-ride']?.transport, 'streamable-http');
      assert.equal(srv['cca-didi-ride']?.url, 'https://mcp.didichuxing.com/mcp-servers?key=didi-key');
      assert.equal(srv['cca-luckin']?.headers?.Authorization, 'Bearer luckin-tok');
      assert.equal(srv['cca-mcd']?.headers?.Authorization, 'Bearer mcd-tok');
      assert.equal(srv['cca-variflight']?.headers?.['X-API-Key'], 'vf-key');
      assert.equal(srv['cca-fliggy']?.headers?.Authorization, 'Bearer fliggy-key');
      assert.deepEqual(srv['cca-12306'], { command: 'npx', args: ['-y', '12306-mcp'] });
      assert.equal(srv['cca-kuaidi100']?.url, 'https://api.kuaidi100.com/mcp/streamable?key=kd-key');

      // Status endpoint reflects 8 active entries
      const mcpStatus = await req('GET', '/api/mcp/status');
      assert.equal(mcpStatus.status, 200);
      assert.equal(mcpStatus.json.active.length, 8);

      // Disable didi-ride & express-track MCP toggle
      const prunedItems = updatedItems.map((it) => {
        if (it.id === 'didi-ride') return { ...it, access: 'off' };
        if (it.id === 'express-track') return { ...it, config: { ...it.config, mcpEnabled: 'false' } };
        return it;
      });
      const putRes2 = await req('PUT', '/api/connectors', { items: prunedItems });
      assert.equal(putRes2.status, 200);
      const ocAfter2 = JSON.parse(await fs.readFile(ocConfigPath, 'utf8'));
      const srv2 = ocAfter2.mcp?.servers || {};
      assert.ok(srv2['user-custom'], 'user-custom must remain preserved');
      assert.equal(srv2['cca-didi-ride'], undefined, 'disabled didi-ride must be removed');
      assert.equal(srv2['cca-kuaidi100'], undefined, 'disabled express-track MCP must be removed');
      assert.ok(srv2['cca-amap-ride'], 'other MCP servers must remain');
    } finally {
      await new Promise((resolve) => mockMcp.close(resolve));
    }

    console.log('ALL_SMOKE_TESTS_PASSED');
  } catch (err) {
    if (stderrBuf) console.error('[hub stderr]\n' + stderrBuf);
    throw err;
  } finally {
    child.kill('SIGTERM');
    await new Promise((r) => setTimeout(r, 150));
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error('[smoke-test] FAILED:', err);
  process.exit(1);
});
