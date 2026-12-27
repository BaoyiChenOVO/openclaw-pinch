import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  Bell,
  Brain,
  ChevronRight,
  Cpu,
  Download,
  Link2,
  Plus,
  RefreshCw,
  Save,
  Server,
  X,
} from 'lucide-react';
import type {
  BriefingConfig,
  CalendarEventItem,
  CapturedEvent,
  CloudConnectorItem,
  LinkSectionId,
  MemoryFiles,
  CcaAppInfo,
  CcaSettings,
  NotificationActionLog,
  PermissionsStatus,
  ProactiveConfig,
  ProactiveSceneId,
  ProactiveStatus,
  RemoteAppUpdate,
  SharedItem,
  UpdateProgressEvent,
} from '../types/cca';
import { fetchMemory, hubHealth, saveMemoryFile } from '../services/hub';
import { CONNECTOR_CATEGORY_META, CONNECTOR_CATEGORY_ORDER } from '../data/defaults';
import {
  ConnectorConfigPanel,
  getConnectorStatusBadge,
  isConnectorConfigurable,
  isMcpConnector,
} from './ConnectorConfigPanel';
import { ProactiveSettingsView } from './ProactiveSettingsView';
import { testOpenClawConnection } from '../services/openclaw';
import { AndroidLinkView } from './AndroidLinkView';
import { BottomSheet } from './BottomSheet';
import { CompanionOrb, ORB_SKINS } from './CompanionOrb';
import { SegmentedControl } from './SegmentedControl';

type ProfileView = 'root' | 'memory' | 'proactive' | 'connectors' | 'gateway';

interface ProfileSheetProps {
  open: boolean;
  initialView?: ProfileView;
  onViewChange?: (view: ProfileView) => void;
  settings: CcaSettings;
  onUpdateSettings: (patch: Partial<CcaSettings>) => void;
  proactiveConfig: ProactiveConfig;
  proactiveStatus: ProactiveStatus | null;
  onSaveProactiveConfig: (patch: Partial<ProactiveConfig>) => Promise<void> | void;
  onTriggerProactiveScene: (scene: ProactiveSceneId) => Promise<void> | void;
  briefingConfig: BriefingConfig;
  onSaveBriefingConfig: (patch: Partial<BriefingConfig>) => void;
  briefingRunning: boolean;
  onRunBriefing: () => void;
  cloudConnectors: CloudConnectorItem[];
  onRefreshConnectors?: () => void;
  onSaveCloudConnectors: (items: CloudConnectorItem[]) => void;
  linkSection: LinkSectionId;
  onLinkSectionChange: (s: LinkSectionId) => void;
  permissions: PermissionsStatus;
  onRefreshPermissions: () => void;
  events: CapturedEvent[];
  onRefreshInbox: () => void;
  onClearInbox: () => void;
  actionLogs: NotificationActionLog[];
  shareHistory: SharedItem[];
  onClearShareHistory: () => void;
  calendarEvents: CalendarEventItem[];
  onRefreshCalendar: () => void;
  onRefreshShipments?: () => void;
  onSendPrompt: (text: string) => void;
  activeModelLabel: string;
  onOpenModelPicker: () => void;
  appInfo: CcaAppInfo | null;
  remoteUpdate: RemoteAppUpdate | null;
  hasUpdate: boolean;
  updateChecking: boolean;
  updateProgress: UpdateProgressEvent | null;
  onCheckUpdate: () => void;
  onInstallUpdate: () => void;
  onClose: () => void;
  onToast: (msg: string) => void;
}

export const ProfileSheet: React.FC<ProfileSheetProps> = (props) => {
  const { open, settings, onUpdateSettings, onClose, onToast } = props;
  const [view, setView] = useState<ProfileView>(props.initialView || 'root');
  const [viewDir, setViewDir] = useState<'forward' | 'backward' | 'fade'>('fade');
  const bodyRef = useRef<HTMLDivElement>(null);

  const navigateView = (next: ProfileView) => {
    if (next === view) return;
    if (view === 'root' && next !== 'root') {
      setViewDir('forward');
    } else if (next === 'root' && view !== 'root') {
      setViewDir('backward');
    } else {
      setViewDir('fade');
    }
    setView(next);
    props.onViewChange?.(next);
  };

  useEffect(() => {
    if (bodyRef.current) bodyRef.current.scrollTop = 0;
  }, [view]);

  // Memory state
  const [memTab, setMemTab] = useState<'user' | 'memory' | 'soul'>('user');
  const [files, setFiles] = useState<MemoryFiles>({ user: '', memory: '', soul: '', identity: '' });
  const [memLoading, setMemLoading] = useState(false);
  const [memSaving, setMemSaving] = useState(false);
  const [dirPrefix, setDirPrefix] = useState<'Prefer' | 'Always' | 'Never'>('Prefer');
  const [dirText, setDirText] = useState('');

  // Gateway state
  const [baseUrl, setBaseUrl] = useState(settings.baseUrl);
  const [hubUrl, setHubUrl] = useState(settings.hubUrl);
  const [token, setToken] = useState(settings.token);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<{
    clawOk: boolean;
    clawMsg: string;
    hubOk: boolean;
    hubMsg: string;
  } | null>(null);

  // Single-open accordion state for connector configuration panels
  const [expandedConnId, setExpandedConnId] = useState<string | null>(null);
  const [selectedCategory, setSelectedCategory] = useState<string>('全部');

  useEffect(() => {
    if (!open) return;
    setView(props.initialView || 'root');
    setViewDir('fade');
    setBaseUrl(settings.baseUrl);
    setHubUrl(settings.hubUrl);
    setToken(settings.token);
    setTestResult(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, props.initialView]);

  useEffect(() => {
    if (!open || view !== 'memory') return;
    setMemLoading(true);
    fetchMemory(settings)
      .then((res) => setFiles(res.files))
      .catch(() => onToast('读取失败'))
      .finally(() => setMemLoading(false));
  }, [open, view, settings, onToast]);

  const handleSaveMemory = async (key: keyof MemoryFiles, content?: string) => {
    setMemSaving(true);
    try {
      await saveMemoryFile(settings, key, content ?? files[key]);
      onToast('已保存');
    } catch {
      onToast('保存失败');
    } finally {
      setMemSaving(false);
    }
  };

  const titleMap: Record<ProfileView, string> = {
    root: '我',
    memory: '记忆与人设',
    proactive: '主动提醒与关怀',
    connectors: '连接器',
    gateway: '网关连接',
  };

  const proactiveSummary = props.proactiveConfig.enabled
    ? [
        props.proactiveConfig.morningWeatherEnabled ? '天气' : '',
        props.proactiveConfig.bedtimeEnabled ? '早睡' : '',
        props.proactiveConfig.parcelInstantEnabled || props.proactiveConfig.parcelFollowupEnabled ? '取件' : '',
        props.proactiveConfig.hydrationEnabled ? '喝水' : '',
      ]
        .filter(Boolean)
        .join(' · ') || '已开启'
    : '已关闭';

  return (
    <BottomSheet
      open={open}
      onClose={onClose}
      ariaLabel={titleMap[view]}
      bodyRef={bodyRef}
      header={
        <>
          <div className="flex items-center gap-2">
            {view !== 'root' && (
              <button
                type="button"
                aria-label="返回"
                className="cca-icon-btn w-8 h-8 -ml-1"
                onClick={() => navigateView('root')}
              >
                <ArrowLeft size={18} />
              </button>
            )}
            <h2 className="t-heading m-0">{titleMap[view]}</h2>
          </div>
          <button type="button" aria-label="关闭" className="cca-icon-btn" onClick={onClose}>
            <X size={18} />
          </button>
        </>
      }
    >
      <div key={view} className="cca-subview-enter" data-dir={viewDir}>

        {/* ROOT */}
        {view === 'root' && (
          <div className="flex flex-col gap-4">
            <div className="cca-group divide-y divide-[var(--border)]">
              <button
                type="button"
                className="w-full px-4 py-3.5 bg-transparent border-0 flex items-center justify-between text-left cca-card-press"
                onClick={() => navigateView('memory')}
              >
                <span className="flex items-center gap-3 font-medium text-[var(--text)]">
                  <Brain size={18} className="text-[var(--accent)]" />
                  记忆与人设
                </span>
                <ChevronRight size={16} className="text-[var(--text-faint)]" />
              </button>
              <button
                type="button"
                className="w-full px-4 py-3.5 bg-transparent border-0 flex items-center justify-between text-left cca-card-press"
                onClick={props.onOpenModelPicker}
              >
                <span className="flex items-center gap-3 font-medium text-[var(--text)]">
                  <Cpu size={18} className="text-[var(--accent)]" />
                  模型
                </span>
                <span className="flex items-center gap-1.5 min-w-0">
                  <span className="t-meta truncate max-w-[140px]">
                    {props.activeModelLabel}
                  </span>
                  <ChevronRight size={16} className="text-[var(--text-faint)] shrink-0" />
                </span>
              </button>
              <button
                type="button"
                className="w-full px-4 py-3.5 bg-transparent border-0 flex items-center justify-between text-left cca-card-press"
                onClick={() => navigateView('proactive')}
              >
                <span className="flex items-center gap-3 font-medium text-[var(--text)]">
                  <Bell size={18} className="text-[var(--amber)]" />
                  主动提醒与关怀
                </span>
                <span className="flex items-center gap-1.5 min-w-0">
                  <span className="t-meta truncate max-w-[140px]">{proactiveSummary}</span>
                  <ChevronRight size={16} className="text-[var(--text-faint)] shrink-0" />
                </span>
              </button>
              <button
                type="button"
                className="w-full px-4 py-3.5 bg-transparent border-0 flex items-center justify-between text-left cca-card-press"
                onClick={() => navigateView('connectors')}
              >
                <span className="flex items-center gap-3 font-medium text-[var(--text)]">
                  <Link2 size={18} className="text-[var(--ok)]" />
                  连接器与简报
                </span>
                <ChevronRight size={16} className="text-[var(--text-faint)]" />
              </button>
              <button
                type="button"
                className="w-full px-4 py-3.5 bg-transparent border-0 flex items-center justify-between text-left cca-card-press"
                onClick={() => navigateView('gateway')}
              >
                <span className="flex items-center gap-3 font-medium text-[var(--text)]">
                  <Server size={18} className="text-[var(--text-muted)]" />
                  网关连接
                </span>
                <ChevronRight size={16} className="text-[var(--text-faint)]" />
              </button>
              <button
                type="button"
                className="w-full px-4 py-3.5 bg-transparent border-0 flex items-center justify-between text-left cca-card-press"
                onClick={() => {
                  if (props.hasUpdate && props.remoteUpdate?.available) {
                    props.onInstallUpdate();
                  } else {
                    props.onCheckUpdate();
                  }
                }}
              >
                <span className="flex items-center gap-3 font-medium text-[var(--text)]">
                  <Download size={18} className={props.hasUpdate ? 'text-[var(--amber)]' : 'text-[var(--text-muted)]'} />
                  <span>
                    {props.updateProgress?.status === 'downloading'
                      ? `下载中 ${props.updateProgress.percent}%`
                      : props.updateProgress?.status === 'verifying'
                        ? '校验中…'
                        : props.updateProgress?.status === 'installing'
                          ? '正在打开安装器…'
                          : props.hasUpdate
                            ? '下载并更新'
                            : props.updateChecking
                              ? '检查更新中…'
                              : '检查更新'}
                  </span>
                </span>
                <span className="flex items-center gap-1.5">
                  <span className={`t-meta tabular ${props.hasUpdate ? 'text-[var(--amber)] font-medium' : ''}`}>
                    {props.hasUpdate && props.remoteUpdate?.versionName
                      ? `v${props.remoteUpdate.versionName}`
                      : `v${props.appInfo?.versionName || '1.1.0'}`}
                  </span>
                  {props.hasUpdate && (
                    <span className="w-2 h-2 rounded-full bg-[var(--amber)]" />
                  )}
                </span>
              </button>
            </div>

            <div className="cca-group divide-y divide-[var(--border)]">
              <div className="px-4 py-3 flex items-center justify-between gap-3">
                <span className="font-medium text-[var(--text)]">低风险空间自动上架</span>
                <button
                  type="button"
                  role="switch"
                  aria-checked={settings.autoInstallPlugins}
                  className="cca-switch"
                  onClick={() => onUpdateSettings({ autoInstallPlugins: !settings.autoInstallPlugins })}
                >
                  <span className="cca-switch-thumb" />
                </button>
              </div>
            </div>

            <div className="cca-group px-4 py-3 flex items-center justify-between gap-3">
              <span className="font-medium text-[var(--text)]">外观</span>
              <SegmentedControl
                className="w-[132px]"
                buttonClassName="py-1"
                ariaLabel="外观主题"
                options={[
                  { value: 'light', label: '浅色' },
                  { value: 'dark', label: '深色' },
                ]}
                value={settings.theme}
                onChange={(next) => onUpdateSettings({ theme: next })}
              />
            </div>

            <div className="cca-group overflow-hidden">
              <div className="px-4 py-3 flex flex-col gap-2.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-medium text-[var(--text)]">陪伴外观</span>
                  <span className="t-meta">
                    {ORB_SKINS.find((s) => s.id === (settings.orbSkin || 'azure'))?.label}
                  </span>
                </div>
                <div className="grid grid-cols-2 gap-2">
                  {ORB_SKINS.map((s) => {
                    const active = (settings.orbSkin || 'azure') === s.id;
                    return (
                      <button
                        key={s.id}
                        type="button"
                        onClick={() => onUpdateSettings({ orbSkin: s.id })}
                        className={`flex items-center gap-2.5 px-3 py-2.5 rounded-2xl border text-left transition-all cca-card-press ${
                          active
                            ? 'bg-[var(--accent-soft)] border-[var(--accent)] text-[var(--text)]'
                            : 'bg-[var(--surface-elevated)] border-transparent text-[var(--text-muted)]'
                        }`}
                      >
                        <CompanionOrb
                          size="xs"
                          mood={active ? 'happy' : 'idle'}
                          skin={s.id}
                          showFace={settings.companionFace ?? true}
                          calm={!active}
                        />
                        <span className="text-[13px] font-medium truncate">{s.label}</span>
                      </button>
                    );
                  })}
                </div>
              </div>
              <div className="px-4 py-3 flex items-center justify-between gap-3 border-t border-[var(--border)]">
                <span className="text-[14px] text-[var(--text)]">灵动表情与陪伴互动</span>
                <button
                  type="button"
                  role="switch"
                  aria-checked={settings.companionFace ?? true}
                  className="cca-switch"
                  onClick={() => onUpdateSettings({ companionFace: !(settings.companionFace ?? true) })}
                >
                  <span className="cca-switch-thumb" />
                </button>
              </div>
            </div>
          </div>
        )}

        {/* MEMORY & SOUL */}
        {view === 'memory' && (
          <div className="flex flex-col gap-3">
            <SegmentedControl
              ariaLabel="记忆与人设分页"
              options={[
                { value: 'user', label: '关于我' },
                { value: 'memory', label: '记忆' },
                { value: 'soul', label: '人设' },
              ]}
              value={memTab}
              onChange={setMemTab}
            />

            {memLoading ? (
              <div className="t-meta py-10 text-center">加载中…</div>
            ) : memTab === 'user' ? (
              <>
                <div className="flex gap-2">
                  <select
                    className="cca-field w-[100px] shrink-0"
                    value={dirPrefix}
                    onChange={(e) => setDirPrefix(e.target.value as 'Prefer' | 'Always' | 'Never')}
                  >
                    <option value="Prefer">Prefer</option>
                    <option value="Always">Always</option>
                    <option value="Never">Never</option>
                  </select>
                  <input
                    className="cca-field"
                    value={dirText}
                    onChange={(e) => setDirText(e.target.value)}
                    placeholder="添加一条偏好…"
                  />
                  <button
                    type="button"
                    className="cca-btn-ghost px-3"
                    onClick={async () => {
                      if (!dirText.trim()) return;
                      const next = `${files.user.trimEnd()}\n- ${dirPrefix} ${dirText.trim()}\n`;
                      setFiles((p) => ({ ...p, user: next }));
                      setDirText('');
                      await handleSaveMemory('user', next);
                    }}
                  >
                    <Plus size={15} />
                  </button>
                </div>
                <textarea
                  rows={9}
                  className="cca-field resize-y"
                  value={files.user}
                  onChange={(e) => setFiles((p) => ({ ...p, user: e.target.value }))}
                />
                <button
                  type="button"
                  disabled={memSaving}
                  className="cca-btn-primary w-full py-2.5"
                  onClick={() => handleSaveMemory('user')}
                >
                  <Save size={15} />
                  保存
                </button>
              </>
            ) : memTab === 'memory' ? (
              <>
                <textarea
                  rows={11}
                  className="cca-field resize-y"
                  value={files.memory}
                  onChange={(e) => setFiles((p) => ({ ...p, memory: e.target.value }))}
                  placeholder="长期记忆"
                />
                <button
                  type="button"
                  disabled={memSaving}
                  className="cca-btn-primary w-full py-2.5"
                  onClick={() => handleSaveMemory('memory')}
                >
                  <Save size={15} />
                  保存
                </button>
              </>
            ) : (
              <>
                <textarea
                  rows={3}
                  className="cca-field resize-y"
                  value={files.identity}
                  onChange={(e) => setFiles((p) => ({ ...p, identity: e.target.value }))}
                  placeholder="IDENTITY.md"
                />
                <textarea
                  rows={7}
                  className="cca-field resize-y"
                  value={files.soul}
                  onChange={(e) => setFiles((p) => ({ ...p, soul: e.target.value }))}
                  placeholder="SOUL.md"
                />
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    disabled={memSaving}
                    className="cca-btn-ghost py-2.5"
                    onClick={() => handleSaveMemory('identity')}
                  >
                    保存身份
                  </button>
                  <button
                    type="button"
                    disabled={memSaving}
                    className="cca-btn-primary py-2.5"
                    onClick={() => handleSaveMemory('soul')}
                  >
                    保存人设
                  </button>
                </div>
              </>
            )}
          </div>
        )}

        {/* PROACTIVE REMINDERS */}
        {view === 'proactive' && (
          <ProactiveSettingsView
            config={props.proactiveConfig}
            status={props.proactiveStatus}
            settings={settings}
            onUpdateSettings={onUpdateSettings}
            onSaveConfig={props.onSaveProactiveConfig}
            onTriggerScene={props.onTriggerProactiveScene}
          />
        )}

        {/* CONNECTORS */}
        {view === 'connectors' && (
          <div className="flex flex-col gap-4">
            <div className="cca-card p-4">
              <div className="flex items-center justify-between mb-2">
                <span className="font-semibold">早晚简报</span>
                <button
                  type="button"
                  disabled={props.briefingRunning}
                  className="cca-btn-ghost py-1 px-2.5"
                  onClick={props.onRunBriefing}
                >
                  <RefreshCw size={13} className={props.briefingRunning ? 'animate-spin' : ''} />
                  生成
                </button>
              </div>
              <div className="flex items-center justify-between py-1.5">
                <span className="text-[var(--text)]">每日推送</span>
                <button
                  type="button"
                  role="switch"
                  aria-checked={props.briefingConfig.enabled}
                  className="cca-switch"
                  onClick={() => props.onSaveBriefingConfig({ enabled: !props.briefingConfig.enabled })}
                >
                  <span className="cca-switch-thumb" />
                </button>
              </div>
              <div className="grid grid-cols-2 gap-2 mt-2">
                <input
                  type="time"
                  className="cca-field tabular"
                  value={props.briefingConfig.morningTime}
                  onChange={(e) => props.onSaveBriefingConfig({ morningTime: e.target.value })}
                />
                <input
                  type="time"
                  className="cca-field tabular"
                  value={props.briefingConfig.eveningTime}
                  onChange={(e) => props.onSaveBriefingConfig({ eveningTime: e.target.value })}
                />
              </div>
            </div>

            <div>
              <div className="flex items-center justify-between px-1">
                <div className="t-meta font-medium">云端连接器与 MCP</div>
                {props.onRefreshConnectors && (
                  <button
                    type="button"
                    aria-label="刷新连接器"
                    className="cca-icon-btn w-7 h-7"
                    onClick={() => {
                      props.onRefreshConnectors?.();
                      onToast('已刷新连接器');
                    }}
                  >
                    <RefreshCw size={13} />
                  </button>
                )}
              </div>
              <div className="text-[12px] text-[var(--text-faint)] px-1 mt-0.5 mb-2.5">
                按类别配置个人授权 Key / Token，开启后直接和小钳子对话即可调用
              </div>

              {(() => {
                const groupsMap = new Map<string, CloudConnectorItem[]>();
                for (const c of props.cloudConnectors) {
                  const cat = c.category || '其他';
                  const list = groupsMap.get(cat) || [];
                  list.push(c);
                  groupsMap.set(cat, list);
                }
                const orderedCats: string[] = [];
                for (const cat of CONNECTOR_CATEGORY_ORDER) {
                  if (groupsMap.has(cat)) orderedCats.push(cat);
                }
                for (const cat of groupsMap.keys()) {
                  if (!orderedCats.includes(cat)) orderedCats.push(cat);
                }
                const visibleCats =
                  selectedCategory === '全部'
                    ? orderedCats
                    : orderedCats.filter((c) => c === selectedCategory);

                return (
                  <div className="flex flex-col gap-3.5">
                    {/* Scrollable category filter pills */}
                    <div className="flex gap-1.5 overflow-x-auto pb-1 -mx-1 px-1" style={{ scrollbarWidth: 'none' }}>
                      {['全部', ...orderedCats].map((cat) => {
                        const active = selectedCategory === cat;
                        return (
                          <button
                            key={cat}
                            type="button"
                            onClick={() => setSelectedCategory(cat)}
                            className={`shrink-0 px-3 py-1.5 rounded-full text-[12px] font-medium border transition-colors ${
                              active
                                ? 'bg-[var(--ink-primary)] text-[var(--bg)] border-transparent'
                                : 'bg-[var(--surface)] text-[var(--text-muted)] border-[var(--border)]'
                            }`}
                          >
                            {cat}
                          </button>
                        );
                      })}
                    </div>

                    {/* Grouped category sections */}
                    {visibleCats.map((cat) => {
                      const items = groupsMap.get(cat) || [];
                      const meta = CONNECTOR_CATEGORY_META[cat];
                      const activeCount = items.filter((it) => {
                        if (it.access === 'off') return false;
                        const b = getConnectorStatusBadge(it, props.permissions, props.cloudConnectors);
                        return b ? b.ok : true;
                      }).length;

                      return (
                        <div key={cat} className="flex flex-col gap-1.5">
                          <div className="flex items-baseline justify-between gap-2 px-1">
                            <div className="min-w-0">
                              <span className="text-[13px] font-semibold text-[var(--text)]">{cat}</span>
                              {meta?.subtitle && (
                                <span className="text-[11.5px] text-[var(--text-faint)] ml-2">
                                  {meta.subtitle}
                                </span>
                              )}
                            </div>
                            <span className="text-[11px] text-[var(--text-faint)] tabular shrink-0">
                              {activeCount}/{items.length} 就绪
                            </span>
                          </div>
                          <div className="cca-group divide-y divide-[var(--border)]">
                            {items.map((conn) => {
                              const badge = getConnectorStatusBadge(conn, props.permissions, props.cloudConnectors);
                              const configurable = isConnectorConfigurable(conn.id);
                              const isMcp = isMcpConnector(conn.id);
                              const isOpen = expandedConnId === conn.id;
                              return (
                                <div key={conn.id} className="px-4 py-3 flex flex-col gap-2">
                                  <div className="flex items-start justify-between gap-2.5">
                                    <div className="min-w-0 flex-1">
                                      <div className="flex items-center gap-1.5 flex-wrap">
                                        <span className="font-medium text-[var(--text)] text-[14px] leading-snug">
                                          {conn.name}
                                        </span>
                                        {isMcp && (
                                          <span className="px-1.5 py-0.5 rounded text-[10px] font-semibold bg-[var(--accent-soft)] text-[var(--accent)] shrink-0">
                                            MCP
                                          </span>
                                        )}
                                        {badge && (
                                          <span
                                            className={`px-1.5 py-0.5 rounded-full text-[10.5px] font-medium shrink-0 ${
                                              badge.ok
                                                ? 'bg-[var(--ok-soft)] text-[var(--ok)]'
                                                : 'bg-[var(--surface-elevated)] text-[var(--text-muted)]'
                                            }`}
                                          >
                                            {badge.text}
                                          </span>
                                        )}
                                      </div>
                                      {conn.note && (
                                        <div className="t-meta text-[12px] line-clamp-2 mt-0.5">{conn.note}</div>
                                      )}
                                    </div>
                                    <div className="flex items-center gap-1.5 shrink-0">
                                      {configurable && (
                                        <button
                                          type="button"
                                          className={`cca-btn-ghost py-1.5 px-2.5 text-[12px] ${isOpen ? 'border-[var(--accent)] text-[var(--accent)]' : ''}`}
                                          onClick={() => setExpandedConnId(isOpen ? null : conn.id)}
                                        >
                                          {isOpen ? '收起' : '配置'}
                                        </button>
                                      )}
                                      <select
                                        className="cca-field w-[78px] py-1.5 px-1.5 text-[12px] shrink-0"
                                        value={conn.access}
                                        onChange={(e) => {
                                          const next = props.cloudConnectors.map((it) =>
                                            it.id === conn.id
                                              ? { ...it, access: e.target.value as CloudConnectorItem['access'] }
                                              : it
                                          );
                                          props.onSaveCloudConnectors(next);
                                        }}
                                      >
                                        <option value="off">关闭</option>
                                        <option value="read">仅读</option>
                                        <option value="approve">需审批</option>
                                        <option value="auto">自动</option>
                                      </select>
                                    </div>
                                  </div>

                                  {configurable && isOpen && (
                                    <ConnectorConfigPanel
                                      conn={conn}
                                      allConnectors={props.cloudConnectors}
                                      settings={settings}
                                      permissions={props.permissions}
                                      onRefreshPermissions={props.onRefreshPermissions}
                                      onRefreshShipments={props.onRefreshShipments}
                                      onSaveConfig={(connId, config, account, nextAccess) => {
                                        const next = props.cloudConnectors.map((it) =>
                                          it.id === connId
                                            ? {
                                                ...it,
                                                ...(nextAccess ? { access: nextAccess } : {}),
                                                ...(account !== undefined ? { account } : {}),
                                                config: { ...(it.config || {}), ...config },
                                              }
                                            : it
                                        );
                                        props.onSaveCloudConnectors(next);
                                      }}
                                      onToast={onToast}
                                    />
                                  )}
                                </div>
                              );
                            })}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                );
              })()}
            </div>

            <div>
              <div className="t-meta font-medium px-1 mb-2">手机联动</div>
              <AndroidLinkView
                section={props.linkSection}
                onSectionChange={props.onLinkSectionChange}
                settings={settings}
                onUpdateSettings={onUpdateSettings}
                permissions={props.permissions}
                onRefreshPermissions={props.onRefreshPermissions}
                events={props.events}
                onRefreshInbox={props.onRefreshInbox}
                onClearInbox={props.onClearInbox}
                actionLogs={props.actionLogs}
                shareHistory={props.shareHistory}
                onClearShareHistory={props.onClearShareHistory}
                calendarEvents={props.calendarEvents}
                onRefreshCalendar={props.onRefreshCalendar}
                onSendToAssistant={(txt) => {
                  props.onSendPrompt(txt);
                  onClose();
                }}
                onToast={onToast}
              />
            </div>
          </div>
        )}

        {/* GATEWAY */}
        {view === 'gateway' && (
          <form
            className="flex flex-col gap-3"
            onSubmit={(e) => {
              e.preventDefault();
              onUpdateSettings({
                baseUrl: baseUrl.trim().replace(/\/+$/, ''),
                hubUrl: hubUrl.trim().replace(/\/+$/, ''),
                token: token.trim(),
              });
              onToast('已保存');
              navigateView('root');
            }}
          >
            <label className="flex flex-col gap-1">
              <span className="t-meta">OpenClaw 地址</span>
              <input className="cca-field" value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} />
            </label>
            <label className="flex flex-col gap-1">
              <span className="t-meta">Hub 地址</span>
              <input className="cca-field" value={hubUrl} onChange={(e) => setHubUrl(e.target.value)} />
            </label>
            <label className="flex flex-col gap-1">
              <span className="t-meta">Token</span>
              <input type="password" className="cca-field" value={token} onChange={(e) => setToken(e.target.value)} />
            </label>

            {testResult && (
              <div className="cca-card px-3.5 py-2.5 flex flex-col gap-1 text-[var(--text-meta)]">
                <div className={testResult.clawOk ? 'text-[var(--ok)]' : 'text-[var(--danger)]'}>
                  OpenClaw：{testResult.clawMsg}
                </div>
                <div className={testResult.hubOk ? 'text-[var(--ok)]' : 'text-[var(--danger)]'}>
                  Hub：{testResult.hubMsg}
                </div>
              </div>
            )}

            <div className="flex gap-2 pt-1">
              <button
                type="button"
                disabled={testing}
                className="cca-btn-ghost flex-1 py-2.5"
                onClick={async () => {
                  setTesting(true);
                  const next = { ...settings, baseUrl: baseUrl.trim(), hubUrl: hubUrl.trim(), token: token.trim(), model: 'openclaw' };
                  const [claw, hub] = await Promise.all([testOpenClawConnection(next), hubHealth(next)]);
                  setTestResult({ clawOk: claw.ok, clawMsg: claw.message, hubOk: hub.ok, hubMsg: hub.message });
                  setTesting(false);
                }}
              >
                {testing ? '检测中…' : '测试连接'}
              </button>
              <button type="submit" className="cca-btn-primary flex-1 py-2.5">
                保存
              </button>
            </div>
          </form>
        )}
      </div>
    </BottomSheet>
  );
};
