/**
 * 把 LibreTV 源列表导出为 TVBox 订阅配置（JSON）。
 *
 * 只输出 TVBox 内置解析能直接使用的条目：点播为 Apple CMS JSON 接口（type=1），
 * 直播为 M3U 播放列表（type=0）。LibreTV 没有可托管的 Spider jar，
 * 因此 spider 留空——纯 JSON 站点用 TVBox 自己的解析器即可，不引用不存在的资源。
 *
 * site.key 限定为字母/数字/下划线/连字符：TVBox 对含点号的 key 兼容性差，
 * 而源名称（尤其是域名或订阅里的中文名）并不可控，所以统一清洗后再用。
 */

import { hostnameOf, MAX_LIVE_SOURCES, MAX_VOD_SOURCES, normalizeUrl } from './source-list';
import type { SourceListPayload } from './types';

export interface TvboxSite {
  key: string;
  name: string;
  type: 1;
  api: string;
  searchable: 1;
  quickSearch: 1;
  filterable: 1;
  ext: '';
}

export interface TvboxLive {
  name: string;
  type: 0;
  url: string;
  epg?: string;
}

export interface TvboxConfig {
  spider: '';
  sites: TvboxSite[];
  lives: TvboxLive[];
  parses: [];
  rules: [];
  ads: [];
}

function makeSiteKey(name: string, index: number, used: Set<string>): string {
  const cleaned = name
    .trim()
    .slice(0, 48)
    .replace(/[^A-Za-z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '');
  const base = cleaned || `site_${index + 1}`;
  let key = base;
  let suffix = 2;
  while (used.has(key.toLowerCase())) key = `${base}_${suffix++}`;
  used.add(key.toLowerCase());
  return key;
}

/** 生成本站也能重新导入的 TVBox 配置；无效地址与重复条目会被静默跳过。 */
export function buildTvboxConfig(payload: Pick<SourceListPayload, 'sources' | 'liveSources'>): TvboxConfig {
  const sites: TvboxSite[] = [];
  const usedKeys = new Set<string>();
  const seenApis = new Set<string>();

  for (const source of payload.sources.slice(0, MAX_VOD_SOURCES)) {
    const api = normalizeUrl(source.url, true);
    if (!api || seenApis.has(api)) continue;
    seenApis.add(api);
    const name = source.name?.trim() || hostnameOf(api);
    sites.push({
      key: makeSiteKey(name, sites.length, usedKeys),
      name,
      type: 1,
      api,
      searchable: 1,
      quickSearch: 1,
      filterable: 1,
      ext: '',
    });
  }

  const lives: TvboxLive[] = [];
  const seenLives = new Set<string>();
  for (const source of payload.liveSources.slice(0, MAX_LIVE_SOURCES)) {
    const url = normalizeUrl(source.url, false);
    if (!url || seenLives.has(url)) continue;
    seenLives.add(url);
    const epg = source.epg ? normalizeUrl(source.epg, false) : undefined;
    lives.push({
      name: source.name?.trim() || hostnameOf(url),
      type: 0,
      url,
      ...(epg ? { epg } : {}),
    });
  }

  return { spider: '', sites, lives, parses: [], rules: [], ads: [] };
}
