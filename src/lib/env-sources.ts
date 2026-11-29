import { readFileSync } from 'node:fs';
import type { SourceConfig } from './types';

/**
 * 加载部署者预置的点播源。
 * 优先使用 DEFAULT_SOURCES 环境变量；未配置时读取 DEFAULT_SOURCES_FILE，
 * 支持 LibreTV-SourceList JSON 对象的 sources 数组或旧式裸数组。
 */
export function getEnvSources(): SourceConfig[] {
  const envRaw = process.env.DEFAULT_SOURCES;
  let raw = envRaw?.trim() || '';

  if (!raw) {
    const filePath = process.env.DEFAULT_SOURCES_FILE || './LibreTV-SourceList.json';
    try {
      raw = readFileSync(filePath, 'utf8');
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
        console.warn('[LibreTV] 点播源文件读取失败：', err instanceof Error ? err.message : err);
      }
      return [];
    }
    if (!raw.trim()) return [];
  }

  try {
    const parsed: unknown = JSON.parse(raw);
    const items = Array.isArray(parsed)
      ? parsed
      : parsed && typeof parsed === 'object' && Array.isArray((parsed as Record<string, unknown>).sources)
        ? (parsed as { sources: unknown[] }).sources
        : (() => { throw new Error('必须是 JSON 数组或包含 sources 数组的对象'); })();

    return items.map((item, i) => {
      if (typeof item !== 'object' || item === null || Array.isArray(item)) {
        throw new Error(`第 ${i + 1} 项不是对象`);
      }
      const { name, url, detail, isAdult } = item as Record<string, unknown>;
      if (typeof name !== 'string' || !name.trim()) {
        throw new Error(`第 ${i + 1} 项缺少 name`);
      }
      if (typeof url !== 'string' || !/^https?:\/\//i.test(url.trim())) {
        throw new Error(`第 ${i + 1} 项的 url 必须以 http:// 或 https:// 开头`);
      }
      return {
        key: `env_${i}`,
        name: name.trim(),
        url: url.trim().replace(/\/+$/, ''),
        detail: typeof detail === 'string' && detail.trim() ? detail.trim() : undefined,
        isAdult: isAdult === true,
      };
    });
  } catch (err) {
    console.warn('[LibreTV] 点播源配置解析失败，已忽略：', err instanceof Error ? err.message : err);
    return [];
  }
}
