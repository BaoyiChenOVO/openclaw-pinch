/**
 * Feishu (飞书) Open API & Webhook Bot connector.
 * Direct domestic HTTPS calls (proxy: null) with tenant token caching.
 */

const tokenCache = new Map();

async function feishuFetchJson(url, { method = 'GET', bodyObj = null, token = '', curlFetchOnce }) {
  const marker = '\n__CCA_META_CODE__:';
  const args = [
    '-sS',
    '--noproxy', '*',
    '--max-time', '8',
    '-X', method,
    '-H', 'Content-Type: application/json; charset=utf-8',
    '-w', `${marker}%{http_code}`,
  ];
  if (token) args.push('-H', `Authorization: Bearer ${token}`);
  if (bodyObj !== null) {
    args.push('--data-raw', JSON.stringify(bodyObj));
  }
  args.push('--', url);

  // Reuse injected helper when no POST body needed, else fallback to global execFile via curlFetchOnce signature
  if (method === 'GET' && !bodyObj && typeof curlFetchOnce === 'function') {
    const res = await curlFetchOnce(url, {
      proxy: null,
      headers: token ? [`Authorization: Bearer ${token}`] : [],
      timeoutSec: 8,
    });
    const parsed = JSON.parse(res.body || '{}');
    return { status: res.status, data: parsed };
  }

  const { execFile } = await import('node:child_process');
  const { promisify } = await import('node:util');
  const execFileAsync = promisify(execFile);
  const { stdout } = await execFileAsync('curl', args, { timeout: 10_000, maxBuffer: 2 * 1024 * 1024 });
  const text = String(stdout || '');
  const idx = text.lastIndexOf(marker);
  const rawBody = idx >= 0 ? text.slice(0, idx) : text;
  const status = idx >= 0 ? Number(text.slice(idx + marker.length).trim()) : 200;
  let data = {};
  try {
    data = JSON.parse(rawBody || '{}');
  } catch {}
  return { status, data };
}

async function getTenantAccessToken(appId, appSecret, curlFetchOnce) {
  const cached = tokenCache.get(appId);
  if (cached && cached.expiresAt > Date.now() + 60_000) {
    return cached.token;
  }
  const { data } = await feishuFetchJson(
    'https://open.feishu.cn/open-apis/auth/v3/tenant_access_token/internal',
    {
      method: 'POST',
      bodyObj: { app_id: appId, app_secret: appSecret },
      curlFetchOnce,
    }
  );
  if (data.code !== 0 || !data.tenant_access_token) {
    throw new Error(data.msg ? `飞书鉴权失败：${data.msg}` : '飞书 App ID / Secret 校验失败');
  }
  const expireSec = Math.max(300, Number(data.expire) || 7200);
  tokenCache.set(appId, {
    token: data.tenant_access_token,
    expiresAt: Date.now() + (expireSec - 300) * 1000,
  });
  return data.tenant_access_token;
}

export function isValidFeishuWebhook(url) {
  return /^https:\/\/open\.feishu\.cn\/open-apis\/bot\/v2\/hook\/[A-Za-z0-9-]+/.test(String(url || '').trim());
}

export async function testFeishu({ appId, appSecret, webhookUrl, curlFetchOnce }) {
  const id = String(appId || '').trim();
  const secret = String(appSecret || '').trim();
  const hook = String(webhookUrl || '').trim();
  if (!id && !secret && !hook) {
    return { ok: false, message: '请先填写飞书 App ID + Secret 或群机器人 Webhook' };
  }

  const notes = [];
  let ok = false;

  if (id && secret) {
    try {
      await getTenantAccessToken(id, secret, curlFetchOnce);
      notes.push('应用鉴权通过');
      ok = true;
    } catch (err) {
      return { ok: false, message: err?.message || '飞书应用鉴权失败' };
    }
  } else if (id || secret) {
    return { ok: false, message: 'App ID 和 App Secret 需要同时填写' };
  }

  if (hook) {
    if (!isValidFeishuWebhook(hook)) {
      return { ok: false, message: '飞书 Webhook 格式不正确（需以 https://open.feishu.cn/open-apis/bot/v2/hook/ 开头）' };
    }
    notes.push('Webhook 格式有效');
    ok = true;
  }

  return { ok, message: notes.join(' · ') || '配置有效' };
}

export async function getFeishuSummary({ appId, appSecret, calendarId = 'primary', curlFetchOnce }) {
  const id = String(appId || '').trim();
  const secret = String(appSecret || '').trim();
  if (!id || !secret) {
    return { ok: false, configured: false, events: [], tasks: [], error: '未配置飞书 App ID / Secret' };
  }

  const token = await getTenantAccessToken(id, secret, curlFetchOnce);
  const nowSec = Math.floor(Date.now() / 1000);
  const endSec = nowSec + 72 * 3600;
  const cal = encodeURIComponent(String(calendarId || 'primary').trim() || 'primary');

  const [evRes, taskRes] = await Promise.allSettled([
    feishuFetchJson(
      `https://open.feishu.cn/open-apis/calendar/v4/calendars/${cal}/events?start_time=${nowSec}&end_time=${endSec}&page_size=15`,
      { method: 'GET', token, curlFetchOnce }
    ),
    feishuFetchJson(
      'https://open.feishu.cn/open-apis/task/v2/tasks?completed=false&page_size=15',
      { method: 'GET', token, curlFetchOnce }
    ),
  ]);

  const events = [];
  if (evRes.status === 'fulfilled' && evRes.value?.data?.code === 0) {
    const items = evRes.value.data?.data?.items || [];
    for (const it of items) {
      if (it.status === 'cancelled') continue;
      const startTs = Number(it?.start_time?.timestamp || 0) * 1000;
      events.push({
        id: it.event_id || '',
        summary: String(it.summary || '飞书日程').trim(),
        startMs: startTs || 0,
        location: String(it?.location?.name || '').trim(),
      });
    }
    events.sort((a, b) => a.startMs - b.startMs);
  }

  const tasks = [];
  if (taskRes.status === 'fulfilled' && taskRes.value?.data?.code === 0) {
    const items = taskRes.value.data?.data?.items || [];
    for (const t of items) {
      const dueMs = Number(t?.due?.timestamp || 0);
      tasks.push({
        id: t.guid || '',
        summary: String(t.summary || '飞书任务').trim(),
        dueMs: dueMs > 1e11 ? dueMs : dueMs * 1000,
      });
    }
  }

  const lines = [];
  if (events.length > 0) {
    lines.push('飞书未来 72h 日程：');
    for (const e of events.slice(0, 6)) {
      const ts = e.startMs
        ? new Intl.DateTimeFormat('zh-CN', {
            timeZone: 'Asia/Shanghai',
            month: 'numeric',
            day: 'numeric',
            hour: '2-digit',
            minute: '2-digit',
            hour12: false,
          }).format(new Date(e.startMs))
        : '';
      lines.push(`- ${ts ? `[${ts}] ` : ''}${e.summary}${e.location ? `（${e.location}）` : ''}`);
    }
  }
  if (tasks.length > 0) {
    lines.push('飞书待办任务：');
    for (const t of tasks.slice(0, 6)) {
      lines.push(`- ${t.summary}`);
    }
  }

  const evErr = evRes.status === 'fulfilled' && evRes.value?.data?.code !== 0 ? evRes.value.data.msg : '';
  const taskErr = taskRes.status === 'fulfilled' && taskRes.value?.data?.code !== 0 ? taskRes.value.data.msg : '';
  const warnMsg = [evErr ? `日程:${evErr}` : '', taskErr ? `任务:${taskErr}` : ''].filter(Boolean).join('；');

  return {
    ok: true,
    configured: true,
    events,
    tasks,
    summaryText: lines.join('\n') || (warnMsg ? `飞书暂未读取到数据（请确认应用权限：${warnMsg}）` : '飞书近期暂无日程和待办任务'),
    ...(warnMsg ? { warning: warnMsg } : {}),
  };
}

export async function sendFeishuWebhook({ webhookUrl, title, text, curlFetchOnce }) {
  const hook = String(webhookUrl || '').trim();
  if (!isValidFeishuWebhook(hook)) {
    return { ok: false, message: '飞书 Webhook URL 无效' };
  }
  const contentText = [title ? `【${title}】` : '', String(text || '').trim()].filter(Boolean).join('\n');
  const { data } = await feishuFetchJson(hook, {
    method: 'POST',
    bodyObj: {
      msg_type: 'text',
      content: { text: contentText || '来自 CCA 的提醒' },
    },
    curlFetchOnce,
  });
  if (data.code === 0 || data.StatusCode === 0) {
    return { ok: true, message: '已发送到飞书群' };
  }
  return { ok: false, message: data.msg || data.StatusMessage || '发送飞书消息失败' };
}
