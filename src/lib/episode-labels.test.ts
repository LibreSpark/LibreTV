import { describe, expect, it } from 'vitest';
import { episodeTooltip, getEpisodeLabels, hasLongEpisodeLabels } from './episode-labels';

describe('getEpisodeLabels', () => {
  const urls = ['https://cdn/1.m3u8', 'https://cdn/2.m3u8', 'https://cdn/3.m3u8'];

  it('优先显示源站集名，缺失的集回退序号', () => {
    const labels = getEpisodeLabels(urls, [
      { name: '第20261217期上', url: urls[0] },
      { name: '第20261217期下', url: urls[1] },
      { url: urls[2] },
    ]);
    expect(labels).toEqual(['第20261217期上', '第20261217期下', '3']);
  });

  it('没有 episodeItems 或长度不一致时全部回退序号', () => {
    expect(getEpisodeLabels(urls)).toEqual(['1', '2', '3']);
    expect(getEpisodeLabels(urls, [{ name: '第1期', url: urls[0] }])).toEqual(['1', '2', '3']);
  });

  it('全部集名完全相同（如清一色 HD中字）时回退序号，避免一排重复标签', () => {
    const items = urls.map((url) => ({ name: 'HD中字', url }));
    expect(getEpisodeLabels(urls, items)).toEqual(['1', '2', '3']);
  });

  it('单集影片不触发同名回退', () => {
    expect(getEpisodeLabels(['https://cdn/1.m3u8'], [{ name: 'HD中字', url: 'https://cdn/1.m3u8' }])).toEqual(['HD中字']);
  });
});

describe('hasLongEpisodeLabels / episodeTooltip', () => {
  it('识别长集名', () => {
    expect(hasLongEpisodeLabels(['1', '2', '12'])).toBe(false);
    expect(hasLongEpisodeLabels(['1', '第20261217期上'])).toBe(true);
  });

  it('tooltip 同时给出集号与完整集名', () => {
    expect(episodeTooltip('2', 1)).toBe('第 2 集');
    expect(episodeTooltip('第20261217期上', 0)).toBe('第 1 集 · 第20261217期上');
  });
});
