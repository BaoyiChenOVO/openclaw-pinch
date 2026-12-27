import { PLANS_PATH } from './config.mjs';
import { broadcastSse } from './sse.mjs';
import { readJsonFile, writeJsonAtomic } from './utils.mjs';

const MAX_PLANS = 100;

export function normalizePlanTitle(title) {
  return String(title || '')
    .trim()
    .replace(/\s+/g, ' ')
    .toLowerCase();
}

function normalizePlanItem(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const title = String(raw.title || '').trim().slice(0, 120);
  if (!title) return null;
  const now = Date.now();
  const status = raw.status === 'done' ? 'done' : 'active';
  const priority = raw.priority === 'high' ? 'high' : 'normal';
  const source = raw.source === 'chat' ? 'chat' : 'manual';
  const item = {
    id: String(raw.id || `plan-${now}-${Math.random().toString(36).slice(2, 6)}`),
    title,
    priority,
    status,
    source,
    createdAt: Number(raw.createdAt || now),
    updatedAt: Number(raw.updatedAt || now),
  };
  const timeframe = String(raw.timeframe || '').trim().slice(0, 40);
  if (timeframe) item.timeframe = timeframe;
  const note = String(raw.note || '').trim().slice(0, 240);
  if (note) item.note = note;
  if (status === 'done' && raw.completedAt) {
    item.completedAt = Number(raw.completedAt);
  }
  return item;
}

function sortPlans(items) {
  return [...items].sort((a, b) => {
    if (a.status !== b.status) return a.status === 'active' ? -1 : 1;
    if (a.status === 'active') {
      if (a.priority !== b.priority) return a.priority === 'high' ? -1 : 1;
      return (b.updatedAt || 0) - (a.updatedAt || 0);
    }
    return (b.completedAt || b.updatedAt || 0) - (a.completedAt || a.updatedAt || 0);
  });
}

function capPlans(items) {
  if (items.length <= MAX_PLANS) return items;
  const active = items.filter((p) => p.status === 'active');
  const done = items.filter((p) => p.status === 'done');
  if (active.length >= MAX_PLANS) {
    return active.slice(0, MAX_PLANS);
  }
  return [...active, ...done.slice(0, MAX_PLANS - active.length)];
}

export async function listPlans() {
  const saved = await readJsonFile(PLANS_PATH, { items: [] });
  const rawList = Array.isArray(saved?.items) ? saved.items : [];
  const normalized = rawList.map(normalizePlanItem).filter(Boolean);
  return sortPlans(normalized);
}

export async function upsertPlan(input) {
  const title = String(input?.title || '').trim().slice(0, 120);
  if (!title) {
    throw Object.assign(new Error('title is required'), { status: 400 });
  }
  const items = await listPlans();
  const now = Date.now();
  const incomingId = input?.id ? String(input.id).trim() : '';
  const normTitle = normalizePlanTitle(title);
  const incomingStatus = input?.status === 'done' ? 'done' : 'active';

  let idx = incomingId ? items.findIndex((p) => p.id === incomingId) : -1;
  if (idx === -1 && incomingStatus === 'active') {
    idx = items.findIndex((p) => p.status === 'active' && normalizePlanTitle(p.title) === normTitle);
  }

  const timeframe = input?.timeframe !== undefined ? String(input.timeframe || '').trim().slice(0, 40) : undefined;
  const note = input?.note !== undefined ? String(input.note || '').trim().slice(0, 240) : undefined;
  const priority = input?.priority === 'high' ? 'high' : (input?.priority === 'normal' ? 'normal' : undefined);
  const source = input?.source === 'chat' ? 'chat' : (input?.source === 'manual' ? 'manual' : undefined);

  if (idx >= 0) {
    const prev = items[idx];
    const updated = {
      ...prev,
      title,
      priority: priority || prev.priority || 'normal',
      source: source || prev.source || 'manual',
      status: input?.status === 'done' || input?.status === 'active' ? input.status : prev.status,
      updatedAt: now,
    };
    const nextTimeframe = timeframe !== undefined ? timeframe : prev.timeframe;
    if (nextTimeframe) updated.timeframe = nextTimeframe;
    else delete updated.timeframe;
    const nextNote = note !== undefined ? note : prev.note;
    if (nextNote) updated.note = nextNote;
    else delete updated.note;
    if (updated.status === 'done') {
      updated.completedAt = Number(input?.completedAt || prev.completedAt || now);
    } else {
      delete updated.completedAt;
    }
    items[idx] = updated;
    const finalItems = capPlans(sortPlans(items));
    await writeJsonAtomic(PLANS_PATH, { items: finalItems, updatedAt: now });
    broadcastSse('plans.changed', { id: updated.id, at: now });
    return { item: updated, created: false };
  }

  const created = {
    id: incomingId || `plan-${now}-${Math.random().toString(36).slice(2, 6)}`,
    title,
    priority: priority || 'normal',
    status: incomingStatus,
    source: source || 'manual',
    createdAt: now,
    updatedAt: now,
  };
  if (timeframe) created.timeframe = timeframe;
  if (note) created.note = note;
  if (incomingStatus === 'done') created.completedAt = now;

  items.unshift(created);
  const finalItems = capPlans(sortPlans(items));
  await writeJsonAtomic(PLANS_PATH, { items: finalItems, updatedAt: now });
  broadcastSse('plans.changed', { id: created.id, at: now });
  return { item: created, created: true };
}

export async function togglePlanStatus(idOrTitle, nextStatus) {
  const key = String(idOrTitle || '').trim();
  if (!key) return null;
  const items = await listPlans();
  let target = items.find((p) => p.id === key);
  if (!target) {
    const norm = normalizePlanTitle(key);
    target = items.find((p) => normalizePlanTitle(p.title) === norm);
    if (!target && nextStatus === 'done') {
      target = items.find((p) => {
        if (p.status !== 'active') return false;
        const pNorm = normalizePlanTitle(p.title);
        return pNorm.includes(norm) || norm.includes(pNorm);
      });
    }
  }
  if (!target) return null;

  const resolvedStatus =
    nextStatus === 'active' || nextStatus === 'done'
      ? nextStatus
      : target.status === 'done'
        ? 'active'
        : 'done';
  const now = Date.now();
  target.status = resolvedStatus;
  target.updatedAt = now;
  if (resolvedStatus === 'done') {
    target.completedAt = now;
  } else {
    delete target.completedAt;
  }

  const finalItems = capPlans(sortPlans(items));
  await writeJsonAtomic(PLANS_PATH, { items: finalItems, updatedAt: now });
  broadcastSse('plans.changed', { id: target.id, status: target.status, at: now });
  return { item: target };
}

export async function deletePlan(id) {
  const key = String(id || '').trim();
  const items = await listPlans();
  const next = items.filter((p) => p.id !== key);
  await writeJsonAtomic(PLANS_PATH, { items: next, updatedAt: Date.now() });
  broadcastSse('plans.changed', { id: key, deleted: true, at: Date.now() });
  return { ok: true, id: key };
}
