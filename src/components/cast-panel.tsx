'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

/**
 * 投屏面板：把当前集推给客厅电视（DLNA），投上去之后电视自己播、自己控制，
 * 手机这边关掉页面/继续干别的都不影响电视。
 *
 * 设备地址不再让用户填：打开面板就自动发现局域网里的电视
 * （SSDP + 网段扫描，逻辑在 lib/dlna.ts 的 discover 里）。手动输入只作为兜底折叠项。
 */

const STORAGE_KEY = 'libretv-cast-device';

export interface CastSession {
  host: string;
  name: string;
}

export interface CastStatusInfo {
  state: string;
  position: number;
  duration: number;
}

interface CastDeviceInfo {
  host: string;
  name: string;
}

interface CastPanelProps {
  open: boolean;
  /** 正在投屏的设备；null 表示未投屏 */
  casting: CastSession | null;
  /** 电视当前播放状态（轮询得到，投屏后展示） */
  status: CastStatusInfo | null;
  onClose: () => void;
  /** 把当前集投到指定设备 */
  onCast: (device: CastDeviceInfo) => Promise<void>;
  /** 对电视下发 play / pause / stop */
  onControl: (command: 'play' | 'pause' | 'stop') => void;
}

/** 上次成功的设备，供播放页「一键投屏」用 */
export function loadSavedDevice(): CastDeviceInfo | null {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as CastDeviceInfo;
    if (parsed && typeof parsed.host === 'string' && parsed.host) return parsed;
  } catch {
    /* 脏数据忽略 */
  }
  return null;
}

export function saveDevice(device: CastDeviceInfo): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(device));
  } catch {
    /* 隐私模式下写不进去，不影响本次投屏 */
  }
}

const STATE_LABEL: Record<string, string> = {
  PLAYING: '播放中',
  PAUSED_PLAYBACK: '已暂停',
  STOPPED: '已结束',
  TRANSITIONING: '缓冲中',
  NO_MEDIA_PRESENT: '空闲',
};

function formatTime(seconds: number): string {
  const total = Math.max(0, Math.floor(seconds));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
}

async function callCast(payload: Record<string, unknown>) {
  const res = await fetch('/api/cast', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error((data as { error?: string })?.error || '请求失败');
  return data as { devices?: CastDeviceInfo[]; device?: CastDeviceInfo; ok?: boolean };
}

export function CastPanel({ open, casting, status, onClose, onCast, onControl }: CastPanelProps) {
  const [devices, setDevices] = useState<CastDeviceInfo[]>([]);
  const [discovering, setDiscovering] = useState(false);
  const [busyHost, setBusyHost] = useState('');
  const [message, setMessage] = useState('');
  const [manualOpen, setManualOpen] = useState(false);
  const [manualHost, setManualHost] = useState('');
  const [mounted, setMounted] = useState(false);

  useEffect(() => {
    setMounted(true);
  }, []);

  const runDiscovery = useCallback(async (force = false) => {
    setDiscovering(true);
    setMessage('');
    try {
      const data = await callCast({ action: 'discover', force });
      setDevices(data.devices || []);
      if (!data.devices || data.devices.length === 0) {
        setMessage('没搜到电视：确认电视已开机、手机与电视在同一 WiFi。');
      }
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '搜索失败');
    } finally {
      setDiscovering(false);
    }
  }, []);

  // 每次打开面板自动发现；投屏中则不扫（省一次无用的扫描）
  const openedRef = useRef(false);
  useEffect(() => {
    if (!open) {
      openedRef.current = false;
      return;
    }
    if (casting) return;
    if (openedRef.current) return;
    openedRef.current = true;
    void runDiscovery();
  }, [open, casting, runDiscovery]);

  const handleCastTo = async (device: CastDeviceInfo) => {
    setBusyHost(device.host);
    setMessage('');
    try {
      await onCast(device);
      onClose();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '投屏失败');
    } finally {
      setBusyHost('');
    }
  };

  const handleManualConnect = async () => {
    const value = manualHost.trim();
    if (!value) return;
    setBusyHost(value);
    setMessage('');
    try {
      const data = await callCast({ action: 'probe', host: value });
      const device = data.device;
      if (!device) throw new Error('没找到这台设备');
      await handleCastTo(device);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '连接失败');
    } finally {
      setBusyHost('');
    }
  };

  if (!open || !mounted) return null;

  const stateLabel = status ? STATE_LABEL[status.state] || status.state : '已连接';
  const paused = status?.state === 'PAUSED_PLAYBACK';

  return createPortal(
    <div
      className="fixed inset-0 z-[9999] flex items-end sm:items-center justify-center bg-black/60 p-3"
      role="dialog"
      aria-modal="true"
      aria-label="投屏到电视"
    >
      <div className="w-full sm:max-w-sm rounded-2xl bg-surface-raised p-4 shadow-2xl max-h-[80vh] overflow-y-auto scrollbar-thin">
        <div className="flex items-center justify-between mb-3">
          <h3 className="text-sm font-semibold text-content">{casting ? '正在投屏' : '投屏到电视'}</h3>
          <button type="button" className="btn-ghost btn-sm px-2" onClick={onClose} aria-label="关闭">
            ✕
          </button>
        </div>

        {casting ? (
          <div className="space-y-3">
            <div className="rounded-lg bg-surface p-3">
              <p className="text-xs text-muted">电视正在独立播放</p>
              <p className="text-sm font-medium text-content mt-1">{casting.name || casting.host}</p>
              <p className="text-xs text-muted mt-1">
                {stateLabel}
                {status && status.duration > 0 && ` · ${formatTime(status.position)} / ${formatTime(status.duration)}`}
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              {paused ? (
                <button className="btn-primary text-xs" onClick={() => onControl('play')}>
                  继续
                </button>
              ) : (
                <button className="btn-ghost text-xs" onClick={() => onControl('pause')}>
                  暂停
                </button>
              )}
              <button className="btn-ghost text-xs" onClick={() => onControl('stop')}>
                停止投屏
              </button>
            </div>
            <p className="text-[11px] text-faint leading-relaxed">
              投屏后电视自己拉流，手机可以关页面、去干别的；这里的按钮只是远程遥控，不动也没关系。
            </p>
          </div>
        ) : (
          <div className="space-y-3">
            {devices.length > 0 && (
              <div className="space-y-2">
                {devices.map((device) => (
                  <button
                    key={device.host}
                    type="button"
                    className="w-full text-left rounded-lg bg-surface px-3 py-2.5 hover:bg-hover transition-colors disabled:opacity-60"
                    onClick={() => void handleCastTo(device)}
                    disabled={Boolean(busyHost)}
                  >
                    <span className="text-sm text-content">{device.name}</span>
                    <span className="block text-[11px] text-faint">
                      {busyHost === device.host ? '正在投屏…' : device.host}
                    </span>
                  </button>
                ))}
              </div>
            )}

            {discovering && (
              <p className="text-xs text-muted flex items-center gap-2">
                <span className="inline-block h-3 w-3 rounded-full border-2 border-muted border-t-transparent animate-spin" />
                正在搜索局域网里的电视…
              </p>
            )}

            <div className="flex flex-wrap gap-2">
              <button
                className="btn-ghost text-xs"
                onClick={() => void runDiscovery(true)}
                disabled={discovering || Boolean(busyHost)}
              >
                {devices.length > 0 ? '重新搜索' : '搜索电视'}
              </button>
              <button className="btn-ghost text-xs" onClick={() => setManualOpen((v) => !v)}>
                手动填地址
              </button>
            </div>

            {manualOpen && (
              <div className="flex gap-2">
                <input
                  className="input flex-1 text-sm"
                  value={manualHost}
                  placeholder="192.168.31.31"
                  onChange={(e) => setManualHost(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') void handleManualConnect();
                  }}
                />
                <button
                  className="btn-ghost text-xs shrink-0"
                  onClick={() => void handleManualConnect()}
                  disabled={Boolean(busyHost)}
                >
                  连接并投屏
                </button>
              </div>
            )}

            <p className="text-[11px] text-faint leading-relaxed">
              点电视名即把当前这一集投过去；电视自己拉流播放，手机不受影响。
            </p>
          </div>
        )}

        {message && <p className="text-xs text-danger mt-2">{message}</p>}
      </div>
    </div>,
    document.body
  );
}
