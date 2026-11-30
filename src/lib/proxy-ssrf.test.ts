import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { fetchUpstream } from './fetch-utils';

/**
 * #992 跟进：开启出网代理后 ProxyAgent 接管 TCP 连接与目标域名解析，连接层
 * SSRF / DNS Rebinding 校验不再生效。这里验证应用层防线仍然有效，并确认
 * 请求确实经过代理发出。
 */
const PROXY_ENV_KEYS = [
  'HTTPS_PROXY',
  'https_proxy',
  'HTTP_PROXY',
  'http_proxy',
  'NO_PROXY',
  'no_proxy',
] as const;

// 让预检的 DNS 查询稳定返回公网地址，测试不依赖外网 DNS
vi.mock('node:dns/promises', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const lookup = () => Promise.resolve([{ address: '93.184.216.34', family: 4 }]);
  return { ...actual, lookup, default: { ...(actual.default as object), lookup } };
});

let savedEnv: Record<string, string | undefined>;

beforeEach(() => {
  savedEnv = {};
  for (const key of PROXY_ENV_KEYS) {
    savedEnv[key] = process.env[key];
    delete process.env[key];
  }
});

afterEach(() => {
  for (const key of PROXY_ENV_KEYS) {
    const value = savedEnv[key];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

describe('出网代理开启时的 SSRF 防线（#992 跟进）', () => {
  it('代理已配置时，点播侧内网目标仍被应用层拦下', async () => {
    process.env.HTTPS_PROXY = 'http://127.0.0.1:7897';
    await expect(fetchUpstream('http://127.0.0.1:9/secret', { retries: 0 })).rejects.toThrow(
      /目标地址不在允许范围内/
    );
  });

  it('safeRedirects:false 的快捷路径在代理模式下也会先过应用层校验', async () => {
    process.env.HTTPS_PROXY = 'http://127.0.0.1:7897';
    await expect(
      fetchUpstream('http://127.0.0.1:9/secret', { retries: 0, safeRedirects: false })
    ).rejects.toThrow(/目标地址被拒绝: 目标地址不在允许范围内/);
  });

  it('目标不在 NO_PROXY 时，请求确实经代理发出', async () => {
    const tunnels: string[] = [];
    const requests: string[] = [];
    const proxy = http.createServer((req, res) => {
      requests.push(req.url ?? '');
      res.writeHead(200, { 'content-type': 'text/plain' });
      res.end('VIA-PROXY');
    });
    // undici 的 ProxyAgent 连 HTTP 目标也先发 CONNECT 建隧道
    proxy.on(
      'connect',
      (
        req: http.IncomingMessage,
        clientSocket: import('node:net').Socket,
        head: Buffer
      ) => {
        tunnels.push(req.url ?? '');
        clientSocket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
        const respond = (chunk: Buffer) => {
          requests.push(chunk.toString().split('\r\n')[0]);
          clientSocket.end(
            'HTTP/1.1 200 OK\r\ncontent-length: 9\r\nconnection: close\r\n\r\nVIA-PROXY'
          );
        };
        if (head.length) respond(head);
        else clientSocket.once('data', respond);
      }
    );
    await new Promise<void>((resolve) => proxy.listen(0, '127.0.0.1', () => resolve()));
    const { port } = proxy.address() as AddressInfo;
    process.env.HTTPS_PROXY = `http://127.0.0.1:${port}`;

    try {
      const res = await fetchUpstream('http://public.test/probe', { retries: 0, timeoutMs: 3000 });
      expect(res.status).toBe(200);
      expect(await res.text()).toBe('VIA-PROXY');
      expect(tunnels).toEqual(['public.test:80']);
      expect(requests.some((line) => line.includes('/probe'))).toBe(true);
    } finally {
      proxy.closeAllConnections();
      await new Promise<void>((resolve, reject) =>
        proxy.close((err) => (err ? reject(err) : resolve()))
      );
    }
  });
});
