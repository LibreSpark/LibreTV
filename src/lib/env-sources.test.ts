import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { getEnvSources } from './env-sources';

afterEach(() => {
  delete process.env.DEFAULT_SOURCES;
  delete process.env.DEFAULT_SOURCES_FILE;
  vi.restoreAllMocks();
});

describe('getEnvSources', () => {
  it('loads VOD sources from a LibreTV SourceList JSON file', () => {
    const dir = mkdtempSync(join(tmpdir(), 'libretv-sources-'));
    const path = join(dir, 'sources.json');
    writeFileSync(path, JSON.stringify({
      name: 'Local sources',
      sources: [
        { name: 'Show A', url: 'https://a.example/api.php/provide/vod/', detail: 'https://a.example', isAdult: true },
        { name: 'Show B', url: 'https://b.example/api.php/provide/vod' },
      ],
      liveSources: [],
    }));
    process.env.DEFAULT_SOURCES_FILE = path;

    try {
      expect(getEnvSources()).toEqual([
        { key: 'env_0', name: 'Show A', url: 'https://a.example/api.php/provide/vod', detail: 'https://a.example', isAdult: true },
        { key: 'env_1', name: 'Show B', url: 'https://b.example/api.php/provide/vod', detail: undefined, isAdult: false },
      ]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('keeps DEFAULT_SOURCES environment variable precedence', () => {
    const dir = mkdtempSync(join(tmpdir(), 'libretv-sources-'));
    const path = join(dir, 'sources.json');
    writeFileSync(path, JSON.stringify({ sources: [{ name: 'File source', url: 'https://file.example/vod' }] }));
    process.env.DEFAULT_SOURCES_FILE = path;
    process.env.DEFAULT_SOURCES = JSON.stringify([{ name: 'Env source', url: 'https://env.example/vod' }]);

    try {
      expect(getEnvSources().map((source) => source.name)).toEqual(['Env source']);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('returns an empty list and warns when the configured file is missing', () => {
    process.env.DEFAULT_SOURCES_FILE = join(tmpdir(), 'missing-libretv-sources.json');
    expect(getEnvSources()).toEqual([]);
  });
});
