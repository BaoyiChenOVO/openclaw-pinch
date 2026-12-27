
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { CCA_ROOT, CONTEXT_DIR, ID_RE, INBOX_DIR, PLUGINS_DIR, PLUGIN_DATA_DIR, TASKS_DIR } from './config.mjs';
import { safeResolve } from './utils.mjs';

export const sseClients = new Set();

export function broadcastSse(eventName, payload) {
  if (sseClients.size === 0) return;
  const frame = `event: ${eventName}\ndata: ${JSON.stringify(payload ?? {})}\n\n`;
  for (const res of Array.from(sseClients)) {
    if (res.destroyed || res.writableEnded) {
      sseClients.delete(res);
      continue;
    }
    try {
      res.write(frame);
    } catch {
      sseClients.delete(res);
    }
  }
}

export function startWorkspaceWatcher() {
  const timers = new Map();
  const debounced = (key, fn, delayMs = 250) => {
    const prev = timers.get(key);
    if (prev) clearTimeout(prev);
    const t = setTimeout(() => {
      timers.delete(key);
      Promise.resolve(fn()).catch(() => {});
    }, delayMs);
    if (typeof t.unref === 'function') t.unref();
    timers.set(key, t);
  };

  const watchSafe = (label, dir, opts, handler) => {
    try {
      const watcher = fsSync.watch(dir, opts, (eventType, filename) => {
        try {
          handler(eventType, filename ? String(filename) : '');
        } catch {}
      });
      watcher.on('error', (err) => {
        console.warn(`[cca-hub] watch error (${label}):`, err?.message || err);
      });
      return true;
    } catch (err) {
      console.warn(`[cca-hub] watch unavailable (${label}):`, err?.message || err);
      return false;
    }
  };

  const okRecursive = watchSafe('plugins', PLUGINS_DIR, { recursive: true }, (_ev, filename) => {
    if (filename && filename.includes('.tmp')) return;
    debounced('plugins', () => broadcastSse('plugins.changed', { at: Date.now() }));
  });
  if (!okRecursive) {
    watchSafe('plugins-flat', PLUGINS_DIR, {}, () => {
      debounced('plugins', () => broadcastSse('plugins.changed', { at: Date.now() }));
    });
  }

  watchSafe('plugin-data', PLUGIN_DATA_DIR, {}, (_ev, filename) => {
    if (!filename || !filename.endsWith('.json') || filename.includes('.tmp')) return;
    const id = filename.slice(0, -5);
    if (!ID_RE.test(id)) return;
    debounced(`plugin-data:${id}`, async () => {
      const dataPath = safeResolve(PLUGIN_DATA_DIR, `${id}.json`);
      let stored;
      try {
        stored = JSON.parse(await fs.readFile(dataPath, 'utf8'));
      } catch {
        // Ignore transient partial writes; next debounced tick will read cleanly
        return;
      }
      const data = stored?.data && typeof stored.data === 'object' && !Array.isArray(stored.data)
        ? stored.data
        : {};
      broadcastSse('plugin.data', {
        pluginId: id,
        updatedAt: Number(stored?.updatedAt || Date.now()),
        data,
      });
    });
  });

  watchSafe('root', CCA_ROOT, {}, (_ev, filename) => {
    if (!filename || filename.includes('.tmp')) return;
    if (filename.includes('reminders.json')) {
      debounced('reminders', () => broadcastSse('reminders.changed', { at: Date.now() }));
    }
    if (filename.includes('plans.json')) {
      debounced('plans', () => broadcastSse('plans.changed', { at: Date.now() }));
    }
  });

  watchSafe('context', CONTEXT_DIR, {}, (_ev, filename) => {
    if (!filename || filename.includes('.tmp')) return;
    if (filename.includes('shipments.json')) {
      debounced('shipments', () => broadcastSse('shipments.changed', { at: Date.now() }));
    }
  });

  watchSafe('tasks', TASKS_DIR, {}, (_ev, filename) => {
    if (filename && filename.includes('.tmp')) return;
    debounced('tasks', () => broadcastSse('tasks.changed', { at: Date.now() }));
  });

  watchSafe('inbox', INBOX_DIR, {}, (_ev, filename) => {
    if (filename && (filename.includes('.tmp') || filename.startsWith('.'))) return;
    debounced('inbox', () => broadcastSse('inbox.changed', { at: Date.now() }));
  });
}
