import { describe, expect, it, vi } from 'vitest';
import { DownloadTargetRegistry, createInvalidSaveTarget } from './download-targets';
import type { SaveTarget } from './download-saver';

function makeTarget(id: string): SaveTarget {
  return {
    kind: 'memory',
    filename: `${id}.mp4`,
    write: vi.fn(async () => {}),
    close: vi.fn(async () => {}),
    abort: vi.fn(async () => {}),
    savedUrl: () => null,
  };
}

describe('DownloadTargetRegistry', () => {
  it('keeps queued targets separated by task id', () => {
    const registry = new DownloadTargetRegistry();
    const first = makeTarget('first');
    const second = makeTarget('second');
    registry.setPending('first', first);
    registry.setPending('second', second);

    expect(registry.hasPending('first')).toBe(true);
    expect(registry.takePending('second')).toBe(second);
    expect(registry.takePending('first')).toBe(first);
    expect(registry.takePending('first')).toBeUndefined();
  });

  it('aborts the previous target when a task re-picks its save location', () => {
    const registry = new DownloadTargetRegistry();
    const old = makeTarget('old');
    const next = makeTarget('next');
    registry.setPending('task', old);
    registry.setPending('task', next);

    expect(old.abort).toHaveBeenCalledOnce();
    expect(registry.takePending('task')).toBe(next);
  });

  it('discards pending and active targets even when abort rejects', async () => {
    const registry = new DownloadTargetRegistry();
    const pending = makeTarget('pending');
    const active = makeTarget('active');
    vi.mocked(active.abort).mockRejectedValueOnce(new Error('writer already closed'));
    registry.setPending('task', pending);

    await expect(registry.discard('task', active)).resolves.toBeUndefined();
    expect(pending.abort).toHaveBeenCalledOnce();
    expect(active.abort).toHaveBeenCalledOnce();
    expect(registry.hasPending('task')).toBe(false);
  });

  it('provides an explicit invalid target instead of a silent empty file', async () => {
    const target = createInvalidSaveTarget();
    await expect(target.write(new Uint8Array([1]))).rejects.toThrow('保存位置已失效');
  });
});
