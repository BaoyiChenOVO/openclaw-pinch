
import { CONNECTORS_PATH, DEFAULT_CONNECTORS } from './config.mjs';
import { readJsonFile } from './utils.mjs';

export function sanitizeConnectorConfig(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const out = {};
  for (const [k, v] of Object.entries(raw).slice(0, 16)) {
    const key = String(k || '').trim().slice(0, 40);
    if (!key) continue;
    out[key] = typeof v === 'string' ? v.trim().slice(0, 2048) : String(v ?? '').trim().slice(0, 2048);
  }
  return out;
}

export async function getConnectorById(id) {
  const items = await getConnectors();
  return items.find((it) => it.id === id) || null;
}

export async function getConnectors() {
  const saved = await readJsonFile(CONNECTORS_PATH, null);
  if (saved && Array.isArray(saved.items)) {
    const merged = saved.items.map((it) => {
      const def = DEFAULT_CONNECTORS.find((d) => d.id === it.id);
      const savedCfg = sanitizeConnectorConfig(it.config);
      const mergedCfg = def?.config
        ? { ...def.config, ...(savedCfg || {}) }
        : savedCfg;
      return {
        ...it,
        ...(def ? { category: def.category, name: it.name || def.name } : {}),
        ...(mergedCfg ? { config: mergedCfg } : {}),
      };
    });
    const existingIds = new Set(merged.map((it) => it.id));
    for (const def of DEFAULT_CONNECTORS) {
      if (!existingIds.has(def.id)) {
        merged.push({
          ...def,
          ...(def.config ? { config: { ...def.config } } : {}),
        });
      }
    }
    return merged;
  }
  return DEFAULT_CONNECTORS.map((d) => ({
    ...d,
    ...(d.config ? { config: { ...d.config } } : {}),
  }));
}
