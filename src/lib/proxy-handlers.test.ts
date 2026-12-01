import { describe, expect, it } from 'vitest';
import { isM3u8TargetUrl, parseProxyEnvInt } from './proxy-handlers';

describe('parseProxyEnvInt', () => {
  it('accepts valid integer env values', () => {
    expect(parseProxyEnvInt('8000', 1234, 1, 120_000)).toBe(8000);
    expect(parseProxyEnvInt('0', 1, 0, 10)).toBe(0);
  });

  it('falls back for empty, malformed and out-of-range values', () => {
    expect(parseProxyEnvInt(undefined, 8000, 1, 120_000)).toBe(8000);
    expect(parseProxyEnvInt('', 8000, 1, 120_000)).toBe(8000);
    expect(parseProxyEnvInt('abc', 8000, 1, 120_000)).toBe(8000);
    expect(parseProxyEnvInt('8abc', 8000, 1, 120_000)).toBe(8000);
    expect(parseProxyEnvInt('-1', 8000, 1, 120_000)).toBe(8000);
    expect(parseProxyEnvInt('999999', 8000, 1, 120_000)).toBe(8000);
  });
});

describe('isM3u8TargetUrl', () => {
  it('ignores query string and fragment when detecting m3u8', () => {
    expect(isM3u8TargetUrl('https://cdn.example.com/index.m3u8?token=abc')).toBe(true);
    expect(isM3u8TargetUrl('https://cdn.example.com/index.m3u8#frag')).toBe(true);
    expect(isM3u8TargetUrl('https://cdn.example.com/INDEX.M3U8?x=1')).toBe(true);
    expect(isM3u8TargetUrl('https://cdn.example.com/index.ts?token=abc')).toBe(false);
  });
});
