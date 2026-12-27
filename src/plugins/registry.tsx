import React, { useState } from 'react';
import { ArrowUpRight, Bell, Calendar, Check, Copy, Package, Plus, RefreshCw, Truck } from 'lucide-react';
import { ccaBridge } from '../bridge/ccaBridge';
import type {
  CalendarEventItem,
  CapturedEvent,
  CustomPluginItem,
  ShipmentItem,
} from '../types/cca';
import { extractPickupCodes, isWeChatEvent, type PickupInfo } from '../services/actions';

export interface CcaPluginContext {
  events: CapturedEvent[];
  calendarEvents: CalendarEventItem[];
  collectedPickups: string[];
  shipments?: ShipmentItem[];
  onRefreshShipments?: () => void;
  onAddShipment?: (trackingNo: string, label?: string) => void;
  onMarkPickupCollected: (eventId: string, code?: string) => void;
  onSendPrompt: (text: string) => void;
  onJumpTab: (tab: 'home' | 'feed' | 'tasks' | 'approvals', section?: string) => void;
  onRefreshInbox: () => void;
  onToast: (msg: string) => void;
}

export interface CcaPluginDefinition {
  id: string;
  render: (ctx: CcaPluginContext) => React.ReactNode | null;
}

function formatShortTime(ts: number): string {
  return new Date(ts).toLocaleString('zh-CN', {
    month: 'numeric',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
}

function formatDayBucket(ts: number): string {
  const d = new Date(ts);
  return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
}

async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fallback below
  }
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}

interface PendingPickupEntry extends PickupInfo {
  ev: CapturedEvent;
}

const LOCKER_EXPIRE_MS = 18 * 3600_000;
const PARCEL_EXPIRE_MS = 14 * 24 * 3600_000;

const PickupCard: React.FC<{
  items: PendingPickupEntry[];
  shipments: ShipmentItem[];
  onMarkCollected: (id: string, code?: string) => void;
  onOpenInbox: () => void;
  onRefreshInbox: () => void;
  onRefreshShipments?: () => void;
  onAddShipment?: (trackingNo: string, label?: string) => void;
  onToast: (msg: string) => void;
}> = ({
  items,
  shipments,
  onMarkCollected,
  onOpenInbox,
  onRefreshInbox,
  onRefreshShipments,
  onAddShipment,
  onToast,
}) => {
  const [expanded, setExpanded] = useState(false);
  const [addingTracking, setAddingTracking] = useState(false);
  const [trackInput, setTrackInput] = useState('');
  const [trackLabel, setTrackLabel] = useState('');
  const visible = expanded ? items : items.slice(0, 4);
  const activeShipments = shipments.filter((s) => s.status !== 'signed' && !s.trackingNo.startsWith('PICKUP-')).slice(0, 4);

  const handleCopy = async (code: string) => {
    const ok = await copyText(code);
    onToast(ok ? `已复制 ${code}` : '复制失败');
  };

  return (
    <div className="cca-card px-4 py-3.5">
      <div className="flex items-center justify-between gap-2 pb-2.5 border-b border-[var(--border)]">
        <span className="flex items-center gap-1.5 font-semibold text-[var(--text)]">
          <Package size={15} className="text-[var(--accent)]" />
          取件 / 取餐 / 快递（{items.length + activeShipments.length}）
        </span>
        <div className="flex items-center gap-1.5">
          {onAddShipment && (
            <button
              type="button"
              aria-label="追踪快递单号"
              className="cca-icon-btn w-7 h-7"
              onClick={() => setAddingTracking((v) => !v)}
            >
              <Plus size={14} />
            </button>
          )}
          <button
            type="button"
            aria-label="刷新取件码与物流"
            className="cca-icon-btn w-7 h-7"
            onClick={() => {
              onRefreshInbox();
              onRefreshShipments?.();
              onToast('正在刷新取件码与物流');
            }}
          >
            <RefreshCw size={13} />
          </button>
          {items.length > 4 ? (
            <button
              type="button"
              className="text-[var(--text-meta)] text-[var(--accent)] bg-transparent border-0 p-0 font-medium"
              onClick={() => setExpanded((v) => !v)}
            >
              {expanded ? '收起' : '展开全部'}
            </button>
          ) : (
            <button
              type="button"
              className="text-[var(--text-meta)] text-[var(--accent)] bg-transparent border-0 p-0 font-medium"
              onClick={onOpenInbox}
            >
              记录
            </button>
          )}
        </div>
      </div>

      {addingTracking && onAddShipment && (
        <form
          className="flex items-center gap-2 py-2.5 border-b border-[var(--border)]"
          onSubmit={(e) => {
            e.preventDefault();
            const no = trackInput.trim();
            if (!no) return;
            onAddShipment(no, trackLabel.trim() || undefined);
            setTrackInput('');
            setTrackLabel('');
            setAddingTracking(false);
          }}
        >
          <input
            className="cca-field py-1.5 px-2.5 text-[12.5px] min-w-0 flex-1"
            value={trackInput}
            onChange={(e) => setTrackInput(e.target.value)}
            placeholder="运单号（如 SF...）"
          />
          <input
            className="cca-field py-1.5 px-2.5 text-[12.5px] w-[86px] shrink-0"
            value={trackLabel}
            onChange={(e) => setTrackLabel(e.target.value)}
            placeholder="备注"
          />
          <button type="submit" className="cca-btn-primary py-1.5 px-2.5 text-[12px] shrink-0">
            添加
          </button>
        </form>
      )}

      <div className={`flex flex-col divide-y divide-[var(--border)] ${expanded ? 'cca-expand-enter' : ''}`}>
        {visible.map(({ ev, code, carrier, station, deadline, kind }) => {
          const metaParts = [carrier, station]
            .filter((part, idx, arr) => part && arr.indexOf(part) === idx && (idx === 0 || !arr[0].includes(part)));
          const sourceLabel = metaParts.join(' · ') || ev.app;
          const isFood = kind === 'food';
          const isWeChat = isWeChatEvent(ev);
          const bigCodeLabel = isFood ? '取餐码' : kind === 'locker' ? '外卖柜' : '取件码';
          return (
            <div key={ev.id} className="flex items-center justify-between gap-2.5 py-2.5 last:pb-0.5">
              <button
                type="button"
                className="min-w-0 flex-1 text-left bg-transparent border-0 p-0 cca-card-press"
                onClick={() => handleCopy(code)}
              >
                <div className="flex items-center gap-2 flex-wrap">
                  <span
                    className={`font-bold tracking-tight tabular ${
                      isFood ? 'text-[22px] text-[var(--accent)] leading-tight' : 'text-[17px] text-[var(--text)]'
                    }`}
                  >
                    {code}
                  </span>
                  <Copy size={12} className="text-[var(--text-faint)] shrink-0" />
                  {isFood && (
                    <span className="px-1.5 py-0.5 rounded-full bg-[var(--accent-soft)] text-[var(--accent)] text-[11px] font-medium shrink-0">
                      取餐码
                    </span>
                  )}
                  {kind === 'locker' && (
                    <span className="px-1.5 py-0.5 rounded-full bg-[var(--amber-soft)] text-[var(--amber)] text-[11px] font-medium shrink-0">
                      外卖柜
                    </span>
                  )}
                  {deadline && (
                    <span className="px-1.5 py-0.5 rounded-full bg-[var(--accent-soft)] text-[var(--accent)] text-[11px] font-medium shrink-0">
                      {deadline}
                    </span>
                  )}
                  {isWeChat && (
                    <span className="px-1.5 py-0.5 rounded-full bg-[var(--surface-elevated)] text-[var(--text-muted)] text-[11px] font-medium shrink-0">
                      微信 · 仅本地
                    </span>
                  )}
                </div>
                <div className="t-meta truncate mt-0.5">
                  {sourceLabel} · {formatShortTime(ev.timestamp)}
                </div>
              </button>
              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  aria-label={`锁屏大字显示${bigCodeLabel}`}
                  className="cca-icon-btn w-8 h-8"
                  onClick={async () => {
                    await ccaBridge.showBigCodeNotification({
                      brand: carrier || ev.app || (isFood ? '餐饮取餐' : '快递取件'),
                      code,
                      detail: station || ev.body.slice(0, 60),
                      label: bigCodeLabel,
                    });
                    onToast(`已将${bigCodeLabel} ${code} 置顶到锁屏`);
                  }}
                >
                  <Bell size={14} className="text-[var(--accent)]" />
                </button>
                <button
                  type="button"
                  className="cca-btn-ghost py-1.5 px-2.5 shrink-0"
                  onClick={() => onMarkCollected(ev.id, code)}
                >
                  <Check size={14} />
                  已取
                </button>
              </div>
            </div>
          );
        })}

        {activeShipments.map((shp) => (
          <div key={shp.id} className="py-2.5 flex items-start justify-between gap-2.5">
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-1.5 flex-wrap">
                <Truck size={13} className="text-[var(--accent)] shrink-0" />
                <span className="font-medium text-[var(--text)] text-[13.5px] truncate">
                  {shp.label || shp.carrierName}
                </span>
                <span
                  className={`px-1.5 py-0.5 rounded-full text-[11px] font-medium shrink-0 ${
                    shp.status === 'out_for_delivery' || shp.status === 'arrived'
                      ? 'bg-[var(--amber-soft)] text-[var(--amber)]'
                      : 'bg-[var(--surface-elevated)] text-[var(--text-muted)]'
                  }`}
                >
                  {shp.statusLabel}
                </span>
              </div>
              <div className="t-meta text-[12px] line-clamp-1 mt-0.5">
                {shp.latestTrace || shp.trackingNo}
              </div>
            </div>
            <div className="flex items-center gap-1.5 shrink-0">
              {shp.status === 'arrived' && (
                <button
                  type="button"
                  className="cca-btn-ghost py-1 px-2 text-[12px]"
                  onClick={() => onMarkCollected(shp.smsEventId || shp.id, shp.pickupCode || shp.trackingNo)}
                >
                  <Check size={13} />
                  已取
                </button>
              )}
              <button
                type="button"
                className="text-[11.5px] text-[var(--text-faint)] bg-transparent border-0 p-1 tabular shrink-0"
                onClick={() => handleCopy(shp.trackingNo)}
              >
                {shp.trackingNo.slice(-6)}
              </button>
            </div>
          </div>
        ))}
      </div>

      {expanded && (
        <div className="pt-2.5 mt-1 border-t border-[var(--border)] flex justify-center">
          <button
            type="button"
            className="text-[var(--text-meta)] text-[var(--accent)] bg-transparent border-0 p-0 font-medium"
            onClick={onOpenInbox}
          >
            查看全部短信与通知记录 →
          </button>
        </div>
      )}
    </div>
  );
};

export const BUILTIN_PLUGIN_RENDERERS: Record<string, CcaPluginDefinition> = {
  pickup: {
    id: 'pickup',
    render: (ctx) => {
      const now = Date.now();
      const sorted = [...ctx.events]
        .filter((ev) => !ctx.collectedPickups.includes(ev.id))
        .sort((a, b) => b.timestamp - a.timestamp);

      const pending: PendingPickupEntry[] = [];
      const seenKeys = new Set<string>();

      for (const ev of sorted) {
        const parsed = extractPickupCodes(`${ev.title} ${ev.body}`);
        if (!parsed) continue;
        const age = now - ev.timestamp;
        if ((parsed.kind === 'locker' || parsed.kind === 'food') && age > LOCKER_EXPIRE_MS) continue;
        if (parsed.kind === 'parcel' && age > PARCEL_EXPIRE_MS) continue;
        const dedupKey = `${parsed.kind}|${parsed.code.toLowerCase()}|${parsed.station.trim().toLowerCase()}|${formatDayBucket(ev.timestamp)}`;
        if (seenKeys.has(dedupKey)) continue;
        seenKeys.add(dedupKey);
        pending.push({ ev, ...parsed });
      }

      const activeShipments = (ctx.shipments || []).filter(
        (s) => s.status !== 'signed' && !s.trackingNo.startsWith('PICKUP-')
      );
      if (pending.length === 0 && activeShipments.length === 0) return null;

      return (
        <PickupCard
          items={pending}
          shipments={ctx.shipments || []}
          onMarkCollected={ctx.onMarkPickupCollected}
          onOpenInbox={() => ctx.onJumpTab('feed', 'inbox')}
          onRefreshInbox={ctx.onRefreshInbox}
          onRefreshShipments={ctx.onRefreshShipments}
          onAddShipment={ctx.onAddShipment}
          onToast={ctx.onToast}
        />
      );
    },
  },
  'day-brief': {
    id: 'day-brief',
    render: (ctx) => {
      if (ctx.calendarEvents.length === 0) return null;
      const upcoming = ctx.calendarEvents.slice(0, 2);
      return (
        <div className="cca-card px-4 py-3.5">
          <div className="flex items-center justify-between gap-2 pb-2 border-b border-[var(--border)]">
            <span className="flex items-center gap-1.5 font-semibold text-[var(--text)]">
              <Calendar size={14} className="text-[var(--accent)]" />
              近期日程
            </span>
            <button
              type="button"
              className="text-[var(--text-meta)] text-[var(--accent)] bg-transparent border-0 p-0 font-medium"
              onClick={() => {
                const lines = upcoming
                  .map((e) => `- ${formatShortTime(e.startMs)} ${e.title}${e.location ? `（${e.location}）` : ''}`)
                  .join('\n');
                ctx.onSendPrompt(`这是我接下来的日程：\n${lines}\n请帮我简单安排时间并提醒注意事项。`);
              }}
            >
              让助手规划
            </button>
          </div>
          <div className="flex flex-col divide-y divide-[var(--border)]">
            {upcoming.map((ev) => (
              <div key={ev.id} className="flex items-center justify-between gap-3 py-2 last:pb-0.5">
                <span className="truncate text-[var(--text)]">{ev.title}</span>
                <span className="t-meta tabular shrink-0">{formatShortTime(ev.startMs)}</span>
              </div>
            ))}
          </div>
        </div>
      );
    },
  },
};

export function renderCustomPluginChip(
  plugin: CustomPluginItem,
  onSendPrompt: (text: string) => void,
  onOpenUrl: (url: string, label: string) => void
) {
  return (
    <button
      key={plugin.id}
      type="button"
      className="cca-btn-ghost py-1.5 px-2.5 shrink-0"
      onClick={() => {
        if (plugin.kind === 'prompt') {
          onSendPrompt(plugin.payload);
        } else {
          onOpenUrl(plugin.payload, plugin.name);
        }
      }}
    >
      <span>{plugin.name}</span>
      {plugin.kind === 'deeplink' && (
        <ArrowUpRight size={13} className="text-[var(--text-muted)]" />
      )}
    </button>
  );
}
