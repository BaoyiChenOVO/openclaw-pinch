
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  APPROVALS_DIR,
  BRIEFING_CONFIG_PATH,
  BRIEFING_LATEST_PATH,
  BRIEFING_STATE_PATH,
  DEFAULT_BRIEFING_CONFIG,
  MEMORY_FILES,
  WORKSPACE_ROOT,
} from './config.mjs';
import { collectConnectorBriefingDigests } from './connectors-hub.mjs';
import { createInboxItem, isWeChatOrNoLlmEvent, readRecentEvents } from './inbox.mjs';
import { callOpenClaw, runOpenClawCli } from './openclaw.mjs';
import { listReminders, readCalendarContext } from './proactive.mjs';
import { listPlans } from './plans.mjs';
import { listTasks } from './tasks.mjs';
import {
  formatShanghaiHHMM,
  formatShanghaiMonthDay,
  getShanghaiClock,
  readJsonFile,
  safeResolve,
  writeJsonAtomic,
} from './utils.mjs';

export const approvalWaiters = new Map();
let briefingRunning = false;

export function isBriefingRunning() {
  return briefingRunning;
}

export async function listApprovals() {
  const localItems = [];
  let entries = [];
  try {
    entries = await fs.readdir(APPROVALS_DIR, { withFileTypes: true });
  } catch {
    entries = [];
  }
  for (const ent of entries) {
    if (!ent.isFile() || !ent.name.endsWith('.json')) continue;
    const item = await readJsonFile(safeResolve(APPROVALS_DIR, ent.name), null);
    if (item && item.id) localItems.push(item);
  }

  // Merge live openclaw exec approvals (best-effort)
  try {
    const { stdout } = await runOpenClawCli(['approvals', 'pending', '--json'], 4000);
    const parsed = JSON.parse(stdout);
    const list = Array.isArray(parsed?.approvals) ? parsed.approvals : [];
    for (const a of list) {
      const aid = String(a.id || a.requestId || '');
      if (!aid || localItems.some((l) => l.id === aid)) continue;
      localItems.push({
        id: aid,
        source: 'openclaw',
        actionType: 'exec',
        title: String(a.title || a.command || 'OpenClaw 敏感操作'),
        summary: String(a.reason || a.description || a.command || '等待用户审批'),
        target: a.cwd || a.host || '',
        risk: 'high',
        status: 'pending',
        createdAt: a.createdAt || Date.now(),
      });
    }
  } catch {
    // Ignore when CLI unavailable or empty
  }

  localItems.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
  return {
    pending: localItems.filter((i) => i.status === 'pending'),
    history: localItems.filter((i) => i.status !== 'pending').slice(0, 30),
  };
}

// ---------------------------------------------------------------------------
// Memory & Soul
// ---------------------------------------------------------------------------

export async function readMemoryFiles() {
  const files = {};
  let updatedAt = 0;
  for (const [key, filename] of Object.entries(MEMORY_FILES)) {
    const full = safeResolve(WORKSPACE_ROOT, filename);
    try {
      const [content, stat] = await Promise.all([
        fs.readFile(full, 'utf8'),
        fs.stat(full),
      ]);
      files[key] = content;
      updatedAt = Math.max(updatedAt, Math.round(stat.mtimeMs));
    } catch {
      files[key] = '';
    }
  }
  return { files, updatedAt };
}

// ---------------------------------------------------------------------------
// Proactive Briefings
// ---------------------------------------------------------------------------

export async function getBriefingConfig() {
  const saved = await readJsonFile(BRIEFING_CONFIG_PATH, {});
  return { ...DEFAULT_BRIEFING_CONFIG, ...saved };
}

export async function runBriefing(kind = 'manual', push = true) {
  if (briefingRunning) {
    return readJsonFile(BRIEFING_LATEST_PATH, null);
  }
  briefingRunning = true;
  try {
    const cfg = await getBriefingConfig();
    const parts = [];
    if (cfg.includeMemory) {
      const { files } = await readMemoryFiles();
      if (files.user.trim()) parts.push(`【用户偏好 USER.md】\n${files.user.slice(0, 1200)}`);
      if (files.memory.trim()) parts.push(`【长期记忆 MEMORY.md】\n${files.memory.slice(0, 1200)}`);
    }
    if (cfg.includeTasks) {
      const tasks = await listTasks();
      const recent = tasks.slice(0, 6).map((t) => `- [${t.status}] ${t.title}`).join('\n');
      parts.push(`【后台任务】\n${recent || '暂无进行中或近期任务'}`);
    }
    if (cfg.includeEvents) {
      const [events, cal, reminders, plans] = await Promise.all([
        readRecentEvents(15),
        readCalendarContext(),
        listReminders(),
        listPlans().catch(() => []),
      ]);
      const lines = events
        .filter((e) => !isWeChatOrNoLlmEvent(e))
        .map((e) => `- [${e.source === 'sms' ? '短信' : e.app || '通知'}] ${e.title || ''}: ${String(e.body || '').slice(0, 80)}`)
        .join('\n');
      parts.push(`【近期手机事件】\n${lines || '暂无近期手机事件'}`);

      const now = Date.now();
      const soonCal = cal.events
        .filter((e) => e.startMs >= now - 30 * 60_000 && e.startMs <= now + 48 * 3600_000)
        .slice(0, 6)
        .map((e) => `- ${formatShanghaiMonthDay(e.startMs)} ${formatShanghaiHHMM(e.startMs)} ${e.title}${e.location ? `（${e.location}）` : ''}`)
        .join('\n');
      if (soonCal) parts.push(`【今明两天日历】\n${soonCal}`);

      const activeRem = reminders
        .filter((r) => r.status === 'active' && r.dueAt >= now && r.dueAt <= now + 72 * 3600_000)
        .slice(0, 5)
        .map((r) => `- ${formatShanghaiMonthDay(r.dueAt)} ${formatShanghaiHHMM(r.dueAt)} ${r.title}`)
        .join('\n');
      if (activeRem) parts.push(`【近期惦记事项】\n${activeRem}`);

      const activePlans = plans
        .filter((p) => p.status === 'active')
        .slice(0, 6)
        .map((p) => `- ${p.timeframe ? `[${p.timeframe}] ` : ''}${p.title}`)
        .join('\n');
      if (activePlans) parts.push(`【近期计划】\n${activePlans}`);
    }

    const connectorDigests = await collectConnectorBriefingDigests().catch(() => []);
    for (const sec of connectorDigests) {
      if (sec.text) parts.push(`【${sec.title}】\n${sec.text}`);
    }

    const label = kind === 'morning' ? '早间简报' : kind === 'evening' ? '晚间简报' : '今日简报';
    const hasDigests = connectorDigests.length > 0;
    const prompt = [
      `你是一直陪在用户身边的温暖个人搭档 CCA，请生成一条「${label}」放在首页卡片上。`,
      '严格要求：',
      hasDigests
        ? '- 简体中文，像熟悉的老朋友轻轻提醒：3~5 条极短要点，总字数不超过 150 字，不要使用任何 emoji。'
        : '- 简体中文，像熟悉的老朋友轻轻提醒：2~3 条极短要点，总字数不超过 75 字，不要使用任何 emoji。',
      '- 有日程、天气降雨、取件/快递、飞书待办、GitHub PR/CI 失败、订阅更新或 Steam 打折就挑重点顺口提出来；没有的话就温柔说今晚/今早很安静，给一句轻松的生活小建议。',
      '- 严禁编造不存在的事项，严禁输出任何元说明或技术词（如“没有可读取的数据”、“Hub”、“inbox”等）。',
      '',
      ...parts,
    ].join('\n');

    const summary = await callOpenClaw(prompt, `cca-briefing-${kind}-${Date.now()}`, 120_000);
    const item = {
      id: `brief-${Date.now()}`,
      kind,
      title: `${label} · ${new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', month: 'numeric', day: 'numeric' }).format(new Date())}`,
      summary: summary || '今日暂无重要更新。',
      generatedAt: Date.now(),
    };
    await writeJsonAtomic(BRIEFING_LATEST_PATH, item);
    if (push) {
      await createInboxItem({
        id: item.id,
        title: item.title,
        body: item.summary.slice(0, 220),
        urgent: false,
        category: 'briefing',
      });
    }
    console.log(`[cca-hub] briefing generated: ${item.id}`);
    return item;
  } finally {
    briefingRunning = false;
  }
}

export function startBriefingScheduler() {
  setInterval(async () => {
    try {
      const cfg = await getBriefingConfig();
      if (!cfg.enabled || briefingRunning) return;
      const { date, time } = getShanghaiClock();
      const state = await readJsonFile(BRIEFING_STATE_PATH, {});
      if (cfg.morningTime && time === cfg.morningTime && state.lastMorningDate !== date) {
        state.lastMorningDate = date;
        await writeJsonAtomic(BRIEFING_STATE_PATH, state);
        await runBriefing('morning', true);
      } else if (cfg.eveningTime && time === cfg.eveningTime && state.lastEveningDate !== date) {
        state.lastEveningDate = date;
        await writeJsonAtomic(BRIEFING_STATE_PATH, state);
        await runBriefing('evening', true);
      }
    } catch (err) {
      console.error('[cca-hub] briefing scheduler error:', err.message);
    }
  }, 60_000).unref();
}
