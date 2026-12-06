'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { Drawer } from './drawer';
import { Icon } from './icon';
import { useToast } from './toast';
import { db, type DownloadStatus, type DownloadTaskEntry } from '@/lib/db';
import {
  PauseResumeController,
  clearDownloadChunks,
  runDownloadJob,
  supportsChunkCache,
  type DownloadProgress,
} from '@/lib/m3u8-downloader';
import { loadDownloadSettings, saveDownloadSettings } from '@/lib/download-settings';
import { createInvalidSaveTarget, DownloadTargetRegistry } from '@/lib/download-targets';
import {
  detectSavingCapability,
  pickSaveTarget,
  releaseSavedBlob,
  triggerBrowserDownload,
  type SaveTarget,
} from '@/lib/download-saver';
import { Switch } from './settings-shared';

/**
 * 全局下载管理器（UI 采用本站 Drawer 模式）：
 * - 入口：header 下载图标 + 播放页「下载本集」（均派发 window 事件）；
 * - 并发：全局最多同时进行 3 个任务，其余排队（waiting）；
 * - 断点：已下载分片写入 Cache Storage（网络层断点）；
 *   保存目标（FS Access / 内存）活不过页面刷新，恢复时由用户点击「继续」重新选择。
 * - 「下载完成」不等于「已保存到设备」：内存聚合只能发起浏览器下载、拿不到回执，
 *   这类任务标成「已生成，待保存」并保留 Blob 到记录删除为止，面板给「保存到设备」
 *   重入口；页面刷新后 Blob 必然丢失，只能「重新下载」（issue #977）。
 */

const MAX_CONCURRENT_DOWNLOADS = 3;
/** 进度落库节流间隔：整集动辄上千分片，逐片「写库 + 全量查询 + setState」会把长任务页面拖垮 */
const PROGRESS_PERSIST_INTERVAL_MS = 1000;
const ADD_TASK_EVENT = 'libretv:add-download';
const SHOW_MANAGER_EVENT = 'libretv:show-download-manager';
export const DOWNLOADS_UPDATED_EVENT = 'libretv:downloads-updated';

export interface AddDownloadPayload {
  url: string;
  title: string;
  format?: 'TS' | 'MP4';
}

/** 运行中的任务句柄（不进持久化） */
interface RunningHandle {
  abort: AbortController;
  pause: PauseResumeController;
  /** 当前持有 writer 的保存目标；取消/失败时据此释放文件锁 */
  target: SaveTarget;
}

export function DownloadManager({ isOpen, onClose }: { isOpen: boolean; onClose: () => void }) {
  const { toast } = useToast();
  const [tasks, setTasks] = useState<DownloadTaskEntry[]>([]);
  const [capability, setCapability] = useState<'fs-access' | 'memory'>('memory');
  const [chunkCache, setChunkCache] = useState(true);
  const [proxy, setProxy] = useState(false);
  const running = useRef(new Map<string, RunningHandle>());
  /**
   * 排队中、尚未移交给 runDownloadJob 的保存目标。按 taskId 分槽，避免并发入队时
   * 后一个任务覆盖前一个任务的 FS Access writer。
   */
  const targets = useRef(new DownloadTargetRegistry());
  /**
   * 内存聚合任务完成后的保存目标（taskId → target）。只在本组件生命周期内有效：
   * 页面刷新后 Blob 随之丢失，此时「保存到设备」降级为「重新下载」。
   */
  const savedTargets = useRef(new Map<string, SaveTarget>());

  const refresh = useCallback(() => {
    void db.downloads.orderBy('createdAt').reverse().toArray().then(setTasks);
  }, []);

  const updateEntry = useCallback(async (id: string, patch: Partial<DownloadTaskEntry>) => {
    await db.downloads.update(id, { ...patch, updatedAt: Date.now() });
    refresh();
  }, [refresh]);

  // 下载设置在挂载时读取：抽屉关闭时 header / 播放页也会派发入队事件，
  // 若只在打开抽屉时才读，关闭状态下加入的任务会漏掉用户的中转偏好
  useEffect(() => {
    setProxy(loadDownloadSettings().proxy);
  }, []);

  /** 释放排队中或已启动但尚未成功交付的保存目标；abort 内部已吞掉「已关闭」异常 */
  const releaseTarget = useCallback(async (taskId: string, active?: SaveTarget) => {
    await targets.current.discard(taskId, active);
  }, []);

  // —— 任务启动：取回排队时选好的目标 → runDownloadJob ——
  const startTask = useCallback(
    async (entry: DownloadTaskEntry) => {
      if (running.current.has(entry.id)) return;
      // 目标在用户手势内选好并按 taskId 排队。取走即移交所有权：成功时由
      // runDownloadJob close，失败/取消时由本函数或 onCancel abort。
      const target = targets.current.takePending(entry.id) ?? createInvalidSaveTarget();
      const abort = new AbortController();
      const pause = new PauseResumeController();
      running.current.set(entry.id, { abort, pause, target });
      try {
        await updateEntry(entry.id, { status: 'downloading' });
      } catch {
        await releaseTarget(entry.id, target);
        running.current.delete(entry.id);
        scheduleNext();
        return;
      }

      // 完成状态要按目标类型区分「已落盘」与「仅发起下载」（#977）。
      const savedToDisk = target.kind === 'fs';

      // 进度：UI 走本地 state 实时刷新，落库按固定间隔节流。整集动辄上千分片，
      // 逐片 updateEntry（写库 + 全量查询 + setState）会让页面越下越卡，
      // 极端情况下长任务被浏览器判定为无响应
      let lastPersistAt = 0;
      const onProgress = (p: DownloadProgress) => {
        const status: DownloadStatus = p.status === 'done' ? 'completed' : p.status === 'error' ? 'error' : 'downloading';
        // 完成的那一刻就把落盘语义写进状态，避免「已完成」闪一下再变「待保存」
        const patch: Partial<DownloadTaskEntry> = status === 'completed'
          ? { finished: p.current, total: p.total, status, savedToDisk }
          : { finished: p.current, total: p.total, status };
        setTasks((prev) => prev.map((t) => (t.id === entry.id ? { ...t, ...patch } : t)));
        const now = Date.now();
        // 状态切换（完成/失败/处理中）必须立刻持久化，纯进度才节流
        if (p.status === 'downloading' && now - lastPersistAt < PROGRESS_PERSIST_INTERVAL_MS) return;
        lastPersistAt = now;
        void db.downloads.update(entry.id, { ...patch, updatedAt: now });
      };

      const job = runDownloadJob({
        taskId: entry.id,
        url: entry.url,
        title: entry.title,
        format: entry.format,
        signal: abort.signal,
        pause,
        // 中转开关在任务启动时取当前值：切换只影响之后开始的任务，
        // 已在跑的任务保持原有链路，不会下到一半换源
        proxy,
        onProgress,
        target,
      });

      void job
        .then(async () => {
          // runDownloadJob 在 abort 后是「静默返回」而非 reject：这里必须再判一次，
          // 否则 onCancel 删掉记录后，迟到的完成回调又把任务写回「已完成」。
          if (abort.signal.aborted) return;
          // 内存聚合的产物留在内存里（不定时 revoke），用户发现浏览器没保存时
          // 可以再点一次「保存到设备」；fs 直写没有可重放的对象。
          if (!savedToDisk && target.savedUrl()) savedTargets.current.set(entry.id, target);
          await updateEntry(entry.id, { status: 'completed', savedToDisk });
          void clearDownloadChunks(entry.id);
          toast(
            savedToDisk
              ? `《${entry.title}》已保存到所选位置`
              : `《${entry.title}》已生成，请在浏览器下载列表确认；没保存成功可点「保存到设备」`,
            'success'
          );
        })
        .catch(async (err: Error) => {
          // 失败路径必须 abort：pickSaveTarget 已经 getWriter()，不释放会留下
          // .crswap 临时文件与文件锁（内存模式则残留整集 chunks）。
          await releaseTarget(entry.id, target);
          if (abort.signal.aborted) return; // 用户取消：状态已在取消处理里写好
          await updateEntry(entry.id, { status: 'error' });
          toast(`《${entry.title}》下载失败：${err.message}`, 'error');
        })
        .finally(() => {
          running.current.delete(entry.id);
          scheduleNext();
        });
    },
    // scheduleNext 刻意不进依赖：它与 startTask 相互引用，进依赖会让回调每帧重建
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [toast, updateEntry, proxy, releaseTarget]
  );

  // —— 全局并发调度 ——
  const scheduleNext = useCallback(() => {
    void (async () => {
      const runningCount = running.current.size;
      if (runningCount >= MAX_CONCURRENT_DOWNLOADS) return;
      const all = await db.downloads.orderBy('createdAt').toArray();
      const waiting = all.filter((t) => t.status === 'waiting' && !running.current.has(t.id));
      for (const t of waiting.slice(0, MAX_CONCURRENT_DOWNLOADS - runningCount)) {
        // 没有登记目标的任务（页面刷新恢复）会走「目标已失效」分支，引导用户点「继续」重选。
        void startTask({ ...t, format: t.format });
      }
    })();
  }, [startTask]);

  // —— 事件：新增任务（用户手势内触发，可安全弹文件选择器） ——
  // 监听器必须常驻：播放页「下载本集」在抽屉关闭时也会派发事件，
  // 若仅 isOpen 时注册，事件会凭空丢失——toast 提示了入队，实际什么都没发生
  useEffect(() => {
    const onAdd = (e: Event) => {
      const detail = (e as CustomEvent<AddDownloadPayload>).detail;
      if (!detail?.url || !detail?.title) return;
      // 无 Cache Storage（HTTP 访问 / 老浏览器）时下载必然失败——分片无处暂存。
      // 在入队这一步就讲清楚，别让用户等到任务跑到一半才看到报错
      if (!supportsChunkCache()) {
        toast('当前环境不支持下载缓存（需通过 HTTPS 访问），无法下载', 'error');
        return;
      }
      void (async () => {
        const format = detail.format ?? 'MP4';
        const id = `dl_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
        const entry: DownloadTaskEntry = {
          id,
          url: detail.url,
          title: detail.title,
          format,
          status: 'waiting',
          finished: 0,
          total: 0,
          errorNum: 0,
          createdAt: Date.now(),
          updatedAt: Date.now(),
        };
        // 用户手势内预选保存目标（FS Access 弹窗必须在手势内）
        try {
          const target = await pickSaveTarget(`${detail.title}.${format.toLowerCase()}`);
          targets.current.setPending(id, target);
        } catch (err) {
          if (err instanceof Error && err.message.includes('取消')) {
            toast('已取消下载', 'info');
            return;
          }
        }
        await db.downloads.put(entry);
        refresh();
        scheduleNext();
        toast(`《${detail.title}》已加入下载队列`, 'success');
      })();
    };

    window.addEventListener(ADD_TASK_EVENT, onAdd);
    return () => {
      window.removeEventListener(ADD_TASK_EVENT, onAdd);
    };
  }, [refresh, scheduleNext, toast]);

  // 抽屉打开时：刷新保存能力与任务列表，并启动排队中的任务
  useEffect(() => {
    if (!isOpen) return;
    setCapability(detectSavingCapability());
    setChunkCache(supportsChunkCache());
    // 顺带重读下载设置：多标签页下另一处改了开关也能同步过来
    setProxy(loadDownloadSettings().proxy);
    refresh();
    scheduleNext();
  }, [isOpen, refresh, scheduleNext]);

  const onToggleProxy = (next: boolean) => {
    // 以落库结果为准回写 state：存储不可用（隐私模式）时 UI 不能假装已保存
    setProxy(saveDownloadSettings({ proxy: next }).proxy);
    toast(
      next ? '已开启下载中转，新任务经服务器转发' : '已关闭下载中转，新任务直连源站',
      'info'
    );
  };

  const onPauseResume = async (entry: DownloadTaskEntry) => {
    const handle = running.current.get(entry.id);
    if (handle && entry.status === 'downloading') {
      handle.pause.pause();
      await updateEntry(entry.id, { status: 'paused' });
      return;
    }
    if (entry.status === 'paused' || entry.status === 'waiting' || entry.status === 'error') {
      // 恢复：需要用户手势内重选保存目标（浏览器限制）
      try {
        const target = await pickSaveTarget(`${entry.title}.${entry.format.toLowerCase()}`);
        targets.current.setPending(entry.id, target);
        if (running.current.has(entry.id)) return;
        await updateEntry(entry.id, { status: 'waiting' });
        scheduleNext();
      } catch (err) {
        if (err instanceof Error && err.message.includes('取消')) toast('已取消', 'info');
      }
      return;
    }
    void handle; // downloading 且无 handle：状态漂移，等待调度器自愈
  };

  /**
   * 重新把内存聚合产物交给浏览器（issue #977）。
   * 浏览器仍然不给落盘回执，所以这里只说「已再次发起保存」，落没落由用户核对；
   * 但代价从「重下整集」降为「再点一次」。
   */
  const onResave = (entry: DownloadTaskEntry) => {
    const target = savedTargets.current.get(entry.id);
    const url = target?.savedUrl();
    if (!target || !url) {
      toast('暂存数据已失效，请重新下载', 'error');
      return;
    }
    triggerBrowserDownload(url, target.filename || `${entry.title}.${entry.format.toLowerCase()}`);
    toast(`已再次把《${entry.title}》交给浏览器保存，请在下载列表中确认`, 'info');
  };

  /** Blob 随页面刷新丢失（内存产物不入库）：在手势内重选保存位置后整集重下 */
  const onRedownload = async (entry: DownloadTaskEntry) => {
    try {
      const target = await pickSaveTarget(`${entry.title}.${entry.format.toLowerCase()}`);
      targets.current.setPending(entry.id, target);
      const previous = savedTargets.current.get(entry.id);
      if (previous) releaseSavedBlob(previous);
      savedTargets.current.delete(entry.id);
      await updateEntry(entry.id, { status: 'waiting', finished: 0 });
      scheduleNext();
      toast(`《${entry.title}》已重新加入下载队列`, 'success');
    } catch (err) {
      if (err instanceof Error && err.message.includes('取消')) toast('已取消', 'info');
    }
  };

  const onCancel = async (entry: DownloadTaskEntry) => {
    const handle = running.current.get(entry.id);
    if (handle) {
      handle.abort.abort();
      running.current.delete(entry.id);
    }
    // 排队中尚未启动的 writer、或正在下载的目标都要释放，否则 .crswap / 文件锁会残留。
    await releaseTarget(entry.id, handle?.target);
    // 记录删掉就没有地方再触发保存了，内存产物随之释放，避免整集字节悬在页面里
    const pending = savedTargets.current.get(entry.id);
    if (pending) {
      releaseSavedBlob(pending);
      savedTargets.current.delete(entry.id);
    }
    await clearDownloadChunks(entry.id);
    await db.downloads.delete(entry.id);
    refresh();
    // 终态（已完成/失败）删的是记录而非终止任务；fs 直写的文件在用户选定的位置，不受影响
    toast(
      pending
        ? `《${entry.title}》已删除记录，未确认保存的暂存内容同时丢弃`
        : entry.status === 'completed' || entry.status === 'error'
          ? `《${entry.title}》已删除下载记录`
          : `《${entry.title}》已取消下载`,
      'info'
    );
  };

  const statusLabel: Record<DownloadTaskEntry['status'], string> = {
    waiting: '排队中',
    downloading: '下载中',
    paused: '已暂停',
    completed: '已完成',
    error: '失败',
  };

  /**
   * 「已完成」只在能确认落盘时说：内存聚合的任务标「已生成，待保存」，
   * 免得浏览器其实没保存、界面却报喜（issue #977）。
   */
  const entryLabel = (t: DownloadTaskEntry) =>
    t.status === 'completed' && t.savedToDisk === false ? '已生成，待保存' : statusLabel[t.status];

  return (
    <Drawer open={isOpen} onClose={onClose} title="下载管理" width="max-w-lg">
      <div className="space-y-3">
        <div className="card p-3 flex items-start justify-between gap-3">
          <div className="min-w-0">
            <p className="text-sm text-content">经服务器中转下载</p>
            <p className="text-xs text-faint">
              直连被跨域 / 防盗链 / 混合内容拦下时开启：整集流量（含分片与密钥）经服务器转发，
              带宽由部署者承担。仅对之后开始的任务生效。
            </p>
          </div>
          <Switch checked={proxy} onChange={onToggleProxy} label="经服务器中转下载" />
        </div>
        <p className="text-xs text-faint">
          保存能力：{capability === 'fs-access' ? '磁盘直写（边下边存）' : '内存聚合（完成后浏览器下载）'}
          {capability === 'memory' && '，浏览器不回报是否已保存'}
          {chunkCache ? ' · 支持断点续传' : ' · 当前环境无断点缓存（需 HTTPS 访问）'} ·
          同时进行 {Math.min(running.current.size, MAX_CONCURRENT_DOWNLOADS)}/{MAX_CONCURRENT_DOWNLOADS} 个任务
        </p>
        {tasks.length === 0 && (
          <div className="py-10 text-center text-sm text-faint">
            暂无下载任务。在播放页点击「下载本集」开始。
          </div>
        )}
        {tasks.map((t) => (
          <div key={t.id} className="card p-3 space-y-2">
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <p className="text-sm text-content truncate">{t.title}</p>
                <p className="text-xs text-faint">
                  {t.format.toUpperCase()} · {entryLabel(t)}
                  {t.status === 'downloading' && t.total > 0 ? ` · ${t.finished}/${t.total} 分片` : ''}
                </p>
              </div>
              <div className="flex items-center gap-1 shrink-0">
                {t.status === 'downloading' && (
                  <button
                    type="button"
                    className="px-2 py-1 rounded bg-chip hover:bg-hover text-xs text-content transition-colors"
                    onClick={() => void onPauseResume(t)}
                  >
                    暂停
                  </button>
                )}
                {(t.status === 'paused' || t.status === 'waiting' || t.status === 'error') && (
                  <button
                    type="button"
                    className="px-2 py-1 rounded bg-chip hover:bg-hover text-xs text-content transition-colors"
                    onClick={() => void onPauseResume(t)}
                  >
                    继续
                  </button>
                )}
                {t.status === 'completed' && t.savedToDisk === false && savedTargets.current.has(t.id) && (
                  <button
                    type="button"
                    className="px-2 py-1 rounded bg-chip hover:bg-hover text-xs text-content transition-colors"
                    onClick={() => onResave(t)}
                  >
                    保存到设备
                  </button>
                )}
                {t.status === 'completed' && t.savedToDisk === false && !savedTargets.current.has(t.id) && (
                  <button
                    type="button"
                    className="px-2 py-1 rounded bg-chip hover:bg-hover text-xs text-content transition-colors"
                    onClick={() => void onRedownload(t)}
                  >
                    重新下载
                  </button>
                )}
                <button
                  type="button"
                  aria-label="删除下载任务"
                  className="p-1.5 rounded bg-chip hover:bg-hover text-content transition-colors"
                  onClick={() => void onCancel(t)}
                >
                  <Icon name="close" className="w-4 h-4" />
                </button>
              </div>
            </div>
            {t.status === 'completed' && t.savedToDisk === false && (
              <p className="text-xs text-faint">
                {savedTargets.current.has(t.id)
                  ? '内存聚合无法确认浏览器是否真的保存：请到浏览器下载列表核对，没保存成功就再点「保存到设备」。'
                  : '暂存内容已随页面刷新丢失，需要整集重新下载。'}
              </p>
            )}
            {(t.status === 'downloading' || t.status === 'paused' || t.status === 'completed') && t.total > 0 && (
              <div className="h-1.5 rounded-full bg-chip overflow-hidden">
                <div
                  className="h-full bg-accent transition-all"
                  style={{ width: `${t.total > 0 ? Math.min(100, Math.round((t.finished / t.total) * 100)) : 0}%` }}
                />
              </div>
            )}
          </div>
        ))}
      </div>
    </Drawer>
  );
}

/** 播放页等处调用：把一集加入下载队列（必须在用户手势内调用） */
export function enqueueDownload(payload: AddDownloadPayload): void {
  window.dispatchEvent(new CustomEvent(ADD_TASK_EVENT, { detail: payload }));
}

/** header 等处调用：打开下载管理器 */
export function requestShowDownloadManager(): void {
  window.dispatchEvent(new CustomEvent(SHOW_MANAGER_EVENT));
}

/** 全局挂载点：根布局渲染一次，监听打开事件 */
export function GlobalDownloadManager() {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const onShow = () => setOpen(true);
    window.addEventListener(SHOW_MANAGER_EVENT, onShow);
    return () => window.removeEventListener(SHOW_MANAGER_EVENT, onShow);
  }, []);
  return <DownloadManager isOpen={open} onClose={() => setOpen(false)} />;
}

