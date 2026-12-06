import { describe, expect, it } from 'vitest';
import { MAX_LIVE_SOURCES, MAX_VOD_SOURCES } from './source-list';
import { buildTvboxConfig } from './tvbox-export';
import { parseTvboxPayload } from './tvbox-parser';
import type { SourceListPayload } from './types';

const payload: SourceListPayload = {
  sources: [
    { name: '影视源 A', url: 'https://a.example.com/api.php/provide/vod' },
    { name: 'b.example.com', url: 'https://b.example.com/api.php/provide/vod/' },
  ],
  liveSources: [
    { name: '央视', url: 'https://live.example.com/cctv.m3u8', epg: 'https://live.example.com/epg.xml' },
    { name: '无效', url: 'ftp://live.example.com/no.m3u8' },
  ],
};

describe('buildTvboxConfig', () => {
  it('把点播源映射为 CMS JSON 站点，直播源映射为播放列表', () => {
    const config = buildTvboxConfig(payload);

    expect(config.spider).toBe('');
    expect(config.parses).toEqual([]);
    expect(config.rules).toEqual([]);
    expect(config.ads).toEqual([]);
    expect(config.sites).toHaveLength(2);
    expect(config.sites[0]).toMatchObject({
      name: '影视源 A',
      type: 1,
      api: 'https://a.example.com/api.php/provide/vod',
      searchable: 1,
      quickSearch: 1,
      filterable: 1,
      ext: '',
    });
    expect(config.sites[1].api).toBe('https://b.example.com/api.php/provide/vod');
    expect(config.lives).toEqual([
      {
        name: '央视',
        type: 0,
        url: 'https://live.example.com/cctv.m3u8',
        epg: 'https://live.example.com/epg.xml',
      },
    ]);
  });

  it('清洗 site key 中的点号与非法字符，并保证唯一', () => {
    const config = buildTvboxConfig({
      sources: [
        { name: 'a.b.example.com', url: 'https://a.example.com/api.php/provide/vod' },
        { name: 'a b/example.com', url: 'https://b.example.com/api.php/provide/vod' },
        { name: '影视源', url: 'https://c.example.com/api.php/provide/vod' },
        { name: '影视源', url: 'https://d.example.com/api.php/provide/vod' },
      ],
      liveSources: [],
    });

    expect(config.sites.map((s) => s.key)).toEqual(['a_b_example_com', 'a_b_example_com_2', 'site_3', 'site_4']);
    for (const site of config.sites) expect(site.key).toMatch(/^[A-Za-z0-9_-]+$/);
  });

  it('导出的配置可被本站 TVBox 解析器重新导入', () => {
    const config = buildTvboxConfig(payload);
    const parsed = parseTvboxPayload(config);

    expect(parsed.stats?.format).toBe('tvbox');
    expect(parsed.sources.map((s) => s.url)).toEqual(payload.sources.map((s) => s.url.replace(/\/+$/, '')));
    expect(parsed.liveSources).toEqual(payload.liveSources.slice(0, 1));
  });

  it('遵守订阅条数上限', () => {
    const sources = Array.from({ length: MAX_VOD_SOURCES + 3 }, (_, i) => ({
      name: `源${i}`,
      url: `https://s${i}.example.com/api.php/provide/vod`,
    }));
    const liveSources = Array.from({ length: MAX_LIVE_SOURCES + 3 }, (_, i) => ({
      name: `直播${i}`,
      url: `https://l${i}.example.com/ch${i}.m3u8`,
    }));

    const config = buildTvboxConfig({ sources, liveSources });
    expect(config.sites).toHaveLength(MAX_VOD_SOURCES);
    expect(config.lives).toHaveLength(MAX_LIVE_SOURCES);
  });
});
