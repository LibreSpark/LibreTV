'use client';

import { Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { useQuery } from '@tanstack/react-query';
import { Header } from '@/components/header';
import { RecommendSection } from '@/components/douban-section';
import { DetailModal } from '@/components/detail-modal';
import { AggregatedCard, aggregateResults } from '@/components/video-card';
import { useAppStore, resolveSource, isInDisabledSubscription, isSourceDisabled } from '@/lib/store';
import { api } from '@/lib/client-api';
import type { SearchResultItem, SourceSearchOutcome } from '@/lib/types';
import { SearchHistoryDropdown, useSearchHistory } from '@/components/search-history';
import { cn, formatDisableTtl, validateSourceUrl } from '@/lib/utils';
import { useToast } from '@/components/toast';
import { EmptyState } from '@/components/states';
import { Icon } from '@/components/icon';
import { Dropdown } from '@/components/dropdown';
import { SiteFooter } from '@/components/site-footer';
import {
  applySearchFilters,
  buildFilterOptions,
  DEFAULT_SEARCH_FILTERS,
  hasActiveSearchFilters,
  type SearchFilterState,
} from '@/lib/search-filters';

/**
 * 首页：搜索（URL ?s= 驱动，可后退/分享）+ 豆瓣推荐。
 * 搜索状态由 React Query 管理，失败源在结果区顶部以非阻塞方式展示。
 */
/** 搜索结果分批渲染的批大小：一次挂载上千张卡片会明显掉帧 */
const RESULT_PAGE_SIZE = 60;

export default function HomePage() {
  return (
    <Suspense>
      <HomeContent />
    </Suspense>
  );
}

function HomeContent() {
  const searchParams = useSearchParams();
  const router = useRouter();
  const { toast } = useToast();
  const urlQuery = searchParams.get('s') || '';
  // 精确订阅所需字段（对齐 live 页的做法）：搜索流式期间逐源写健康度、
  // 打开设置抽屉/历史面板等无关 store 变化，都不应触发首页整树重渲染
  const customAPIs = useAppStore((s) => s.customAPIs);
  const envSources = useAppStore((s) => s.envSources);
  const selectedKeys = useAppStore((s) => s.selectedKeys);
  const yellowFilter = useAppStore((s) => s.yellowFilter);
  const sourceHealth = useAppStore((s) => s.sourceHealth);
  const subscriptions = useAppStore((s) => s.subscriptions);
  const [input, setInput] = useState(urlQuery);
  const [detailItem, setDetailItem] = useState<SearchResultItem | null>(null);
  /** 流式搜索中已结算的源（data 就绪前用于增量渲染） */
  const [streamedOutcomes, setStreamedOutcomes] = useState<SourceSearchOutcome[]>([]);
  const inputRef = useRef<HTMLInputElement>(null);

  // URL 驱动搜索：?s= 变化时回填输入框
  useEffect(() => {
    if (urlQuery) setInput(urlQuery);
  }, [urlQuery]);

  // 源名回显：失败/停用提示里显示友好名称而非裸 key
  const sourceName = (key: string) =>
    customAPIs.find((a) => a.key === key)?.name ??
    envSources.find((a) => a.key === key)?.name ??
    key;

  /**
   * 本次搜索「配置层面」实际参与的源：去重复、校验 URL、排除停用订阅。
   * 刻意不按 sourceHealth 过滤——健康度会在流式搜索中被 onSource 实时改写，
   * 若把它放进 queryKey / 分母，会出现 5/4 的进度、结果区被 NoSourceGuide 顶掉，
   * 甚至触发 React Query 在搜索中途 refetch。健康度只在 queryFn 发起时取一次快照。
   */
  const querySources = useMemo(() => {
    const seen = new Set<string>();
    return selectedKeys
      .map((key) => resolveSource({ customAPIs, envSources }, key))
      .filter((s): s is NonNullable<typeof s> => {
        if (!s || !validateSourceUrl(s.url) || seen.has(s.key)) return false;
        seen.add(s.key);
        return true;
      })
      // 所属订阅被整体停用的源同样跳过（无损：各源勾选状态保留，重新启用即恢复）
      .filter((s) => !isInDisabledSubscription({ subscriptions }, s.key));
  }, [customAPIs, envSources, selectedKeys, subscriptions]);
  // 源地址 / 订阅启停 / 勾选集合变化时缓存必须失效；健康度变化不进 key。
  const querySourceSignature = useMemo(
    () => querySources.map((s) => `${s.key}:${s.url}`).join('|'),
    [querySources]
  );
  const disabledSources = useMemo(
    () => selectedKeys.filter((key) => isSourceDisabled({ sourceHealth }, key)),
    [selectedKeys, sourceHealth]
  );
  // 来自已关闭订阅的源：勾选状态还在，但本次搜索用不到，必须明确告知
  const offSubscriptionSources = useMemo(
    () =>
      selectedKeys.filter(
        (key) => !isSourceDisabled({ sourceHealth }, key) && isInDisabledSubscription({ subscriptions }, key)
      ),
    [selectedKeys, sourceHealth, subscriptions]
  );

  const searchQuery = useQuery({
    queryKey: ['search', urlQuery, querySourceSignature, yellowFilter],
    // 与 runSearch 的截断规则保持一致：顶栏搜索 / 手动构造长链接不会绕过上限
    queryFn: ({ signal }) => {
      setStreamedOutcomes([]);
      // 健康度取「请求发起时」的快照：后续 onSource 改写不会改 queryKey，
      // 也不会让分母/空状态在搜索半途缩水。
      const sources = querySources.filter(
        (s) => !isSourceDisabled({ sourceHealth: useAppStore.getState().sourceHealth }, s.key)
      );
      if (sources.length === 0) return { list: [], failures: [] };
      return api.search(urlQuery.slice(0, 100), sources, yellowFilter, {
        signal,
        // 逐源结算即更新：结果边搜边渲染，同时滚动健康度
        onSource: (outcome) => {
          setStreamedOutcomes((prev) => [...prev, outcome]);
          for (const ev of useAppStore.getState().recordSourceHealth([outcome])) {
            toast(
              ev.permanent
                ? `「${sourceName(ev.key)}」多次失败，已停止参与搜索，可在设置中恢复`
                : `「${sourceName(ev.key)}」连续超时/失败，已停用 ${formatDisableTtl(ev.ttlMs ?? 0)}`,
              'warning'
            );
          }
        },
      });
    },
    enabled: Boolean(urlQuery) && querySources.length > 0,
    // 5 分钟内从播放页返回时直接使用缓存，不重新搜索（服务端另有 60s 结果缓存兜底）
    staleTime: 300_000,
  });

  // 最近搜索改为搜索框下拉（聚焦展开、按输入过滤），不再常驻首屏
  const searchHistory = useSearchHistory(input);

  const runSearch = (q: string) => {
    const query = q.trim().slice(0, 100);
    if (!query) {
      toast('请输入搜索内容', 'info');
      inputRef.current?.focus();
      return;
    }
    if (querySources.length === 0) {
      toast('请先在设置中添加并勾选点播源', 'warning');
      return;
    }
    router.push(`/?s=${encodeURIComponent(query)}`, { scroll: false });
    searchHistory.record(query);
  };

  const pickHistory = (text: string) => {
    setInput(text);
    searchHistory.close();
    runSearch(text);
  };

  const isSearching = Boolean(urlQuery) && searchQuery.isFetching && !searchQuery.data;
  // 聚合数据未就绪时，用已结算源的结果增量渲染（健康源不再等坏源超时）
  const streamedList = useMemo(
    () => streamedOutcomes.flatMap((o) => o.list),
    [streamedOutcomes]
  );
  const list = useMemo(
    () => searchQuery.data?.list ?? (isSearching ? streamedList : []),
    [searchQuery.data, isSearching, streamedList]
  );
  const failures =
    searchQuery.data?.failures ??
    streamedOutcomes
      .filter((o) => !o.ok)
      .map((o) => ({ sourceKey: o.sourceKey, error: o.error || '请求失败', timedOut: o.timedOut }));
  // 跨源同名聚合：同名影片合并为一张卡片，展开后可选择具体来源
  const groups = useMemo(() => aggregateResults(list), [list]);

  // 结果级筛选：纯客户端过滤聚合分组，流式结果与缓存均不受影响
  const [filters, setFilters] = useState<SearchFilterState>(DEFAULT_SEARCH_FILTERS);
  useEffect(() => setFilters(DEFAULT_SEARCH_FILTERS), [urlQuery]);
  const filterOptions = useMemo(() => buildFilterOptions(groups, querySources), [groups, querySources]);
  const filteredGroups = useMemo(() => applySearchFilters(groups, filters), [groups, filters]);
  const filtersActive = hasActiveSearchFilters(filters);
  const updateFilter = <K extends keyof SearchFilterState>(key: K, value: SearchFilterState[K]) =>
    setFilters((prev) => ({ ...prev, [key]: value }));

  // 分批渲染：新一次搜索或筛选条件变化（结果集变化）时重置回首批
  const [visibleCount, setVisibleCount] = useState(RESULT_PAGE_SIZE);
  const visibleGroups = useMemo(() => filteredGroups.slice(0, visibleCount), [filteredGroups, visibleCount]);
  useEffect(() => setVisibleCount(RESULT_PAGE_SIZE), [filteredGroups]);

  return (
    <div className="min-h-screen flex flex-col">
      <Header />

      <main className="relative flex-1 max-w-6xl w-full mx-auto px-4 py-6">
        {/* 首屏氛围渐变 */}
        {!urlQuery && (
          <div
            aria-hidden
            className="pointer-events-none absolute inset-x-0 top-0 h-[420px] -z-10"
            style={{
              background:
                'radial-gradient(60% 60% at 50% 0%, rgba(35,173,229,0.10) 0%, rgba(35,173,229,0.03) 45%, transparent 75%)',
            }}
          />
        )}

        {/* 搜索区 */}
        <section className={cn('flex flex-col items-center', urlQuery ? 'mb-6' : 'mt-8 mb-8')}>
          {!urlQuery && (
            <header className="text-center mb-6">
              <h1 className="text-4xl sm:text-5xl font-bold brand-gradient">LibreTV</h1>
            </header>
          )}
          {urlQuery && <h1 className="sr-only">LibreTV 视频搜索</h1>}
          {/* 定位容器比胶囊宽一圈：浮层按它的宽度对齐，接缝处不会与胶囊边框错位 1px */}
          <div ref={searchHistory.containerRef} className="relative w-full max-w-2xl">
            <form
              className="w-full"
              onSubmit={(e) => {
                e.preventDefault();
                runSearch(input);
              }}
            >
              {/* 输入框与搜索按钮合并为一个胶囊：内部无边框，焦点态由容器统一表达；
                  下拉展开时改为「上圆下直」并隐去底边，与下方浮层拼成同一个面板 */}
              <div
                className={cn(
                  // 12px 圆角矩形（非胶囊）：收起态与展开态共用同一组上圆角，
                  // 展开时输入框这部分形状完全不发生变化，上下圆角也与下拉保持一致；
                  // 右侧与上下不留内边距，由搜索按钮拉伸填满、与搜索框边缘贴合
                  'flex items-stretch min-h-12 pl-4 border',
                  'transition-[background-color,border-color,border-radius] duration-200',
                  searchHistory.visible
                    ? // 展开时：外框（含上圆角）沿用输入框的聚焦样式不变，只把底边改为内部分隔线，
                      // 使输入区在展开状态下仍是边界清晰的独立输入框，而非与列表糊成一片
                      'rounded-t-xl rounded-b-none border-accent border-b-line bg-surface-raised'
                    : 'rounded-xl border-line bg-chip focus-within:border-accent focus-within:ring-1 focus-within:ring-accent/40'
                )}
              >
                <input
                  ref={inputRef}
                  className="flex-1 min-w-0 pr-2 bg-transparent text-sm text-content placeholder:text-faint focus:outline-none"
                  placeholder="输入影片名称..."
                  value={input}
                  maxLength={100}
                  onChange={(e) => {
                    setInput(e.target.value);
                    searchHistory.resetActive();
                  }}
                  onFocus={searchHistory.onFocus}
                  onKeyDown={(e) => searchHistory.onKeyDown(e, pickHistory)}
                  role="combobox"
                  aria-label="搜索影片"
                  aria-expanded={searchHistory.visible}
                  aria-controls="home-search-history"
                  aria-autocomplete="list"
                  aria-activedescendant={
                    searchHistory.visible && searchHistory.activeIndex >= 0
                      ? `home-search-history-${searchHistory.activeIndex}`
                      : undefined
                  }
                />
                {input && (
                  <button
                    type="button"
                    className="shrink-0 self-center mr-1 p-1.5 rounded-full text-faint hover:text-content hover:bg-hover transition-colors"
                    onClick={() => {
                      setInput('');
                      searchHistory.resetActive();
                      inputRef.current?.focus();
                    }}
                    aria-label="清空"
                  >
                    <Icon name="close" className="w-4 h-4" />
                  </button>
                )}
                {/* 主操作按钮：贴合搜索框右端——右侧圆角跟随容器、左侧直角，展开时右下角
                    跟着容器一起改直角；按压改用亮度反馈（缩放会让贴合边缘露出缝隙） */}
                <button
                  type="submit"
                  className={cn(
                    'btn-primary shrink-0 px-4 font-medium transition-[background-color,filter] active:brightness-90',
                    '!rounded-l-none',
                    searchHistory.visible ? '!rounded-tr-xl !rounded-br-none' : '!rounded-r-xl'
                  )}
                >
                  <Icon name="search" className="w-4 h-4" />
                  搜索
                </button>
              </div>
            </form>

            {/* 最近搜索：与输入框无缝拼接；浮层不占文档流，出现/消失不会顶动下方内容 */}
            {searchHistory.visible && (
              <SearchHistoryDropdown
                id="home-search-history"
                matches={searchHistory.matches}
                activeIndex={searchHistory.activeIndex}
                onPick={pickHistory}
                onRemove={searchHistory.remove}
                onClearAll={searchHistory.clearAll}
              />
            )}
          </div>
        </section>

        {/* 搜索结果 */}
        {urlQuery && (
          <section aria-label="搜索结果" className="mb-10">
            <div className="flex items-center justify-between mb-3">
              <h2 className="text-sm text-muted">
                “<span className="text-content">{urlQuery}</span>” 的搜索结果
                {isSearching ? (
                  <span className="text-faint">
                    （已就绪 {streamedOutcomes.length}/{querySources.length} 个源…）
                  </span>
                ) : (
                  searchQuery.data && (
                    <span className="text-faint">
                      （
                      {filtersActive ? `显示 ${filteredGroups.length} / ${groups.length} 部影片` : `${groups.length} 部影片`}
                      {' · '}
                      {list.length} 条结果{failures.length > 0 && `，${failures.length} 个源失败`}）
                    </span>
                  )
                )}
              </h2>
            </div>

            {failures.length > 0 && (
              <div className="mb-3 text-xs bg-chip rounded-lg px-3 py-2 flex flex-wrap gap-x-3 gap-y-1">
                <span className="text-faint">{isSearching ? '以下源暂时无响应：' : '部分点播源请求失败：'}</span>
                {failures.map((f) => (
                  <span key={f.sourceKey} className={f.timedOut ? 'text-warning' : 'text-faint'}>
                    {f.timedOut ? '⏱' : '✗'} {sourceName(f.sourceKey)}
                    {f.timedOut ? ' 超时' : ''}
                  </span>
                ))}
              </div>
            )}

            {disabledSources.length > 0 && (
              <div className="mb-3 text-xs text-faint bg-chip rounded-lg px-3 py-2">
                {disabledSources.length} 个源因连续超时/失败已暂停参与搜索（临时停用的到期自动恢复，
                长期停用的需在设置中手动恢复）：{disabledSources.map((key) => sourceName(key)).join('、')}
              </div>
            )}

            {offSubscriptionSources.length > 0 && (
              <div className="mb-3 text-xs text-faint bg-chip rounded-lg px-3 py-2">
                {offSubscriptionSources.length} 个源所属的订阅已停用，未参与本次搜索（在设置 → 数据源订阅中可重新启用）：
                {offSubscriptionSources.map((key) => sourceName(key)).join('、')}
              </div>
            )}

            {querySources.length === 0 ? (
              <NoSourceGuide hasSources={customAPIs.length > 0 || envSources.length > 0} />
            ) : groups.length > 0 ? (
              <>
                {/* 结果级筛选条：胶囊标签 + 短文案，生效维度高亮显示实际值，排序独立靠右 */}
                <div className="flex flex-wrap items-center gap-1.5 sm:gap-2 pb-3 mb-4 border-b border-line/60">
                  <span
                    className={cn(
                      'inline-flex items-center gap-1 text-xs shrink-0 mr-0.5',
                      filtersActive ? 'text-accent' : 'text-faint'
                    )}
                    title="筛选"
                  >
                    <Icon name="filter" className="w-3.5 h-3.5" />
                    <span className="sr-only sm:not-sr-only">筛选</span>
                  </span>
                  {filterOptions.sources.length > 1 && (
                    <Dropdown
                      ariaLabel="按点播源筛选"
                      align="auto"
                      variant="pill"
                      placeholder="来源"
                      highlight={filters.source !== 'all'}
                      className="min-w-[3rem] sm:min-w-[4.25rem] max-w-[9rem]"
                      value={filters.source}
                      onChange={(v) => updateFilter('source', v)}
                      options={[
                        { value: 'all', label: '全部来源' },
                        ...filterOptions.sources.map((o) => ({
                          value: o.value,
                          label: o.label,
                          hint: `${o.count} 部`,
                          hintInline: true,
                        })),
                      ]}
                    />
                  )}
                  {filterOptions.years.length > 0 && (
                    <Dropdown
                      ariaLabel="按年份筛选"
                      align="auto"
                      variant="pill"
                      placeholder="年份"
                      highlight={filters.year !== 'all'}
                      className="min-w-[3rem] sm:min-w-[4.25rem] max-w-[7rem]"
                      value={filters.year}
                      onChange={(v) => updateFilter('year', v)}
                      options={[
                        { value: 'all', label: '全部年份' },
                        ...filterOptions.years.map((o) => ({
                          value: o.value,
                          label: o.label,
                          hint: `${o.count} 部`,
                          hintInline: true,
                        })),
                      ]}
                    />
                  )}
                  {filterOptions.types.length > 0 && (
                    <Dropdown
                      ariaLabel="按类型筛选"
                      align="auto"
                      variant="pill"
                      placeholder="类型"
                      highlight={filters.typeName !== 'all'}
                      className="min-w-[3rem] sm:min-w-[4.25rem] max-w-[8rem]"
                      value={filters.typeName}
                      onChange={(v) => updateFilter('typeName', v)}
                      options={[
                        { value: 'all', label: '全部类型' },
                        ...filterOptions.types.map((o) => ({
                          value: o.value,
                          label: o.label,
                          hint: `${o.count} 部`,
                          hintInline: true,
                        })),
                      ]}
                    />
                  )}
                  <Dropdown
                    ariaLabel="按完结状态筛选"
                    align="auto"
                    variant="pill"
                    placeholder="状态"
                    highlight={filters.status !== 'all'}
                    className="min-w-[3rem] sm:min-w-[4.25rem] max-w-[7rem]"
                    value={filters.status}
                    onChange={(v) => updateFilter('status', v as SearchFilterState['status'])}
                    options={[
                      { value: 'all', label: '全部状态' },
                      { value: 'completed', label: '已完结' },
                      { value: 'ongoing', label: '连载中' },
                    ]}
                  />
                  <div className="flex items-center gap-1.5 sm:ml-auto">
                    <span className="hidden sm:block w-px h-4 bg-line mr-1" aria-hidden />
                    <Dropdown
                      ariaLabel="结果排序"
                      align="auto"
                      variant="pill"
                      placeholder="排序"
                      highlight={filters.sort !== 'default'}
                      className="min-w-[3rem] sm:min-w-[4.25rem] max-w-[7rem]"
                      value={filters.sort}
                      onChange={(v) => updateFilter('sort', v as SearchFilterState['sort'])}
                      options={[
                        { value: 'default', label: '默认排序' },
                        { value: 'year', label: '年份最新' },
                        { value: 'episodes', label: '集数最多' },
                      ]}
                    />
                    {filtersActive && (
                      <button
                        type="button"
                        className="inline-flex items-center gap-1 rounded-full border border-line bg-chip/70 px-2.5 py-1 text-xs text-faint hover:bg-hover hover:text-content transition-colors"
                        onClick={() => setFilters(DEFAULT_SEARCH_FILTERS)}
                        title="清除所有筛选条件"
                      >
                        <Icon name="close" className="w-3 h-3" />
                        清除
                      </button>
                    )}
                  </div>
                </div>

                {filteredGroups.length > 0 ? (
                  <>
                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 items-start">
                      {visibleGroups.map((group) => (
                        <AggregatedCard
                          key={group.key}
                          group={group}
                          sources={querySources}
                          onOpen={(item) => setDetailItem(item)}
                        />
                      ))}
                    </div>
                    {filteredGroups.length > visibleCount && (
                      <div className="flex justify-center mt-4">
                        <button
                          className="btn-ghost btn-sm"
                          onClick={() => setVisibleCount((v) => v + RESULT_PAGE_SIZE)}
                        >
                          加载更多（还有 {filteredGroups.length - visibleCount} 部）
                        </button>
                      </div>
                    )}
                  </>
                ) : (
                  <EmptyState
                    icon="search"
                    title="没有符合筛选条件的结果"
                    description="试试放宽筛选条件或重置筛选"
                    action={
                      <button className="btn-primary btn-sm" onClick={() => setFilters(DEFAULT_SEARCH_FILTERS)}>
                        重置筛选
                      </button>
                    }
                    className="!py-16"
                  />
                )}
              </>
            ) : isSearching ? (
              <ResultsSkeleton />
            ) : (
              <EmptyState
                icon="search"
                title="没有找到匹配的结果"
                description="请尝试其他关键词或更换点播源"
                className="!py-16"
              />
            )}
          </section>
        )}

        {/* 首页推荐（有搜索时隐藏） */}
        {!urlQuery && (
          <RecommendSection
            onPick={(title) => {
              setInput(title);
              runSearch(title);
            }}
          />
        )}
      </main>

      <SiteFooter />

      <DetailModal item={detailItem} onClose={() => setDetailItem(null)} />
    </div>
  );
}

function ResultsSkeleton() {
  return (
    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
      {Array.from({ length: 6 }).map((_, i) => (
        // 结构对齐真实结果卡（左侧缩略图 + 右侧文字块），避免占位与真实卡片形状不符
        <div key={i} className="card flex h-28 overflow-hidden">
          <div className="w-[105px] sm:w-[120px] shrink-0 bg-chip animate-pulse" />
          <div className="flex-1 p-2.5 space-y-2">
            <div className="h-4 w-3/4 rounded bg-chip animate-pulse" />
            <div className="h-3 w-1/2 rounded bg-chip animate-pulse" />
            <div className="h-3 w-full rounded bg-chip animate-pulse" />
          </div>
        </div>
      ))}
    </div>
  );
}

/** 无点播源 / 未勾选点播源时的引导（替代旧版首屏静默空白） */
function NoSourceGuide({ hasSources = false }: { hasSources?: boolean }) {
  return (
    <div className="border border-dashed border-line rounded-xl p-10 text-center max-w-lg mx-auto">
      <h3 className="text-content font-medium mb-2">{hasSources ? '尚未勾选点播源' : '先添加一个点播源'}</h3>
      <p className="text-sm text-muted leading-relaxed">
        {hasSources ? (
          <>点击右上角「设置」，勾选要参与搜索的点播源后重新搜索。</>
        ) : (
          <>
            LibreTV 不内置任何采集站。点击右上角「设置 → 添加 API」，填入一个
            Apple CMS 采集站地址（如 <code className="text-accent text-xs">https://example.com/api.php/provide/vod</code>），
            勾选后即可开始搜索。
          </>
        )}
      </p>
    </div>
  );
}
