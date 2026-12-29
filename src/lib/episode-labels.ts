import type { Episode } from './types';

/**
 * 计算剧集按钮的展示文案。
 * 优先使用源站集名（vod_play_url 中 `$` 前的部分），缺失时回退序号（从 1 开始）。
 * 若所有集名都非空但完全相同（例如清一色「HD中字」），名字没有区分度，整体回退序号。
 */
export function getEpisodeLabels(episodes: string[], episodeItems?: Episode[]): string[] {
  const names =
    episodeItems && episodeItems.length === episodes.length
      ? episodes.map((_, i) => episodeItems[i]?.name?.trim() || '')
      : episodes.map(() => '');

  const nonEmpty = names.filter(Boolean);
  const uniformNames =
    episodes.length > 1 &&
    nonEmpty.length === episodes.length &&
    nonEmpty.every((name) => name === nonEmpty[0]);

  if (uniformNames) return episodes.map((_, i) => String(i + 1));
  return names.map((name, i) => name || String(i + 1));
}

/** 集名偏长（如约 7 字以上的综艺期数标题）时改用更宽的网格列，减少截断 */
export function hasLongEpisodeLabels(labels: string[]): boolean {
  return labels.some((label) => label.length > 6);
}

/** 悬停提示：带集号方便对应顺序，也完整展示被截断的集名 */
export function episodeTooltip(label: string, index: number): string {
  return label === String(index + 1)
    ? `第 ${index + 1} 集`
    : `第 ${index + 1} 集 · ${label}`;
}
