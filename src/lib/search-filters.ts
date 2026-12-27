import { formatRemarks } from './remarks';

/**
 * 搜索结果页的客户端筛选与排序（纯函数）。
 * 只操作聚合后的分组，不产生额外请求，因此流式搜索与 5 分钟缓存都不受影响。
 */

export interface FilterableItem {
  sourceKey: string;
  sourceName?: string;
  year?: string;
  typeName?: string;
  remarks?: string;
}

export interface FilterableGroup {
  key: string;
  name: string;
  year?: string;
  typeName?: string;
  remarks?: string;
  items: FilterableItem[];
}

export type StatusFilter = 'all' | 'completed' | 'ongoing';
export type SortOrder = 'default' | 'year' | 'episodes';

export interface SearchFilterState {
  source: string;
  year: string;
  typeName: string;
  status: StatusFilter;
  sort: SortOrder;
}

export const DEFAULT_SEARCH_FILTERS: SearchFilterState = {
  source: 'all',
  year: 'all',
  typeName: 'all',
  status: 'all',
  sort: 'default',
};

export interface FilterOption {
  value: string;
  label: string;
  /** 匹配的影片数（按分组去重统计） */
  count: number;
}

export interface FilterOptions {
  sources: FilterOption[];
  years: FilterOption[];
  types: FilterOption[];
}

const MAX_OPTIONS = 30;

/** 完结 / 连载状态：复用 remarks 的归一结果，避免和卡片文案口径不一致 */
export function statusOfRemarks(raw?: string): 'completed' | 'ongoing' | undefined {
  const text = formatRemarks(raw);
  if (!text) return undefined;
  if (/^全\d+集$/.test(text) || text === '已完结') return 'completed';
  if (/^更新至\d+集$/.test(text)) return 'ongoing';
  return undefined;
}

/** 集数（已完结取总集数，连载取当前集数）；无法识别时返回 0 */
export function episodeCountOfRemarks(raw?: string): number {
  const text = formatRemarks(raw);
  const m = /^(?:全|更新至)(\d+)集$/.exec(text || '');
  return m ? parseInt(m[1], 10) : 0;
}

function groupStatuses(group: FilterableGroup): Array<'completed' | 'ongoing'> {
  // 优先以卡片上实际显示的组备注为准（它是跨源推断后的统一结论），
  // 否则会出现一张标着「全12集」的卡片同时出现在「连载中」筛选里。
  const primary = statusOfRemarks(group.remarks);
  if (primary) return [primary];
  const out = new Set<'completed' | 'ongoing'>();
  for (const item of group.items) {
    const status = statusOfRemarks(item.remarks);
    if (status) out.add(status);
  }
  return [...out];
}

function groupEpisodeCount(group: FilterableGroup): number {
  return Math.max(
    0,
    episodeCountOfRemarks(group.remarks),
    ...group.items.map((i) => episodeCountOfRemarks(i.remarks))
  );
}

function groupYears(group: FilterableGroup): string[] {
  return [...new Set([group.year, ...group.items.map((i) => i.year)].filter((v): v is string => !!v))];
}

function groupTypes(group: FilterableGroup): string[] {
  return [...new Set([group.typeName, ...group.items.map((i) => i.typeName)].filter((v): v is string => !!v))];
}

/** 从本次结果动态生成各维度选项（按分组去重计数） */
export function buildFilterOptions(
  groups: FilterableGroup[],
  sources: Array<{ key: string; name: string }> = []
): FilterOptions {
  const sourceCounts = new Map<string, number>();
  const yearCounts = new Map<string, number>();
  const typeCounts = new Map<string, number>();

  for (const group of groups) {
    for (const key of new Set(group.items.map((i) => i.sourceKey))) {
      sourceCounts.set(key, (sourceCounts.get(key) ?? 0) + 1);
    }
    for (const year of groupYears(group)) {
      yearCounts.set(year, (yearCounts.get(year) ?? 0) + 1);
    }
    for (const type of groupTypes(group)) {
      typeCounts.set(type, (typeCounts.get(type) ?? 0) + 1);
    }
  }

  const nameOf = (key: string) => sources.find((s) => s.key === key)?.name || key;
  const toOptions = (counts: Map<string, number>, labelOf: (v: string) => string, max = MAX_OPTIONS) =>
    [...counts.entries()]
      .map(([value, count]) => ({ value, label: labelOf(value), count }))
      .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label, 'zh-CN'))
      .slice(0, max);

  return {
    sources: toOptions(sourceCounts, nameOf),
    years: [...yearCounts.entries()]
      .map(([value, count]) => ({ value, label: value, count }))
      .sort((a, b) => Number(b.value) - Number(a.value) || a.value.localeCompare(b.value))
      .slice(0, MAX_OPTIONS),
    types: toOptions(typeCounts, (v) => v),
  };
}

/** 是否有生效的筛选/排序 */
export function hasActiveSearchFilters(filters: SearchFilterState): boolean {
  return (
    filters.source !== 'all' ||
    filters.year !== 'all' ||
    filters.typeName !== 'all' ||
    filters.status !== 'all' ||
    filters.sort !== 'default'
  );
}

/**
 * 应用筛选与排序。
 * 选中具体来源时同时把分组的 items 收窄到该源，点开卡片就直接打开所选源，
 * 不会出现「按 A 源筛出来、点进去却是 B 源」的错位。
 */
export function applySearchFilters<T extends FilterableGroup>(
  groups: T[],
  filters: SearchFilterState
): T[] {
  const candidates: Array<{ group: T; index: number }> = [];

  for (let index = 0; index < groups.length; index++) {
    const group = groups[index];
    const items =
      filters.source === 'all'
        ? group.items
        : group.items.filter((i) => i.sourceKey === filters.source);
    if (items.length === 0) continue;
    const narrowed = { ...group, items };

    if (filters.year !== 'all' && !groupYears(narrowed).includes(filters.year)) continue;
    if (filters.typeName !== 'all' && !groupTypes(narrowed).includes(filters.typeName)) continue;
    if (filters.status !== 'all' && !groupStatuses(narrowed).includes(filters.status)) continue;

    candidates.push({ group: narrowed, index });
  }

  if (filters.sort === 'year') {
    candidates.sort((a, b) => {
      const ay = Number(groupYears(a.group)[0]) || 0;
      const by = Number(groupYears(b.group)[0]) || 0;
      return by - ay || a.index - b.index;
    });
  } else if (filters.sort === 'episodes') {
    candidates.sort((a, b) => groupEpisodeCount(b.group) - groupEpisodeCount(a.group) || a.index - b.index);
  }

  return candidates.map((c) => c.group);
}
