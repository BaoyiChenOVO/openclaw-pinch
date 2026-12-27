import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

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
    JSON.stringify({ gateway: { auth: { token: TEST_TOKEN } } }, null, 2),
    'utf8',
  );

  const child = spawn(process.execPath, [path.join(root, 'hub', 'server.mjs')], {
    env: {
      ...process.env,
      CCA_HUB_PORT: String(port),
      CCA_ROOT: ccaRoot,
      CCA_APK_DIR: path.join(tmpDir, 'apk'),
      CCA_PROACTIVE_INTERVAL_MS: '3600000',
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
