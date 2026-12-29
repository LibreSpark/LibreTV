import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { GET } from './route';
import { SESSION_COOKIE, signSession } from '@/lib/auth';

/** 详情接口路由测试：确认 vod_play_url 的集名经 /api/detail 序列化后完整透传到前端 */

const state = vi.hoisted(() => ({
  rawText: '',
  cache: new Map<string, unknown>(),
}));

vi.mock('@/lib/fetch-utils', () => ({
  fetchUpstream: vi.fn(async () => new Response(state.rawText, { status: 200 })),
  getCache: (key: string) => state.cache.get(key),
  setCache: (key: string, value: unknown) => state.cache.set(key, value),
}));

vi.mock('@/lib/ssrf', () => ({
  checkUpstreamAllowed: vi.fn(async () => ({ ok: true })),
}));

beforeAll(() => {
  process.env.PASSWORD = 'test-password';
  delete process.env.PROXY_SECRET;
});

beforeEach(() => {
  state.rawText = '';
  state.cache.clear();
});

function makeRequest(id = '123'): Request {
  const { token } = signSession();
  const source = { key: 'test', name: '测试源', url: 'https://vod.example.com/api.php/provide/vod' };
  const sp = new URLSearchParams({ id, source: JSON.stringify(source) });
  return new Request(`https://local.test/api/detail?${sp.toString()}`, {
    headers: { cookie: `${SESSION_COOKIE}=${token}` },
  });
}

describe('GET /api/detail 集名透传', () => {
  it('返回 episodes 与带源站集名的 episodeItems', async () => {
    state.rawText = JSON.stringify({
      list: [
        {
          vod_id: 123,
          vod_name: '综艺测试',
          vod_play_url:
            '第20261217期上$https://cdn.example.com/1.m3u8#第20261217期下$https://cdn.example.com/2.m3u8#$https://cdn.example.com/3.m3u8',
        },
      ],
    });

    const res = await GET(makeRequest());
    const data = await res.json();
    expect(res.status).toBe(200);
    expect(data.episodes).toEqual([
      'https://cdn.example.com/1.m3u8',
      'https://cdn.example.com/2.m3u8',
      'https://cdn.example.com/3.m3u8',
    ]);
    expect(data.episodeItems).toEqual([
      { name: '第20261217期上', url: 'https://cdn.example.com/1.m3u8' },
      { name: '第20261217期下', url: 'https://cdn.example.com/2.m3u8' },
      { url: 'https://cdn.example.com/3.m3u8' },
    ]);
  });

  it('命中缓存后响应仍包含 episodeItems', async () => {
    state.rawText = JSON.stringify({
      list: [{ vod_id: 123, vod_name: '综艺测试', vod_play_url: '第01期$https://cdn.example.com/1.m3u8' }],
    });
    await GET(makeRequest());
    const cachedRes = await GET(makeRequest());
    const data = await cachedRes.json();
    expect(data.episodeItems).toEqual([{ name: '第01期', url: 'https://cdn.example.com/1.m3u8' }]);
  });
});
