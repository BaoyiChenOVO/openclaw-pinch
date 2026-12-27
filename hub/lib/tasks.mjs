
import fs from 'node:fs/promises';
import path from 'node:path';
import { ID_RE, TASKS_DIR, VM_IDLE_TIMEOUT_MS, VM_POST_TASK_GRACE_MS } from './config.mjs';
import { createInboxItem } from './inbox.mjs';
import { callOpenClaw } from './openclaw.mjs';
import { broadcastSse } from './sse.mjs';
import { readJsonFile, safeResolve, writeJsonAtomic } from './utils.mjs';
import { fetchCdpTargets, getLastVmActivityAt, setLastVmActivityAt } from './vm.mjs';

export async function hasActiveTasks() {
  const tasks = await listTasks();
  return tasks.some((t) => t.status === 'running' || t.status === 'waiting_approval');
}

export async function listTasks() {
  const tasks = [];
  let entries = [];
  try {
    entries = await fs.readdir(TASKS_DIR, { withFileTypes: true });
  } catch {
    return tasks;
  }
  for (const ent of entries) {
    if (!ent.isFile() || !ent.name.endsWith('.json')) continue;
    const item = await readJsonFile(safeResolve(TASKS_DIR, ent.name), null);
    if (item && item.id) tasks.push(item);
  }
  tasks.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  return tasks.slice(0, 40);
}

export async function getTask(id) {
  if (!ID_RE.test(id)) return null;
  return readJsonFile(safeResolve(TASKS_DIR, `${id}.json`), null);
}

export async function saveTask(task) {
  task.updatedAt = Date.now();
  await writeJsonAtomic(safeResolve(TASKS_DIR, `${task.id}.json`), task);
  broadcastSse('tasks.changed', { id: task.id, status: task.status, at: task.updatedAt });
  return task;
}

export function runTaskAsync(task) {
  (async () => {
    const prompt = [
      `你正在执行一条 CCA 后台长任务（ID: ${task.id}）。`,
      `任务标题：${task.title}`,
      `任务目标：${task.goal}`,
      '',
      '执行要求（来自 cca-companion 技能，纯工作区文件 + 内置工具模式，无需 shell）：',
      `- 每完成一个关键阶段，用文件工具读取并更新 ~/.openclaw/workspace/cca/tasks/${task.id}.json，在 steps 数组中追加一条里程碑对象：`,
      `  {"id":"st-<毫秒时间戳>","label":"阶段描述","status":"done","detail":"简要发现","at":<毫秒时间戳>}`,
      '- 只有确实需要浏览网页/交互调研/比价时，才使用内置 `browser` 工具（`start` / `open` / `snapshot` / `act` / `stop`），这样用户可以在手机「实时画面」里直播看到画面；不需要网页操作时不要启动浏览器。任务结束且不再需要时，调用 `browser` 的 `stop` 释放资源。',
      '- 如果遇到需要登录或验证的页面，不要直接放弃，也不要尝试绕过图形/滑块验证码：可以询问用户手机号并在云端浏览器填入发送验证码（再请用户回复短信验证码完成登录），或先打开登录页邀请用户到手机「目标 → 实时画面」自行登录完成后再交回你继续处理。',
      '- 如果涉及发消息、下单、付款、取消订阅、删除重要数据等敏感动作，切勿自行执行，立即停下并在最终回复中清晰列出操作详情，请用户确认。',
      '- 最终请直接给出简洁、结构清晰的中文交付结果。',
    ].join('\n');

    try {
      const result = await callOpenClaw(prompt, `cca-task-${task.id}`, 300_000);
      const latest = (await getTask(task.id)) || task;
      if (latest.status === 'cancelled') return;
      latest.status = 'done';
      latest.result = result || '任务已完成。';
      latest.completedAt = Date.now();
      latest.steps = [
        ...(latest.steps || []).map((s) => (s.status === 'running' ? { ...s, status: 'done' } : s)),
        {
          id: `st-done-${Date.now()}`,
          label: '任务完成',
          status: 'done',
          detail: latest.result.slice(0, 80),
          at: Date.now(),
        },
      ];
      await saveTask(latest);
      if (latest.autoPush !== false) {
        await createInboxItem({
          id: `task-${task.id}`,
          title: `任务完成：${latest.title}`,
          body: latest.result.slice(0, 180),
          urgent: false,
        });
      }
      console.log(`[cca-hub] task done: ${task.id}`);
    } catch (err) {
      const latest = (await getTask(task.id)) || task;
      if (latest.status === 'cancelled') return;
      latest.status = 'failed';
      latest.error = err.message || '执行失败';
      latest.steps = [
        ...(latest.steps || []),
        {
          id: `st-err-${Date.now()}`,
          label: '执行中断',
          status: 'error',
          detail: latest.error.slice(0, 120),
          at: Date.now(),
        },
      ];
      await saveTask(latest);
      console.error(`[cca-hub] task failed: ${task.id}:`, latest.error);
    } finally {
      // If no other tasks need the VM, shorten remaining idle window to a short grace period.
      try {
        if (!(await hasActiveTasks()) && (await fetchCdpTargets())) {
          const graceDeadline = Date.now() - VM_IDLE_TIMEOUT_MS + VM_POST_TASK_GRACE_MS;
          if (getLastVmActivityAt() === 0 || getLastVmActivityAt() > graceDeadline) {
            setLastVmActivityAt(graceDeadline);
          }
        }
      } catch {
        // Ignore cleanup probe errors
      }
    }
  })();
}
