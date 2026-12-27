import React, { useEffect, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  ExternalLink,
  Eye,
  EyeOff,
  MapPin,
  Pause,
  Play,
  RefreshCw,
  Save,
  SkipBack,
  SkipForward,
} from 'lucide-react';
import { ccaBridge } from '../bridge/ccaBridge';
import type {
  CloudConnectorItem,
  CcaSettings,
  NowPlayingInfo,
  PermissionsStatus,
} from '../types/cca';
import {
  refreshShipments,
  regeoLocation,
  testAmapConnector,
  testExpress,
  testFeishu,
  testGitHub,
  testQWeather,
  testRss,
  testSteam,
} from '../services/hub';

interface ConnectorConfigPanelProps {
  conn: CloudConnectorItem;
  settings: CcaSettings;
  permissions: PermissionsStatus;
  onRefreshPermissions: () => void;
  onSaveConfig: (connId: string, config: Record<string, string>, account?: string) => void;
  onRefreshShipments?: () => void;
  onToast: (msg: string) => void;
}

export function isConnectorConfigurable(id: string): boolean {
  return [
    'amap',
    'qweather',
    'feishu',
    'express-track',
    'netease-music',
    'github',
    'rss',
    'steam',
    'travel-ride',
  ].includes(id);
}

export function getConnectorStatusBadge(
  conn: CloudConnectorItem,
  permissions: PermissionsStatus
): { ok: boolean; text: string } | null {
  if (conn.access === 'off') return { ok: false, text: '已关闭' };
  const cfg = conn.config || {};
  switch (conn.id) {
    case 'amap':
      return cfg.apiKey
        ? { ok: true, text: '已配置 Key' }
        : { ok: false, text: '未配置 Key' };
    case 'qweather':
      return cfg.apiKey
        ? { ok: true, text: '已配置' }
        : { ok: false, text: '未配置' };
    case 'feishu':
      return (cfg.appId && cfg.appSecret) || cfg.webhookUrl
        ? { ok: true, text: '已配置' }
        : { ok: false, text: '未配置' };
    case 'express-track':
      return cfg.key && cfg.customer
        ? { ok: true, text: '已配置 API' }
        : { ok: false, text: '仅短信提取' };
    case 'netease-music':
      return permissions.notificationListener
        ? { ok: true, text: '已授权' }
        : { ok: false, text: '需通知权限' };
    case 'github':
      return cfg.token || cfg.repos
        ? { ok: true, text: '已配置' }
        : { ok: false, text: '未配置' };
    case 'rss':
      return cfg.urls
        ? { ok: true, text: '已订阅' }
        : { ok: false, text: '未订阅' };
    case 'steam':
      return cfg.watchAppIds || cfg.steamId
        ? { ok: true, text: '已关注' }
        : { ok: false, text: '未配置' };
    case 'travel-ride':
      return { ok: true, text: cfg.preferredRide === 'amap' ? '高德打车' : '滴滴优先' };
    case 'food-pickup':
      return { ok: true, text: '锁屏大字' };
    default:
      return null;
  }
}

const SecretInput: React.FC<{
  value: string;
  onChange: (v: string) => void;
  placeholder: string;
}> = ({ value, onChange, placeholder }) => {
  const [show, setShow] = useState(false);
  return (
    <div className="relative">
      <input
        type={show ? 'text' : 'password'}
        className="cca-field pr-10 text-[13px]"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        autoComplete="off"
      />
      <button
        type="button"
        className="absolute right-2 top-1/2 -translate-y-1/2 p-1 text-[var(--text-muted)]"
        aria-label={show ? '隐藏' : '显示'}
        onClick={() => setShow((v) => !v)}
      >
        {show ? <EyeOff size={15} /> : <Eye size={15} />}
      </button>
    </div>
  );
};

export const ConnectorConfigPanel: React.FC<ConnectorConfigPanelProps> = ({
  conn,
  settings,
  permissions,
  onRefreshPermissions,
  onSaveConfig,
  onRefreshShipments,
  onToast,
}) => {
  const [draft, setDraft] = useState<Record<string, string>>(() => ({ ...(conn.config || {}) }));
  const [testing, setTesting] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [nowPlaying, setNowPlaying] = useState<NowPlayingInfo | null>(null);

  const configSig = JSON.stringify(conn.config || {});

  useEffect(() => {
    setDraft({ ...(conn.config || {}) });
    setMsg(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [conn.id, configSig]);

  useEffect(() => {
    if (conn.id === 'netease-music') {
      ccaBridge.getNowPlaying().then(setNowPlaying).catch(() => {});
    }
  }, [conn.id]);

  const setField = (k: string, v: string) => {
    setDraft((prev) => ({ ...prev, [k]: v }));
    setMsg(null);
  };

  const runTest = async (fn: () => Promise<{ ok: boolean; message: string }>) => {
    setTesting(true);
    setMsg(null);
    try {
      const res = await fn();
      setMsg({ ok: res.ok, text: res.message });
    } catch (err) {
      setMsg({ ok: false, text: err instanceof Error ? err.message : '测试失败' });
    } finally {
      setTesting(false);
    }
  };

  const renderStatusMsg = () =>
    msg ? (
      <div className={`text-[12px] flex items-center gap-1.5 ${msg.ok ? 'text-[var(--ok)]' : 'text-[var(--danger)]'}`}>
        {msg.ok ? <CheckCircle2 size={13} className="shrink-0" /> : <AlertCircle size={13} className="shrink-0" />}
        <span>{msg.text}</span>
      </div>
    ) : null;

  if (conn.id === 'amap') {
    return (
      <div className="pt-2.5 border-t border-[var(--border)] flex flex-col gap-2.5">
        <div className="flex flex-wrap items-center gap-1.5 text-[11.5px]">
          <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full ${conn.config?.apiKey ? 'bg-[var(--ok-soft)] text-[var(--ok)]' : 'bg-[var(--surface-elevated)] text-[var(--text-muted)]'}`}>
            {conn.config?.apiKey ? <CheckCircle2 size={11} /> : <AlertCircle size={11} />}
            {conn.config?.apiKey ? '已配置 Key' : '未配置 Key'}
          </span>
          <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full ${permissions.location ? 'bg-[var(--ok-soft)] text-[var(--ok)]' : 'bg-[var(--surface-elevated)] text-[var(--text-muted)]'}`}>
            <MapPin size={11} />
            {permissions.location ? '定位已授权' : '未授权定位'}
          </span>
        </div>
        <SecretInput
          value={draft.apiKey || ''}
          onChange={(v) => setField('apiKey', v)}
          placeholder="填入高德 Web 服务 Key"
        />
        <input
          type="text"
          className="cca-field text-[13px]"
          value={draft.defaultCity || ''}
          onChange={(e) => setField('defaultCity', e.target.value)}
          placeholder="默认城市（可选，例如：上海 / 北京）"
        />
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            className="cca-btn-primary py-1.5 px-3 text-[12.5px]"
            onClick={() => {
              const apiKey = (draft.apiKey || '').trim();
              const defaultCity = (draft.defaultCity || '').trim();
              onSaveConfig(conn.id, { apiKey, defaultCity }, defaultCity || (apiKey ? 'Web 服务已配置' : ''));
              setMsg(null);
            }}
          >
            <Save size={13} />
            保存
          </button>
          <button
            type="button"
            disabled={testing}
            className="cca-btn-ghost py-1.5 px-3 text-[12.5px]"
            onClick={() => runTest(() => testAmapConnector(settings, (draft.apiKey || '').trim()))}
          >
            <RefreshCw size={13} className={testing ? 'animate-spin' : ''} />
            测试连接
          </button>
          <button
            type="button"
            disabled={testing}
            className="cca-btn-ghost py-1.5 px-3 text-[12.5px]"
            onClick={async () => {
              setTesting(true);
              setMsg(null);
              try {
                let granted = permissions.location;
                if (!granted) {
                  const p = await ccaBridge.requestLocationPermission();
                  granted = p.granted;
                  onRefreshPermissions();
                }
                if (!granted) {
                  setMsg({ ok: false, text: '未授予定位权限，可在系统设置中开启' });
                  return;
                }
                const loc = await ccaBridge.getCurrentLocation({ timeoutMs: 6000, maxAgeMs: 60_000 });
                if (!loc.ok || loc.lat === undefined || loc.lng === undefined) {
                  setMsg({ ok: false, text: loc.error || '暂时无法获取定位' });
                  return;
                }
                let regeoErr = '';
                const r = await regeoLocation(settings, loc).catch((err) => {
                  regeoErr = err instanceof Error ? err.message : '';
                  return null;
                });
                const addr = [r?.location?.city, r?.location?.district].filter(Boolean).join(' ') || r?.location?.formattedAddress;
                const regeoNote = r?.error || regeoErr;
                if (addr) {
                  setMsg({ ok: true, text: `定位成功：${addr}` });
                } else if (regeoNote) {
                  setMsg({ ok: false, text: `已获取坐标 ${loc.lat.toFixed(4)}, ${loc.lng.toFixed(4)}，但高德逆地理失败：${regeoNote}` });
                } else {
                  setMsg({ ok: true, text: `定位成功：${loc.lat.toFixed(4)}, ${loc.lng.toFixed(4)}` });
                }
              } finally {
                setTesting(false);
              }
            }}
          >
            <MapPin size={13} />
            {permissions.location ? '定位测试' : '授权定位'}
          </button>
        </div>
        {renderStatusMsg()}
        <div className="text-[11.5px] text-[var(--text-faint)] leading-relaxed">
          在 lbs.amap.com 免费创建「Web 服务」Key 填入即可；未填 Key 也可直接拉起高德 App。
        </div>
      </div>
    );
  }

  if (conn.id === 'qweather') {
    return (
      <div className="pt-2.5 border-t border-[var(--border)] flex flex-col gap-2.5">
        <SecretInput value={draft.apiKey || ''} onChange={(v) => setField('apiKey', v)} placeholder="和风天气 API Key" />
        <input
          type="text"
          className="cca-field text-[13px]"
          value={draft.apiHost || ''}
          onChange={(e) => setField('apiHost', e.target.value)}
          placeholder="自定义 API Host（可选，默认 devapi.qweather.com）"
        />
        <input
          type="text"
          className="cca-field text-[13px]"
          value={draft.defaultCity || ''}
          onChange={(e) => setField('defaultCity', e.target.value)}
          placeholder="默认城市（可选，例如：上海）"
        />
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            className="cca-btn-primary py-1.5 px-3 text-[12.5px]"
            onClick={() => onSaveConfig(conn.id, {
              apiKey: (draft.apiKey || '').trim(),
              apiHost: (draft.apiHost || '').trim(),
              defaultCity: (draft.defaultCity || '').trim(),
            }, (draft.defaultCity || '').trim() || ((draft.apiKey || '').trim() ? '和风已配置' : ''))}
          >
            <Save size={13} />
            保存
          </button>
          <button
            type="button"
            disabled={testing}
            className="cca-btn-ghost py-1.5 px-3 text-[12.5px]"
            onClick={() => runTest(() => testQWeather(settings, { apiKey: draft.apiKey, apiHost: draft.apiHost }))}
          >
            <RefreshCw size={13} className={testing ? 'animate-spin' : ''} />
            测试连接
          </button>
        </div>
        {renderStatusMsg()}
        <div className="text-[11.5px] text-[var(--text-faint)] leading-relaxed">
          支持和风新版专属 Host（如 xxx.qweatherapi.com），接入后对话与简报均含 2 小时分钟级降雨预警。
        </div>
      </div>
    );
  }

  if (conn.id === 'feishu') {
    return (
      <div className="pt-2.5 border-t border-[var(--border)] flex flex-col gap-2.5">
        <input
          type="text"
          className="cca-field text-[13px]"
          value={draft.appId || ''}
          onChange={(e) => setField('appId', e.target.value)}
          placeholder="飞书 App ID（cli_xxx）"
        />
        <SecretInput value={draft.appSecret || ''} onChange={(v) => setField('appSecret', v)} placeholder="飞书 App Secret" />
        <input
          type="text"
          className="cca-field text-[13px]"
          value={draft.webhookUrl || ''}
          onChange={(e) => setField('webhookUrl', e.target.value)}
          placeholder="群机器人 Webhook（可选）"
        />
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            className="cca-btn-primary py-1.5 px-3 text-[12.5px]"
            onClick={() => onSaveConfig(conn.id, {
              appId: (draft.appId || '').trim(),
              appSecret: (draft.appSecret || '').trim(),
              webhookUrl: (draft.webhookUrl || '').trim(),
              calendarId: (draft.calendarId || 'primary').trim(),
            }, (draft.appId || '').trim() ? '应用已配置' : (draft.webhookUrl || '').trim() ? 'Webhook' : '')}
          >
            <Save size={13} />
            保存
          </button>
          <button
            type="button"
            disabled={testing}
            className="cca-btn-ghost py-1.5 px-3 text-[12.5px]"
            onClick={() => runTest(() => testFeishu(settings, { appId: draft.appId, appSecret: draft.appSecret, webhookUrl: draft.webhookUrl }))}
          >
            <RefreshCw size={13} className={testing ? 'animate-spin' : ''} />
            测试连接
          </button>
          <button
            type="button"
            className="cca-btn-ghost py-1.5 px-3 text-[12.5px]"
            onClick={() => ccaBridge.openDeepLink({ url: 'feishu://' })}
          >
            <ExternalLink size={13} />
            打开飞书
          </button>
        </div>
        {renderStatusMsg()}
      </div>
    );
  }

  if (conn.id === 'express-track') {
    return (
      <div className="pt-2.5 border-t border-[var(--border)] flex flex-col gap-2.5">
        <SecretInput value={draft.key || ''} onChange={(v) => setField('key', v)} placeholder="快递100 授权 Key" />
        <input
          type="text"
          className="cca-field text-[13px]"
          value={draft.customer || ''}
          onChange={(e) => setField('customer', e.target.value)}
          placeholder="快递100 Customer"
        />
        <input
          type="text"
          className="cca-field text-[13px]"
          value={draft.phoneTail || ''}
          onChange={(e) => setField('phoneTail', e.target.value)}
          placeholder="收件手机号后 4 位（顺丰查询需要，可选）"
        />
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            className="cca-btn-primary py-1.5 px-3 text-[12.5px]"
            onClick={() => onSaveConfig(conn.id, {
              key: (draft.key || '').trim(),
              customer: (draft.customer || '').trim(),
              phoneTail: (draft.phoneTail || '').trim(),
            }, draft.key && draft.customer ? '快递100 已配置' : '')}
          >
            <Save size={13} />
            保存
          </button>
          <button
            type="button"
            disabled={testing}
            className="cca-btn-ghost py-1.5 px-3 text-[12.5px]"
            onClick={() => runTest(() => testExpress(settings, { key: draft.key, customer: draft.customer }))}
          >
            <RefreshCw size={13} className={testing ? 'animate-spin' : ''} />
            测试连接
          </button>
          <button
            type="button"
            disabled={testing}
            className="cca-btn-ghost py-1.5 px-3 text-[12.5px]"
            onClick={async () => {
              setTesting(true);
              try {
                const res = await refreshShipments(settings);
                onRefreshShipments?.();
                setMsg({ ok: res.ok, text: res.ok ? `已刷新 ${res.updated ?? 0} 条在途物流` : '未配置快递100 API，仅支持短信提取单号' });
              } finally {
                setTesting(false);
              }
            }}
          >
            刷新物流
          </button>
        </div>
        {renderStatusMsg()}
        <div className="text-[11.5px] text-[var(--text-faint)] leading-relaxed">
          不填 Key 也会自动从短信提取单号与取件码；填入快递100 API 后每 30 分钟自动盯派送中/到驿站提醒。
        </div>
      </div>
    );
  }

  if (conn.id === 'netease-music') {
    return (
      <div className="pt-2.5 border-t border-[var(--border)] flex flex-col gap-2.5">
        <div className="text-[12.5px] text-[var(--text)]">
          {nowPlaying?.needsNotificationListener
            ? '需开启「通知访问」才能感知播放歌曲与切歌。'
            : nowPlaying?.title
              ? `${nowPlaying.playing ? '正在播放' : '已暂停'}：${nowPlaying.title}${nowPlaying.artist ? ` · ${nowPlaying.artist}` : ''}`
              : '当前未检测到播放会话（对话上方的小球会自动感应）。'}
        </div>
        <div className="flex flex-wrap gap-2">
          {nowPlaying?.needsNotificationListener ? (
            <button
              type="button"
              className="cca-btn-primary py-1.5 px-3 text-[12.5px]"
              onClick={() => ccaBridge.openNotificationListenerSettings()}
            >
              开启通知访问
            </button>
          ) : (
            <>
              <button type="button" className="cca-btn-ghost py-1.5 px-2.5" onClick={() => ccaBridge.controlMedia({ action: 'previous' })}>
                <SkipBack size={14} />
              </button>
              <button
                type="button"
                className="cca-btn-primary py-1.5 px-3 text-[12.5px]"
                onClick={async () => {
                  const r = await ccaBridge.controlMedia({ action: 'toggle' });
                  if (!r.ok) onToast(r.error || '暂时无法控制');
                  setTimeout(() => { ccaBridge.getNowPlaying().then(setNowPlaying).catch(() => {}); }, 350);
                }}
              >
                {nowPlaying?.playing ? <Pause size={13} /> : <Play size={13} />}
                {nowPlaying?.playing ? '暂停' : '播放'}
              </button>
              <button type="button" className="cca-btn-ghost py-1.5 px-2.5" onClick={() => ccaBridge.controlMedia({ action: 'next' })}>
                <SkipForward size={14} />
              </button>
            </>
          )}
          <button
            type="button"
            className="cca-btn-ghost py-1.5 px-3 text-[12.5px]"
            onClick={() => ccaBridge.openDeepLink({ url: 'orpheus://', fallbackUrl: 'https://music.163.com' })}
          >
            <ExternalLink size={13} />
            打开网易云
          </button>
        </div>
      </div>
    );
  }

  if (conn.id === 'github') {
    return (
      <div className="pt-2.5 border-t border-[var(--border)] flex flex-col gap-2.5">
        <SecretInput value={draft.token || ''} onChange={(v) => setField('token', v)} placeholder="GitHub Token（可选，用于私有仓库与通知）" />
        <textarea
          rows={2}
          className="cca-field resize-none text-[13px]"
          value={draft.repos || ''}
          onChange={(e) => setField('repos', e.target.value)}
          placeholder="关注仓库（每行或逗号分隔，如 owner/repo）"
        />
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            className="cca-btn-primary py-1.5 px-3 text-[12.5px]"
            onClick={() => onSaveConfig(conn.id, { token: (draft.token || '').trim(), repos: (draft.repos || '').trim() }, (draft.repos || '').split(/[\s,]+/).filter(Boolean)[0] || '')}
          >
            <Save size={13} />
            保存
          </button>
          <button
            type="button"
            disabled={testing}
            className="cca-btn-ghost py-1.5 px-3 text-[12.5px]"
            onClick={() => runTest(() => testGitHub(settings, { token: draft.token, repos: draft.repos }))}
          >
            <RefreshCw size={13} className={testing ? 'animate-spin' : ''} />
            测试连接
          </button>
        </div>
        {renderStatusMsg()}
      </div>
    );
  }

  if (conn.id === 'rss') {
    return (
      <div className="pt-2.5 border-t border-[var(--border)] flex flex-col gap-2.5">
        <textarea
          rows={3}
          className="cca-field resize-none text-[13px]"
          value={draft.urls || ''}
          onChange={(e) => setField('urls', e.target.value)}
          placeholder={'每行一个 RSS / Atom / RSSHub 地址\n例如：https://rsshub.app/bilibili/user/video/xxx'}
        />
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            className="cca-btn-primary py-1.5 px-3 text-[12.5px]"
            onClick={() => onSaveConfig(conn.id, { urls: (draft.urls || '').trim(), maxPerFeed: draft.maxPerFeed || '3' }, '')}
          >
            <Save size={13} />
            保存
          </button>
          <button
            type="button"
            disabled={testing}
            className="cca-btn-ghost py-1.5 px-3 text-[12.5px]"
            onClick={() => runTest(() => testRss(settings, { urls: draft.urls }))}
          >
            <RefreshCw size={13} className={testing ? 'animate-spin' : ''} />
            测试解析
          </button>
        </div>
        {renderStatusMsg()}
      </div>
    );
  }

  if (conn.id === 'steam') {
    return (
      <div className="pt-2.5 border-t border-[var(--border)] flex flex-col gap-2.5">
        <input
          type="text"
          className="cca-field text-[13px]"
          value={draft.watchAppIds || ''}
          onChange={(e) => setField('watchAppIds', e.target.value)}
          placeholder="关注游戏 AppID（逗号分隔，如 1245620,2358720）"
        />
        <input
          type="text"
          className="cca-field text-[13px]"
          value={draft.steamId || ''}
          onChange={(e) => setField('steamId', e.target.value)}
          placeholder="SteamID64（可选，自动读公开愿望单）"
        />
        <SecretInput value={draft.apiKey || ''} onChange={(v) => setField('apiKey', v)} placeholder="Steam Web API Key（可选）" />
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            className="cca-btn-primary py-1.5 px-3 text-[12.5px]"
            onClick={() => onSaveConfig(conn.id, {
              watchAppIds: (draft.watchAppIds || '').trim(),
              steamId: (draft.steamId || '').trim(),
              apiKey: (draft.apiKey || '').trim(),
            }, '')}
          >
            <Save size={13} />
            保存
          </button>
          <button
            type="button"
            disabled={testing}
            className="cca-btn-ghost py-1.5 px-3 text-[12.5px]"
            onClick={() => runTest(() => testSteam(settings, { apiKey: draft.apiKey, steamId: draft.steamId, watchAppIds: draft.watchAppIds }))}
          >
            <RefreshCw size={13} className={testing ? 'animate-spin' : ''} />
            查价测试
          </button>
        </div>
        {renderStatusMsg()}
        <div className="text-[11.5px] text-[var(--text-faint)] leading-relaxed">
          仅填商店 AppID（无需 API Key）即可监测国区实时价格与打折信息并汇入早晚简报。
        </div>
      </div>
    );
  }

  if (conn.id === 'travel-ride') {
    const pref = draft.preferredRide || 'didi';
    return (
      <div className="pt-2.5 border-t border-[var(--border)] flex flex-col gap-2.5">
        <div className="flex items-center justify-between gap-2">
          <span className="text-[12.5px] text-[var(--text-muted)]">默认打车应用</span>
          <select
            className="cca-field w-[124px] py-1.5 px-2 text-[12.5px]"
            value={pref}
            onChange={(e) => {
              const next = e.target.value;
              setField('preferredRide', next);
              onSaveConfig(conn.id, { preferredRide: next }, next === 'amap' ? '高德打车' : '滴滴出行');
            }}
          >
            <option value="didi">滴滴出行</option>
            <option value="amap">高德打车</option>
          </select>
        </div>
        <div className="flex flex-wrap gap-2">
          <button type="button" className="cca-btn-ghost py-1.5 px-2.5 text-[12px]" onClick={() => ccaBridge.openDeepLink({ url: 'diditaxi://', fallbackUrl: 'https://common.diditaxi.com.cn/general/webEntry' })}>
            滴滴
          </button>
          <button type="button" className="cca-btn-ghost py-1.5 px-2.5 text-[12px]" onClick={() => ccaBridge.openDeepLink({ url: 'railway12306://', fallbackUrl: 'https://www.12306.cn' })}>
            12306
          </button>
          <button type="button" className="cca-btn-ghost py-1.5 px-2.5 text-[12px]" onClick={() => ccaBridge.openDeepLink({ url: 'umetrip://' })}>
            航旅纵横
          </button>
          <button type="button" className="cca-btn-ghost py-1.5 px-2.5 text-[12px]" onClick={() => ccaBridge.openDeepLink({ url: 'ctrip://', fallbackUrl: 'https://www.ctrip.com' })}>
            携程
          </button>
        </div>
      </div>
    );
  }

  return null;
};
