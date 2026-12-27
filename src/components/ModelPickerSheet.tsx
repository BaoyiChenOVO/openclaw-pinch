import React from 'react';
import { Check, RefreshCw, X } from 'lucide-react';
import type { CCAModelOption } from '../types/cca';
import { BottomSheet } from './BottomSheet';

interface ModelPickerSheetProps {
  open: boolean;
  models: CCAModelOption[];
  primary: string;
  selectedModel: string;
  loading?: boolean;
  onRefresh: () => void;
  onSelect: (ref: string) => void;
  onSetDefault: (ref: string) => void;
  onClose: () => void;
}

export const ModelPickerSheet: React.FC<ModelPickerSheetProps> = ({
  open,
  models,
  primary,
  selectedModel,
  loading,
  onRefresh,
  onSelect,
  onSetDefault,
  onClose,
}) => {
  const primaryOption = models.find((m) => m.ref === primary);
  const primaryLabel = primaryOption?.name || primary || '网关默认';
  const showSetDefault = Boolean(selectedModel && selectedModel !== primary);

  return (
    <BottomSheet
      open={open}
      onClose={onClose}
      ariaLabel="选择模型"
      header={
        <>
          <h2 className="t-heading m-0">选择模型</h2>
          <div className="flex items-center gap-1">
            <button
              type="button"
              aria-label="刷新"
              className="cca-icon-btn"
              onClick={onRefresh}
            >
              <RefreshCw size={16} className={loading ? 'animate-spin' : ''} />
            </button>
            <button
              type="button"
              aria-label="关闭"
              className="cca-icon-btn"
              onClick={onClose}
            >
              <X size={18} />
            </button>
          </div>
        </>
      }
    >
      <div className="cca-group divide-y divide-[var(--border)]">
        <button
          type="button"
          className="w-full px-4 py-3.5 bg-transparent border-0 flex items-center justify-between gap-3 text-left cca-card-press"
          onClick={() => {
            onSelect('');
            onClose();
          }}
        >
          <div className="min-w-0">
            <div className="font-medium text-[var(--text)]">跟随默认</div>
            <div className="t-meta truncate">{primaryLabel}</div>
          </div>
          {!selectedModel && (
            <Check size={18} className="text-[var(--accent)] shrink-0 cca-pop-in" />
          )}
        </button>

        {models.map((m) => {
          const active = selectedModel === m.ref;
          return (
            <button
              key={m.ref}
              type="button"
              className="w-full px-4 py-3.5 bg-transparent border-0 flex items-center justify-between gap-3 text-left cca-card-press"
              onClick={() => {
                onSelect(m.ref);
                onClose();
              }}
            >
              <div className="min-w-0">
                <div className="font-medium text-[var(--text)] truncate">
                  {m.name}
                </div>
                <div className="t-meta truncate">{m.providerName}</div>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                {m.ref === primary && (
                  <span className="t-meta text-[var(--ok)]">默认</span>
                )}
                {active && (
                  <Check size={18} className="text-[var(--accent)] cca-pop-in" />
                )}
              </div>
            </button>
          );
        })}
      </div>

      {showSetDefault && (
        <button
          type="button"
          className="cca-btn-ghost w-full py-2.5 mt-3"
          onClick={() => onSetDefault(selectedModel)}
        >
          同时设为全局默认
        </button>
      )}
    </BottomSheet>
  );
};
