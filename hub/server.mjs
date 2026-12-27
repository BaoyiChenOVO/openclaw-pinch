
import http from 'node:http';
import { CCA_ROOT, HOST, PORT, VM_IDLE_TIMEOUT_MS, ensureDirs } from './lib/config.mjs';
import { startWorkspaceWatcher } from './lib/sse.mjs';
import { ensureOpenClawWs } from './lib/openclaw.mjs';
import { startProactiveWatcher } from './lib/proactive.mjs';
import { getConnectors, startExpressWatcher } from './lib/connectors-hub.mjs';
import { syncMcpServersToOpenClaw } from './lib/mcp-sync.mjs';
import { startBriefingScheduler } from './lib/sentinel.mjs';
import { hasActiveTasks } from './lib/tasks.mjs';
import { registerVmHooks, startVmIdleWatcher } from './lib/vm.mjs';
import { handleRequest } from './routes/api.mjs';

registerVmHooks({ hasActiveTasks });

const server = http.createServer(handleRequest);

ensureDirs().then(() => {
  startWorkspaceWatcher();
  startBriefingScheduler();
  startProactiveWatcher();
  startExpressWatcher();
  startVmIdleWatcher();
  getConnectors().then((items) => syncMcpServersToOpenClaw(items)).catch(() => {});
  ensureOpenClawWs().catch(() => {});
  server.keepAliveTimeout = 120_000;
  server.headersTimeout = 125_000;
  server.requestTimeout = 0;
  server.listen(PORT, HOST, () => {
    console.log(`[cca-hub] listening on http://${HOST}:${PORT} (root=${CCA_ROOT}, vmIdleMs=${VM_IDLE_TIMEOUT_MS})`);
  });
});
