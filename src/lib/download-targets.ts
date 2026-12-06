import type { SaveTarget } from './download-saver';

/**
 * 下载保存目标的短期登记处。
 *
 * 保存目标必须在用户手势内通过 `pickSaveTarget()` 取得，而任务可能因为并发上限
 * 排队数秒甚至更久。把目标挂在全局单槽上会让后一个入队的任务覆盖前一个排队
 * 任务的 FS Access writer；这里改为按 taskId 索引，取走（take）即完成所有权移交。
 *
 * 目标一旦被取走，调用方负责在成功时 close、在失败/取消时 abort；本登记处只管
 * 「尚未启动」与「被替换/丢弃」的目标，避免重复持有同一个 writer。
 */
export class DownloadTargetRegistry {
  private readonly pending = new Map<string, SaveTarget>();

  /** 登记一个等待任务启动的目标；同 id 的旧目标会被释放，防止 writer 泄漏。 */
  setPending(taskId: string, target: SaveTarget): void {
    const previous = this.pending.get(taskId);
    if (previous && previous !== target) void safeAbort(previous);
    this.pending.set(taskId, target);
  }

  hasPending(taskId: string): boolean {
    return this.pending.has(taskId);
  }

  /** 取出并移交所有权；没有登记时返回 undefined，调用方应走「目标已失效」分支。 */
  takePending(taskId: string): SaveTarget | undefined {
    const target = this.pending.get(taskId);
    if (target) this.pending.delete(taskId);
    return target;
  }

  /** 丢弃尚未启动的目标；可同时传入已启动任务的 active target 一并 abort。 */
  async discard(taskId: string, active?: SaveTarget): Promise<void> {
    const pending = this.pending.get(taskId);
    this.pending.delete(taskId);
    await Promise.all([pending && safeAbort(pending), active && safeAbort(active)]);
  }

  clear(): void {
    for (const target of this.pending.values()) void safeAbort(target);
    this.pending.clear();
  }
}

/** abort 在「已关闭」的 writer 上会抛，释放路径不能因此中断。 */
async function safeAbort(target: SaveTarget): Promise<void> {
  try {
    await target.abort();
  } catch {
    // 已关闭/已释放：忽略
  }
}

/** 保存目标失效时的显式错误目标：绝不静默空写，引导用户重新选择。 */
export function createInvalidSaveTarget(): SaveTarget {
  return {
    kind: 'memory',
    filename: '',
    write: async () => {
      throw new Error('保存位置已失效，请点击「继续」重新选择');
    },
    close: async () => {},
    abort: async () => {},
    savedUrl: () => null,
  };
}
