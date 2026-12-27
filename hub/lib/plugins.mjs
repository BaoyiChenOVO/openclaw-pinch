
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  CONTEXT_DIR,
  ECOSYSTEM_EVENTS_LOG,
  ID_RE,
  KNOWN_PERMISSIONS,
  MAX_HTML_BYTES,
  PLUGINS_DIR,
} from './config.mjs';
import { safeResolve } from './utils.mjs';

export function normalizePermissions(raw) {
  if (!Array.isArray(raw)) return [];
  const seen = new Set();
  for (const p of raw) {
    if (typeof p === 'string' && KNOWN_PERMISSIONS.has(p)) {
      seen.add(p);
    }
  }
  return Array.from(seen);
}

export const SUBSCRIPTION_RE = /^[a-z0-9][a-z0-9.*:_-]{0,47}$/;
export const ECO_TOPIC_RE = /^[a-z0-9][a-z0-9._:-]{1,64}$/;
export const MAX_ECOSYSTEM_LOG_LINES = 200;

export function normalizeStringList(raw, { maxItems = 16, maxLen = 48, pattern = null, lower = false } = {}) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  const seen = new Set();
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    let val = item.trim().slice(0, maxLen);
    if (lower) val = val.toLowerCase();
    if (!val || (pattern && !pattern.test(val)) || seen.has(val)) continue;
    seen.add(val);
    out.push(val);
    if (out.length >= maxItems) break;
  }
  return out;
}

export function validateManifest(manifest, expectedId) {
  if (!manifest || typeof manifest !== 'object') {
    throw new Error('manifest must be an object');
  }
  const id = String(manifest.id || '').trim();
  if (!ID_RE.test(id)) {
    throw new Error(`invalid plugin id: ${id}`);
  }
  if (expectedId && id !== expectedId) {
    throw new Error(`manifest id "${id}" does not match folder "${expectedId}"`);
  }
  const name = String(manifest.name || '').trim();
  if (!name) {
    throw new Error('manifest.name is required');
  }
  const entry = String(manifest.entry || 'index.html').trim() || 'index.html';
  if (path.isAbsolute(entry) || entry.includes('..') || entry.includes('/') || entry.includes('\\')) {
    throw new Error(`invalid entry filename: ${entry}`);
  }
  const placement = manifest.placement === 'page' ? 'page' : 'card';
  const subscriptions = normalizeStringList(manifest.subscriptions, {
    maxItems: 20,
    maxLen: 48,
    pattern: SUBSCRIPTION_RE,
    lower: true,
  });
  const capabilities = normalizeStringList(manifest.capabilities, {
    maxItems: 16,
    maxLen: 48,
  });
  const dataSchema = typeof manifest.dataSchema === 'string' && manifest.dataSchema.trim()
    ? manifest.dataSchema.trim().slice(0, 600)
    : undefined;
  return {
    id,
    name: name.slice(0, 60),
    description: String(manifest.description || '').trim().slice(0, 200),
    version: String(manifest.version || '1.0.0').trim().slice(0, 32),
    placement,
    permissions: normalizePermissions(manifest.permissions),
    ...(subscriptions.length > 0 ? { subscriptions } : {}),
    ...(capabilities.length > 0 ? { capabilities } : {}),
    ...(dataSchema ? { dataSchema } : {}),
    icon: typeof manifest.icon === 'string' ? manifest.icon.trim().slice(0, 32) : undefined,
    author: String(manifest.author || 'OpenClaw').trim().slice(0, 40),
    entry,
  };
}

export async function readPluginDir(id) {
  if (!ID_RE.test(id)) throw new Error(`invalid folder name: ${id}`);
  const dir = safeResolve(PLUGINS_DIR, id);
  const manifestPath = safeResolve(dir, 'manifest.json');
  const [manifestRaw, manifestStat] = await Promise.all([
    fs.readFile(manifestPath, 'utf8'),
    fs.stat(manifestPath),
  ]);
  const manifest = validateManifest(JSON.parse(manifestRaw), id);
  const entryPath = safeResolve(dir, manifest.entry);
  const [htmlBuf, entryStat] = await Promise.all([
    fs.readFile(entryPath),
    fs.stat(entryPath),
  ]);
  if (htmlBuf.length > MAX_HTML_BYTES) {
    throw new Error(`entry HTML exceeds ${MAX_HTML_BYTES} bytes`);
  }
  const updatedAt = Math.max(Math.round(manifestStat.mtimeMs), Math.round(entryStat.mtimeMs));
  return {
    id: manifest.id,
    name: manifest.name,
    description: manifest.description,
    version: manifest.version,
    placement: manifest.placement,
    permissions: manifest.permissions,
    ...(manifest.subscriptions ? { subscriptions: manifest.subscriptions } : {}),
    ...(manifest.capabilities ? { capabilities: manifest.capabilities } : {}),
    ...(manifest.dataSchema ? { dataSchema: manifest.dataSchema } : {}),
    icon: manifest.icon,
    author: manifest.author,
    updatedAt,
    html: htmlBuf.toString('utf8'),
  };
}

export function matchSubscriptionPattern(pattern, topic) {
  const p = String(pattern || '').trim().toLowerCase();
  const t = String(topic || '').trim().toLowerCase();
  if (!p || !t) return false;
  if (p === '*' || p === t) return true;
  if (p.endsWith('.*')) {
    const prefix = p.slice(0, -1);
    return t.startsWith(prefix) || t === p.slice(0, -2);
  }
  if (p.endsWith(':*')) {
    const prefix = p.slice(0, -1);
    return t.startsWith(prefix) || t === p.slice(0, -2);
  }
  if (p.endsWith('*')) {
    return t.startsWith(p.slice(0, -1));
  }
  return t.startsWith(`${p}.`) || t.startsWith(`${p}:`);
}

export function matchPluginSubscriptions(plugins, topics) {
  if (!Array.isArray(plugins) || !Array.isArray(topics) || topics.length === 0) return [];
  return plugins.filter((plugin) => {
    const subs = Array.isArray(plugin?.subscriptions) ? plugin.subscriptions : [];
    if (subs.length === 0) return false;
    return subs.some((pat) => topics.some((topic) => matchSubscriptionPattern(pat, topic)));
  });
}

export async function appendEcosystemEvent(record) {
  await fs.mkdir(CONTEXT_DIR, { recursive: true });
  let lines = [];
  try {
    const raw = await fs.readFile(ECOSYSTEM_EVENTS_LOG, 'utf8');
    lines = raw.split(/\r?\n/).filter(Boolean);
  } catch {}
  lines.push(JSON.stringify(record));
  if (lines.length > MAX_ECOSYSTEM_LOG_LINES) {
    lines = lines.slice(-MAX_ECOSYSTEM_LOG_LINES);
  }
  const tmp = `${ECOSYSTEM_EVENTS_LOG}.tmp-${Date.now()}`;
  await fs.writeFile(tmp, lines.join('\n') + '\n', 'utf8');
  await fs.rename(tmp, ECOSYSTEM_EVENTS_LOG);
}

export async function listPlugins() {
  const plugins = [];
  const errors = [];
  let entries = [];
  try {
    entries = await fs.readdir(PLUGINS_DIR, { withFileTypes: true });
  } catch {
    return { plugins, errors };
  }
  for (const ent of entries) {
    if (!ent.isDirectory() || ent.name.startsWith('.')) continue;
    try {
      plugins.push(await readPluginDir(ent.name));
    } catch (err) {
      errors.push({ id: ent.name, error: err.message });
    }
  }
  plugins.sort((a, b) => b.updatedAt - a.updatedAt);
  return { plugins, errors };
}
