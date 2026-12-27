
import { CDP_URL, VM_IDLE_TIMEOUT_MS } from './config.mjs';
import { runOpenClawCli } from './openclaw.mjs';

let lastVmActivityAt = 0;
let vmStopInFlight = null;
let lastPreferredVmTabId = null;
let hasActiveTasksFn = async () => false;

export function registerVmHooks({ hasActiveTasks } = {}) {
  if (typeof hasActiveTasks === 'function') hasActiveTasksFn = hasActiveTasks;
}

export function getLastVmActivityAt() {
  return lastVmActivityAt;
}

export function setLastVmActivityAt(val) {
  lastVmActivityAt = Number(val || 0);
}

export function getLastPreferredVmTabId() {
  return lastPreferredVmTabId;
}

export function setLastPreferredVmTabId(val) {
  lastPreferredVmTabId = val || null;
}

export function touchVmActivity() {
  lastVmActivityAt = Date.now();
}

export async function stopVmBrowser(reason = 'manual') {
  if (vmStopInFlight) return vmStopInFlight;
  vmStopInFlight = (async () => {
    try {
      await runOpenClawCli(['browser', 'stop'], 15_000);
      lastVmActivityAt = 0;
      lastPreferredVmTabId = null;
      console.log(`[cca-hub] vm browser stopped (${reason})`);
    } catch (err) {
      console.warn(`[cca-hub] vm browser stop warning (${reason}):`, err.message);
      // Verify whether browser is still reachable
      const targets = await fetchCdpTargets();
      if (!targets) {
        lastVmActivityAt = 0;
        lastPreferredVmTabId = null;
      }
    } finally {
      vmStopInFlight = null;
    }
  })();
  return vmStopInFlight;
}

export function startVmIdleWatcher() {
  setInterval(async () => {
    try {
      const targets = await fetchCdpTargets();
      if (!targets) {
        lastVmActivityAt = 0;
        return;
      }
      if (await hasActiveTasksFn()) {
        touchVmActivity();
        return;
      }
      if (lastVmActivityAt === 0) {
        // First time noticing an externally started browser; give it one idle window.
        touchVmActivity();
        return;
      }
      if (Date.now() - lastVmActivityAt >= VM_IDLE_TIMEOUT_MS) {
        await stopVmBrowser('idle-timeout');
      }
    } catch (err) {
      console.error('[cca-hub] vm idle watcher error:', err.message);
    }
  }, 30_000).unref();
}

export async function fetchCdpTargets() {
  try {
    const resp = await fetch(`${CDP_URL}/json/list`, { signal: AbortSignal.timeout(2000) });
    if (!resp.ok) return null;
    const list = await resp.json();
    if (!Array.isArray(list)) return [];
    return list.filter((t) => t.type === 'page' && t.webSocketDebuggerUrl);
  } catch {
    return null;
  }
}


const vmMutedTabCache = new Map();

export function normalizeVmUrl(rawUrl) {
  const s = String(rawUrl || '').trim();
  if (!s) {
    throw Object.assign(new Error('url is required'), { status: 400 });
  }
  const candidate = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(s) ? s : `https://${s}`;
  let parsed;
  try {
    parsed = new URL(candidate);
  } catch {
    throw Object.assign(new Error('网址格式无效'), { status: 400 });
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw Object.assign(new Error('仅支持 http/https 网址'), { status: 400 });
  }
  return parsed.toString();
}

export async function fetchCdpBrowserWsUrl(timeoutMs = 2000) {
  try {
    const resp = await fetch(`${CDP_URL}/json/version`, { signal: AbortSignal.timeout(timeoutMs) });
    if (!resp.ok) return null;
    const data = await resp.json();
    return typeof data?.webSocketDebuggerUrl === 'string' && data.webSocketDebuggerUrl
      ? data.webSocketDebuggerUrl
      : null;
  } catch {
    return null;
  }
}

export async function ensureVmBrowserRunning() {
  const existing = await fetchCdpBrowserWsUrl(1500);
  if (existing) return existing;
  await runOpenClawCli(['browser', 'start'], 25_000);
  for (let i = 0; i < 15; i += 1) {
    const wsUrl = await fetchCdpBrowserWsUrl(1500);
    if (wsUrl) return wsUrl;
    await new Promise((r) => setTimeout(r, 200));
  }
  return null;
}

export async function openVmUrlFast(rawUrl) {
  const normalized = normalizeVmUrl(rawUrl);
  touchVmActivity();
  const browserWsUrl = await ensureVmBrowserRunning();
  if (browserWsUrl) {
    const created = await sendCdpCommand(browserWsUrl, 'Target.createTarget', { url: normalized }, 5000);
    const targetId = created?.targetId || null;
    if (targetId) {
      lastPreferredVmTabId = targetId;
      await sendCdpCommand(browserWsUrl, 'Target.activateTarget', { targetId }, 2500).catch(() => {});
      for (let i = 0; i < 5; i += 1) {
        const targets = await fetchCdpTargets();
        if (targets?.some((t) => t.id === targetId)) break;
        await new Promise((r) => setTimeout(r, 100));
      }
      return targetId;
    }
  }
  await runOpenClawCli(['browser', 'open', normalized], 35_000);
  return null;
}

export async function getVmStatus() {
  const targets = await fetchCdpTargets();
  if (!targets) {
    lastVmActivityAt = 0;
    lastPreferredVmTabId = null;
    return { running: false, tabs: [], activeTabId: null, idleInSeconds: null, idleTimeoutMs: VM_IDLE_TIMEOUT_MS };
  }
  const activeTask = await hasActiveTasksFn();
  let idleInSeconds = null;
  if (activeTask) {
    touchVmActivity();
  } else {
    if (lastVmActivityAt === 0) touchVmActivity();
    idleInSeconds = Math.max(0, Math.round((lastVmActivityAt + VM_IDLE_TIMEOUT_MS - Date.now()) / 1000));
  }
  const tabs = targets.map((t) => ({
    id: t.id,
    title: t.title || '新标签页',
    url: t.url || 'about:blank',
  }));
  let activeTabId = tabs[0]?.id || null;
  if (lastPreferredVmTabId && tabs.some((t) => t.id === lastPreferredVmTabId)) {
    activeTabId = lastPreferredVmTabId;
  } else {
    lastPreferredVmTabId = null;
  }
  return {
    running: true,
    tabs,
    activeTabId,
    idleInSeconds,
    idleTimeoutMs: VM_IDLE_TIMEOUT_MS,
  };
}

export async function resolveVmTarget(requestedTabId) {
  const targets = await fetchCdpTargets();
  if (!targets || targets.length === 0) return null;
  return (
    (requestedTabId && targets.find((t) => t.id === requestedTabId)) ||
    (lastPreferredVmTabId && targets.find((t) => t.id === lastPreferredVmTabId)) ||
    targets[0]
  );
}

export function runCdpCommands(wsUrl, commands, timeoutMs = 8000) {
  if (!Array.isArray(commands) || commands.length === 0) return Promise.resolve([]);
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    const results = new Array(commands.length);
    let idx = 0;
    let settled = false;
    const finish = (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { ws.close(); } catch {}
      if (err) reject(err);
      else resolve(results);
    };
    const timer = setTimeout(() => {
      const cur = commands[idx]?.method || 'unknown';
      finish(new Error(`CDP timeout: ${cur}`));
    }, timeoutMs);

    const sendNext = () => {
      if (idx >= commands.length) {
        finish(null);
        return;
      }
      const cmd = commands[idx];
      ws.send(JSON.stringify({ id: idx + 1, method: cmd.method, params: cmd.params || {} }));
    };

    ws.addEventListener('open', () => {
      sendNext();
    });
    ws.addEventListener('message', (event) => {
      if (settled) return;
      try {
        const msg = JSON.parse(String(event.data));
        if (msg.id !== idx + 1) return;
        if (msg.error) {
          finish(new Error(msg.error.message || 'CDP error'));
          return;
        }
        results[idx] = msg.result;
        idx += 1;
        sendNext();
      } catch (err) {
        finish(err);
      }
    });
    ws.addEventListener('error', () => {
      finish(new Error('CDP WebSocket error'));
    });
  });
}

export async function sendCdpCommand(wsUrl, method, params = {}, timeoutMs = 8000) {
  const results = await runCdpCommands(wsUrl, [{ method, params }], timeoutMs);
  return results[0];
}

export function buildKeyCommands(rawKey) {
  const key = String(rawKey || '').trim();
  const singleKeys = {
    Enter: { key: 'Enter', code: 'Enter', vk: 13, text: '\r' },
    Backspace: { key: 'Backspace', code: 'Backspace', vk: 8 },
    Tab: { key: 'Tab', code: 'Tab', vk: 9 },
    Escape: { key: 'Escape', code: 'Escape', vk: 27 },
    Space: { key: ' ', code: 'Space', vk: 32, text: ' ' },
    ArrowUp: { key: 'ArrowUp', code: 'ArrowUp', vk: 38 },
    ArrowDown: { key: 'ArrowDown', code: 'ArrowDown', vk: 40 },
    ArrowLeft: { key: 'ArrowLeft', code: 'ArrowLeft', vk: 37 },
    ArrowRight: { key: 'ArrowRight', code: 'ArrowRight', vk: 39 },
  };
  if (key === 'SelectAll') {
    return [
      { method: 'Input.dispatchKeyEvent', params: { type: 'rawKeyDown', key: 'a', code: 'KeyA', windowsVirtualKeyCode: 65, nativeVirtualKeyCode: 65, modifiers: 2 } },
      { method: 'Input.dispatchKeyEvent', params: { type: 'keyUp', key: 'a', code: 'KeyA', windowsVirtualKeyCode: 65, nativeVirtualKeyCode: 65, modifiers: 2 } },
    ];
  }
  if (key === 'Clear') {
    return [
      { method: 'Input.dispatchKeyEvent', params: { type: 'rawKeyDown', key: 'a', code: 'KeyA', windowsVirtualKeyCode: 65, nativeVirtualKeyCode: 65, modifiers: 2 } },
      { method: 'Input.dispatchKeyEvent', params: { type: 'keyUp', key: 'a', code: 'KeyA', windowsVirtualKeyCode: 65, nativeVirtualKeyCode: 65, modifiers: 2 } },
      { method: 'Input.dispatchKeyEvent', params: { type: 'rawKeyDown', key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8, nativeVirtualKeyCode: 8 } },
      { method: 'Input.dispatchKeyEvent', params: { type: 'keyUp', key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8, nativeVirtualKeyCode: 8 } },
    ];
  }
  const spec = singleKeys[key];
  if (!spec) return null;
  const cmds = [
    {
      method: 'Input.dispatchKeyEvent',
      params: {
        type: 'rawKeyDown',
        key: spec.key,
        code: spec.code,
        windowsVirtualKeyCode: spec.vk,
        nativeVirtualKeyCode: spec.vk,
        ...(spec.text ? { text: spec.text, unmodifiedText: spec.text } : {}),
      },
    },
  ];
  if (spec.text) {
    cmds.push({
      method: 'Input.dispatchKeyEvent',
      params: {
        type: 'char',
        key: spec.key,
        code: spec.code,
        text: spec.text,
        unmodifiedText: spec.text,
        windowsVirtualKeyCode: spec.vk,
        nativeVirtualKeyCode: spec.vk,
      },
    });
  }
  cmds.push({
    method: 'Input.dispatchKeyEvent',
    params: {
      type: 'keyUp',
      key: spec.key,
      code: spec.code,
      windowsVirtualKeyCode: spec.vk,
      nativeVirtualKeyCode: spec.vk,
    },
  });
  return cmds;
}

export function buildClickProbeExpression() {
  return `(() => {
    window.__ccaClickHit = false;
    if (window.__ccaClickProbeHandler) {
      for (const t of ['pointerdown', 'mousedown', 'click']) {
        window.removeEventListener(t, window.__ccaClickProbeHandler, true);
      }
    }
    const h = () => { window.__ccaClickHit = true; };
    window.__ccaClickProbeHandler = h;
    for (const t of ['pointerdown', 'mousedown', 'click']) {
      window.addEventListener(t, h, true);
    }
  })()`;
}

export function buildDomClickExpression(x, y, clickCount = 1) {
  return `(() => {
    const cdpHit = Boolean(window.__ccaClickHit);
    if (window.__ccaClickProbeHandler) {
      for (const t of ['pointerdown', 'mousedown', 'click']) {
        window.removeEventListener(t, window.__ccaClickProbeHandler, true);
      }
      delete window.__ccaClickProbeHandler;
    }
    delete window.__ccaClickHit;

    const isTextLike = (el) => {
      if (!el) return false;
      const tag = el.tagName;
      if (tag === 'TEXTAREA') return !el.disabled && !el.readOnly;
      if (tag === 'INPUT') {
        const type = String(el.type || 'text').toLowerCase();
        return !['button','submit','reset','checkbox','radio','file','range','color','image','hidden'].includes(type) && !el.disabled && !el.readOnly;
      }
      return Boolean(el.isContentEditable);
    };

    const hitAt = (px, py) => {
      let el = document.elementFromPoint(px, py);
      let guard = 0;
      while (el && el.shadowRoot && guard < 8) {
        const inner = el.shadowRoot.elementFromPoint(px, py);
        if (!inner || inner === el) break;
        el = inner;
        guard += 1;
      }
      return el;
    };

    const curActive = document.activeElement;
    if (cdpHit) {
      return JSON.stringify({
        mode: 'cdp',
        tag: curActive?.tagName || '',
        focusedInput: isTextLike(curActive),
        placeholder: curActive?.placeholder || '',
      });
    }

    const rawEl = hitAt(${x}, ${y});
    if (!rawEl) {
      return JSON.stringify({ mode: 'dom', tag: '', focusedInput: false, placeholder: '' });
    }

    const interactive = rawEl.closest?.('input,textarea,select,[contenteditable="true"],[contenteditable=""],button,a,[role="button"],[tabindex]') || rawEl;
    const focusTarget = isTextLike(rawEl) ? rawEl : (isTextLike(interactive) ? interactive : interactive);

    const makePointer = (type, buttons) => {
      try {
        return new PointerEvent(type, {
          bubbles: true,
          cancelable: true,
          composed: true,
          view: window,
          clientX: ${x},
          clientY: ${y},
          button: 0,
          buttons,
          pointerId: 1,
          pointerType: 'mouse',
          isPrimary: true,
        });
      } catch {
        return new MouseEvent(type, {
          bubbles: true,
          cancelable: true,
          composed: true,
          view: window,
          clientX: ${x},
          clientY: ${y},
          button: 0,
          buttons,
        });
      }
    };

    const makeMouse = (type, buttons, detail) =>
      new MouseEvent(type, {
        bubbles: true,
        cancelable: true,
        composed: true,
        view: window,
        clientX: ${x},
        clientY: ${y},
        button: 0,
        buttons,
        detail,
      });

    const fireOnce = (detail) => {
      rawEl.dispatchEvent(makePointer('pointerover', 0));
      rawEl.dispatchEvent(makePointer('pointerenter', 0));
      rawEl.dispatchEvent(makeMouse('mouseover', 0, detail));
      rawEl.dispatchEvent(makePointer('pointerdown', 1));
      rawEl.dispatchEvent(makeMouse('mousedown', 1, detail));
      try {
        if (typeof focusTarget.focus === 'function') {
          focusTarget.focus({ preventScroll: true });
        }
        if (isTextLike(focusTarget) && focusTarget.tagName === 'INPUT' && typeof focusTarget.setSelectionRange === 'function') {
          const type = String(focusTarget.type || 'text').toLowerCase();
          if (['text','tel','search','url','email','password'].includes(type)) {
            const len = String(focusTarget.value || '').length;
            focusTarget.setSelectionRange(len, len);
          }
        }
      } catch {}
      rawEl.dispatchEvent(makePointer('pointerup', 0));
      rawEl.dispatchEvent(makeMouse('mouseup', 0, detail));
      rawEl.dispatchEvent(makeMouse('click', 0, detail));
    };

    fireOnce(1);
    if (${clickCount} >= 2) {
      fireOnce(2);
      rawEl.dispatchEvent(makeMouse('dblclick', 0, 2));
    }

    const activeAfter = document.activeElement;
    return JSON.stringify({
      mode: 'dom',
      tag: (activeAfter && activeAfter !== document.body ? activeAfter.tagName : rawEl.tagName) || '',
      focusedInput: isTextLike(activeAfter) || isTextLike(focusTarget),
      placeholder: activeAfter?.placeholder || focusTarget?.placeholder || '',
    });
  })()`;
}

export function buildKeyProbeExpression() {
  return `(() => {
    window.__ccaKeyHit = false;
    if (window.__ccaKeyProbeHandler) {
      window.removeEventListener('keydown', window.__ccaKeyProbeHandler, true);
    }
    const h = () => { window.__ccaKeyHit = true; };
    window.__ccaKeyProbeHandler = h;
    window.addEventListener('keydown', h, true);
  })()`;
}

export function buildDomKeyFallbackExpression(key) {
  const safeKey = JSON.stringify(String(key || '').trim());
  return `(() => {
    const key = ${safeKey};
    const cdpHit = Boolean(window.__ccaKeyHit);
    if (window.__ccaKeyProbeHandler) {
      window.removeEventListener('keydown', window.__ccaKeyProbeHandler, true);
      delete window.__ccaKeyProbeHandler;
    }
    delete window.__ccaKeyHit;
    if (cdpHit) return JSON.stringify({ mode: 'cdp', key });

    const el = document.activeElement;
    const setNativeValue = (node, val) => {
      const proto = node.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      const desc = Object.getOwnPropertyDescriptor(proto, 'value');
      if (desc && typeof desc.set === 'function') desc.set.call(node, val);
      else node.value = val;
      node.dispatchEvent(new Event('input', { bubbles: true, cancelable: true }));
    };
    const isEditableInput = (node) =>
      node && (node.tagName === 'INPUT' || node.tagName === 'TEXTAREA') && !node.disabled && !node.readOnly;

    const fireKey = (target, spec) => {
      if (!target) return true;
      const init = {
        key: spec.key,
        code: spec.code,
        keyCode: spec.vk,
        which: spec.vk,
        bubbles: true,
        cancelable: true,
        composed: true,
      };
      const kdOk = target.dispatchEvent(new KeyboardEvent('keydown', init));
      if (spec.keypress) target.dispatchEvent(new KeyboardEvent('keypress', init));
      target.dispatchEvent(new KeyboardEvent('keyup', init));
      return kdOk;
    };

    if (key === 'SelectAll') {
      if (isEditableInput(el) && typeof el.select === 'function') el.select();
      else if (el && el.isContentEditable) {
        const range = document.createRange();
        range.selectNodeContents(el);
        const sel = window.getSelection();
        sel?.removeAllRanges();
        sel?.addRange(range);
      }
      return JSON.stringify({ mode: 'dom', key });
    }

    if (key === 'Clear') {
      if (isEditableInput(el)) {
        setNativeValue(el, '');
      } else if (el && el.isContentEditable) {
        el.textContent = '';
        el.dispatchEvent(new Event('input', { bubbles: true }));
      }
      return JSON.stringify({ mode: 'dom', key });
    }

    if (key === 'Backspace') {
      fireKey(el || document.body, { key: 'Backspace', code: 'Backspace', vk: 8 });
      if (isEditableInput(el)) {
        const v = String(el.value || '');
        let start = v.length;
        let end = v.length;
        try {
          if (typeof el.selectionStart === 'number') start = el.selectionStart;
          if (typeof el.selectionEnd === 'number') end = el.selectionEnd;
        } catch {}
        let next = v;
        let caret = start;
        if (start !== end) {
          next = v.slice(0, start) + v.slice(end);
          caret = start;
        } else if (start > 0) {
          next = v.slice(0, start - 1) + v.slice(start);
          caret = start - 1;
        }
        setNativeValue(el, next);
        try {
          if (typeof el.setSelectionRange === 'function') el.setSelectionRange(caret, caret);
        } catch {}
      } else if (el && el.isContentEditable) {
        try { document.execCommand('delete', false); } catch {}
      }
      return JSON.stringify({ mode: 'dom', key });
    }

    if (key === 'Enter') {
      const notPrevented = fireKey(el || document.body, { key: 'Enter', code: 'Enter', vk: 13, keypress: true });
      if (notPrevented && el?.form) {
        try {
          if (typeof el.form.requestSubmit === 'function') el.form.requestSubmit();
          else el.form.submit();
        } catch {}
      }
      return JSON.stringify({ mode: 'dom', key });
    }

    if (key === 'Escape') {
      fireKey(el || document.body, { key: 'Escape', code: 'Escape', vk: 27 });
      return JSON.stringify({ mode: 'dom', key });
    }

    if (key === 'Space') {
      const notPrevented = fireKey(el || document.body, { key: ' ', code: 'Space', vk: 32, keypress: true });
      if (notPrevented && isEditableInput(el)) {
        const v = String(el.value || '');
        const start = typeof el.selectionStart === 'number' ? el.selectionStart : v.length;
        const end = typeof el.selectionEnd === 'number' ? el.selectionEnd : v.length;
        setNativeValue(el, v.slice(0, start) + ' ' + v.slice(end));
        try { el.setSelectionRange(start + 1, start + 1); } catch {}
      }
      return JSON.stringify({ mode: 'dom', key });
    }

    if (key === 'Tab') {
      const notPrevented = fireKey(el || document.body, { key: 'Tab', code: 'Tab', vk: 9 });
      if (notPrevented) {
        const selector = 'input:not([disabled]):not([type="hidden"]),textarea:not([disabled]),select:not([disabled]),button:not([disabled]),a[href],[tabindex]:not([tabindex="-1"])';
        const candidates = [...document.querySelectorAll(selector)].filter((node) => {
          const r = node.getBoundingClientRect();
          const cs = getComputedStyle(node);
          return r.width > 0 && r.height > 0 && cs.visibility !== 'hidden' && cs.display !== 'none';
        });
        if (candidates.length > 0) {
          const idx = candidates.indexOf(el);
          const next = candidates[(idx + 1) % candidates.length];
          next?.focus?.();
        }
      }
      return JSON.stringify({ mode: 'dom', key });
    }

    const arrowVk = { ArrowUp: 38, ArrowDown: 40, ArrowLeft: 37, ArrowRight: 39 };
    if (arrowVk[key]) {
      fireKey(el || document.body, { key, code: key, vk: arrowVk[key] });
      return JSON.stringify({ mode: 'dom', key });
    }

    return JSON.stringify({ mode: 'dom', key });
  })()`;
}

export function buildDomInsertTextFallbackExpression(text, beforeValueJson) {
  const safeText = JSON.stringify(String(text || ''));
  return `(() => {
    const text = ${safeText};
    const beforeVal = ${beforeValueJson};
    const el = document.activeElement;
    if (!el) return JSON.stringify({ mode: 'none' });
    const isInput = (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA') && !el.disabled && !el.readOnly;
    if (!isInput) return JSON.stringify({ mode: 'cdp' });
    const curVal = String(el.value || '');
    if (beforeVal !== null && curVal !== beforeVal) {
      return JSON.stringify({ mode: 'cdp' });
    }
    let start = curVal.length;
    let end = curVal.length;
    try {
      if (typeof el.selectionStart === 'number') start = el.selectionStart;
      if (typeof el.selectionEnd === 'number') end = el.selectionEnd;
    } catch {}
    const next = curVal.slice(0, start) + text + curVal.slice(end);
    const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    const desc = Object.getOwnPropertyDescriptor(proto, 'value');
    if (desc && typeof desc.set === 'function') desc.set.call(el, next);
    else el.value = next;
    el.dispatchEvent(new Event('input', { bubbles: true, cancelable: true }));
    el.dispatchEvent(new Event('change', { bubbles: true, cancelable: true }));
    try {
      if (typeof el.setSelectionRange === 'function') el.setSelectionRange(start + text.length, start + text.length);
    } catch {}
    return JSON.stringify({ mode: 'dom' });
  })()`;
}

export function buildWheelProbeExpression() {
  return `(() => {
    window.__ccaWheelHit = false;
    if (window.__ccaWheelProbeHandler) {
      window.removeEventListener('wheel', window.__ccaWheelProbeHandler, true);
    }
    const h = () => { window.__ccaWheelHit = true; };
    window.__ccaWheelProbeHandler = h;
    window.addEventListener('wheel', h, true);
  })()`;
}

export function buildDomScrollFallbackExpression(x, y, deltaX, deltaY) {
  return `(() => {
    const cdpHit = Boolean(window.__ccaWheelHit);
    if (window.__ccaWheelProbeHandler) {
      window.removeEventListener('wheel', window.__ccaWheelProbeHandler, true);
      delete window.__ccaWheelProbeHandler;
    }
    delete window.__ccaWheelHit;
    if (cdpHit) return JSON.stringify({ mode: 'cdp' });

    let el = document.elementFromPoint(${x}, ${y});
    let scroller = null;
    while (el && el !== document.body && el !== document.documentElement) {
      const cs = getComputedStyle(el);
      const canY = (cs.overflowY === 'auto' || cs.overflowY === 'scroll') && el.scrollHeight > el.clientHeight + 2;
      const canX = (cs.overflowX === 'auto' || cs.overflowX === 'scroll') && el.scrollWidth > el.clientWidth + 2;
      if ((${deltaY} !== 0 && canY) || (${deltaX} !== 0 && canX)) {
        scroller = el;
        break;
      }
      el = el.parentElement;
    }
    if (!scroller) scroller = document.scrollingElement || document.documentElement;
    if (scroller && typeof scroller.scrollBy === 'function') {
      scroller.scrollBy({ left: ${deltaX}, top: ${deltaY}, behavior: 'auto' });
    } else {
      window.scrollBy(${deltaX}, ${deltaY});
    }
    return JSON.stringify({ mode: 'dom' });
  })()`;
}

export function muteCdpTab(target) {
  if (!target?.id || !target?.webSocketDebuggerUrl) return;
  const cacheKey = `${target.id}:${target.url || ''}`;
  const now = Date.now();
  const prevAt = vmMutedTabCache.get(cacheKey) || 0;
  if (now - prevAt < 10_000) return;
  vmMutedTabCache.set(cacheKey, now);
  if (vmMutedTabCache.size > 40) {
    for (const [k, ts] of vmMutedTabCache.entries()) {
      if (now - ts > 60_000) vmMutedTabCache.delete(k);
    }
  }
  const expression = `(() => { try { document.querySelectorAll('video,audio').forEach((el) => { el.muted = true; el.volume = 0; }); } catch {} })()`;
  sendCdpCommand(target.webSocketDebuggerUrl, 'Runtime.evaluate', { expression }, 2500).catch(() => {});
}
