import { describe, expect, it } from 'vitest';
import {
  applySearchFilters,
  buildFilterOptions,
  DEFAULT_SEARCH_FILTERS,
  episodeCountOfRemarks,
  hasActiveSearchFilters,
  statusOfRemarks,
  type FilterableGroup,
} from './search-filters';

const groups: FilterableGroup[] = [
  {
    key: 'A',
    name: '综艺A',
    year: '2026',
    typeName: '综艺',
    remarks: '更新至12集',
    items: [
      { sourceKey: 's1', sourceName: '源1', year: '2026', typeName: '综艺', remarks: '更新至12集' },
      { sourceKey: 's2', sourceName: '源2', year: '2026', typeName: '综艺', remarks: '更新至12集' },
    ],
  },
  {
    key: 'B',
    name: '电影B',
    year: '2024',
    typeName: '电影',
    remarks: '全34集',
    items: [{ sourceKey: 's1', sourceName: '源1', year: '2024', typeName: '电影', remarks: '已完结' }],
  },
  {
    key: 'C',
    name: '剧集C',
    year: '2025',
    typeName: '电视剧',
    remarks: '全12集',
    items: [{ sourceKey: 's3', sourceName: '源3', year: '2025', typeName: '电视剧', remarks: '更新至12集' }],
  },
];

describe('remarks 状态与集数', () => {
  it('识别已完结与连载中', () => {
    expect(statusOfRemarks('全34集')).toBe('completed');
    expect(statusOfRemarks('第34集已完结')).toBe('completed');
    expect(statusOfRemarks('已完结')).toBe('completed');
    expect(statusOfRemarks('更新至12集')).toBe('ongoing');
    expect(statusOfRemarks('HD国语')).toBeUndefined();
  });

  it('提取集数', () => {
    expect(episodeCountOfRemarks('全34集')).toBe(34);
    expect(episodeCountOfRemarks('更新至12集')).toBe(12);
    expect(episodeCountOfRemarks('正片')).toBe(0);
  });
});

describe('buildFilterOptions', () => {
  it('按分组去重计数并生成来源/年份/类型选项', () => {
    const opts = buildFilterOptions(groups, [
      { key: 's1', name: '源1' },
      { key: 's2', name: '源2' },
      { key: 's3', name: '源3' },
    ]);
    expect(opts.sources.map((o) => [o.value, o.label, o.count])).toEqual([
      ['s1', '源1', 2],
      ['s2', '源2', 1],
      ['s3', '源3', 1],
    ]);
    expect(opts.years.map((o) => o.value)).toEqual(['2026', '2025', '2024']);
    expect(opts.types.map((o) => o.value)).toContain('综艺');
  });
});

describe('applySearchFilters', () => {
  it('无筛选时保持原顺序', () => {
    expect(applySearchFilters(groups, DEFAULT_SEARCH_FILTERS).map((g) => g.key)).toEqual(['A', 'B', 'C']);
  });

  it('按来源筛选时收窄 items，避免卡片点开错源', () => {
    const result = applySearchFilters(groups, { ...DEFAULT_SEARCH_FILTERS, source: 's2' });
    expect(result.map((g) => g.key)).toEqual(['A']);
    expect(result[0].items.map((i) => i.sourceKey)).toEqual(['s2']);
  });

  it('按年份与类型筛选', () => {
    expect(applySearchFilters(groups, { ...DEFAULT_SEARCH_FILTERS, year: '2025' }).map((g) => g.key)).toEqual(['C']);
    expect(applySearchFilters(groups, { ...DEFAULT_SEARCH_FILTERS, typeName: '电影' }).map((g) => g.key)).toEqual(['B']);
  });

  it('按完结/连载状态筛选', () => {
    expect(applySearchFilters(groups, { ...DEFAULT_SEARCH_FILTERS, status: 'completed' }).map((g) => g.key)).toEqual(['B', 'C']);
    expect(applySearchFilters(groups, { ...DEFAULT_SEARCH_FILTERS, status: 'ongoing' }).map((g) => g.key)).toEqual(['A']);
  });

  it('按年份降序、集数降序排序，无信息排最后且稳定', () => {
    expect(applySearchFilters(groups, { ...DEFAULT_SEARCH_FILTERS, sort: 'year' }).map((g) => g.key)).toEqual(['A', 'C', 'B']);
    expect(applySearchFilters(groups, { ...DEFAULT_SEARCH_FILTERS, sort: 'episodes' }).map((g) => g.key)).toEqual(['B', 'A', 'C']);
  });

  it('组合筛选生效', () => {
    const result = applySearchFilters(groups, {
      ...DEFAULT_SEARCH_FILTERS,
      source: 's1',
      status: 'completed',
      sort: 'episodes',
    });
    expect(result.map((g) => g.key)).toEqual(['B']);
  });
});

describe('hasActiveSearchFilters', () => {
  it('默认返回 false，任一维度变化返回 true', () => {
    expect(hasActiveSearchFilters(DEFAULT_SEARCH_FILTERS)).toBe(false);
    expect(hasActiveSearchFilters({ ...DEFAULT_SEARCH_FILTERS, sort: 'year' })).toBe(true);
    expect(hasActiveSearchFilters({ ...DEFAULT_SEARCH_FILTERS, status: 'ongoing' })).toBe(true);
  });
});
