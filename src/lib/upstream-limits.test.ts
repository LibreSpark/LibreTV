import { describe, expect, it } from 'vitest';
import { readBytesWithLimit, readTextWithLimit } from './upstream-limits';

describe('readBytesWithLimit', () => {
  it('allows a body within the limit', async () => {
    const res = new Response('hello', { status: 200 });
    expect(new TextDecoder().decode(await readBytesWithLimit(res, 10, '测试'))).toBe('hello');
  });

  it('rejects a streamed body that exceeds the limit', async () => {
    const res = new Response('0123456789', { status: 200 });
    await expect(readTextWithLimit(res, 5, '测试')).rejects.toThrow('体积超出上限');
  });

  it('rejects using Content-Length before reading the body', async () => {
    const res = new Response('x', {
      status: 200,
      headers: { 'Content-Length': '100' },
    });
    await expect(readBytesWithLimit(res, 10, '测试')).rejects.toThrow('体积超出上限');
  });
});
