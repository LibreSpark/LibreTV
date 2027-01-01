/**
 * DLNA / UPnP AVTransport 投屏（服务端实现）。
 *
 * 为什么在服务端：手机浏览器碰不到客厅电视的控制接口，投屏这一跳必须由服务器代发。
 * 所以前端只调 /api/cast，真正跟电视说 SOAP 的是这里。
 *
 * 安全边界：本模块只访问用户自己局域网内的渲染器，属于设计意图，
 * 因此**不经过** lib/ssrf.ts 的私网拦截（那是给「用户填的任意上游地址」用的）。
 * 调用方仍需通过 guardRequest 登录校验，避免任何人拿本站当投屏跳板。
 */

import dgram from 'node:dgram';
import { readFileSync } from 'node:fs';
import os from 'node:os';

const SERVICE_TYPE = 'urn:schemas-upnp-org:service:AVTransport:1';
/** 小米/多数国产电视的 DLNA 发现端口，按命中概率排序 */
const CANDIDATE_PORTS = [49152, 9197, 2869, 8080, 37200, 5000];

/** docker 默认网桥网段，电视不可能在里面，扫描时直接跳过 */
const SKIP_SUBNET_PREFIXES = ['172.17.', '172.18.'];

export interface CastDevice {
  /** 形如 192.168.31.31:49152 */
  host: string;
  name: string;
  controlUrl: string;
}

interface CacheEntry {
  device: CastDevice;
  at: number;
}

const deviceCache = new Map<string, CacheEntry>();
const CACHE_TTL = 10 * 60 * 1000;

function unescapeXml(v: string): string {
  return v
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

function escapeXml(v: string): string {
  return v
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function pickTag(xml: string, tag: string): string | null {
  const m = new RegExp(`<${tag}[^>]*>([\\s\\S]*?)</${tag}>`, 'i').exec(xml);
  return m ? unescapeXml(m[1].trim()) : null;
}

/** 从设备描述里取 AVTransport 控制地址；不是渲染器或没有该服务时返回 null */
export function parseDescription(xml: string, host: string): CastDevice | null {
  const blocks = [...xml.matchAll(/<service>([\s\S]*?)<\/service>/gi)].map((m) => m[1]);
  const avt = blocks.find((b) => /AVTransport/i.test(b));
  if (!avt) return null;
  const controlPath = pickTag(avt, 'controlURL');
  if (!controlPath) return null;
  const urlBase = pickTag(xml, 'URLBase');
  const origin = (urlBase && /^https?:\/\//i.test(urlBase) ? urlBase : `http://${host}`).replace(/\/+$/, '');
  const controlUrl = /^https?:\/\//i.test(controlPath)
    ? controlPath
    : `${origin}/${controlPath.replace(/^\/+/, '')}`;
  const name = pickTag(xml, 'friendlyName') || host;
  return { host, name, controlUrl };
}

async function fetchDescription(host: string, timeoutMs = 2500): Promise<CastDevice | null> {
  try {
    const res = await fetch(`http://${host}/description.xml`, {
      signal: AbortSignal.timeout(timeoutMs),
      cache: 'no-store',
    });
    if (!res.ok) return null;
    return parseDescription(await res.text(), host);
  } catch {
    return null;
  }
}

/** 探测单个地址（可带端口），失败返回 null */
export async function probe(host: string): Promise<CastDevice | null> {
  const trimmed = host.trim().replace(/^https?:\/\//i, '').replace(/\/.*$/, '');
  if (!trimmed) return null;
  const cached = deviceCache.get(trimmed);
  if (cached && Date.now() - cached.at < CACHE_TTL) return cached.device;
  const candidates = trimmed.includes(':') ? [trimmed] : CANDIDATE_PORTS.map((p) => `${trimmed}:${p}`);
  for (const candidate of candidates) {
    const device = await fetchDescription(candidate);
    if (device) {
      deviceCache.set(trimmed, { device, at: Date.now() });
      return device;
    }
  }
  return null;
}

/**
 * 扫描同一 /24 网段里的 DLNA 渲染器。
 * 容器里的组播（SSDP M-SEARCH）出不了 docker 网桥，所以这里改用 TCP 直连发现：
 * 以已知地址所在网段为准，只打 CANDIDATE Ports 里的第一个端口，够快也够准。
 */
export async function scanSubnet(baseHost: string, timeoutMs = 700): Promise<CastDevice[]> {
  const ip = baseHost.trim().split(':')[0];
  if (!/^\d+\.\d+\.\d+\.\d+$/.test(ip)) return [];
  const prefix = ip.split('.').slice(0, 3).join('.');
  const targets = Array.from({ length: 254 }, (_, i) => `${prefix}.${i + 1}`);
  const found: CastDevice[] = [];
  // 局域网内没开 49152 的机器要么立刻 RST、要么不回，超时压短 + 并发拉高才能几秒扫完
  const CONCURRENCY = 96;
  let cursor = 0;
  const worker = async () => {
    while (cursor < targets.length) {
      const target = targets[cursor++];
      const device = await fetchDescription(`${target}:${CANDIDATE_PORTS[0]}`, timeoutMs);
      if (device) found.push(device);
    }
  };
  await Promise.all(Array.from({ length: CONCURRENCY }, worker));
  return found;
}

/** SSDP 组播搜索：只在宿主网络（或 host 网络模式）下有效，docker 桥接里必然为空 */
function ssdpSearch(timeoutMs: number): Promise<string[]> {
  return new Promise((resolve) => {
    let socket: dgram.Socket;
    try {
      socket = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    } catch {
      resolve([]);
      return;
    }
    const locations = new Set<string>();
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      try {
        socket.close();
      } catch {
        /* 已关闭 */
      }
      resolve([...locations]);
    };
    const timer = setTimeout(finish, timeoutMs);
    socket.on('message', (msg: Buffer) => {
      const m = /LOCATION:\s*(\S+)/i.exec(msg.toString('utf8'));
      if (m) locations.add(m[1]);
    });
    socket.on('error', () => {
      clearTimeout(timer);
      finish();
    });
    socket.bind(() => {
      const packet = Buffer.from(
        'M-SEARCH * HTTP/1.1\r\n' +
          'HOST: 239.255.255.250:1900\r\n' +
          'MAN: "ssdp:discover"\r\n' +
          'MX: 2\r\n' +
          'ST: urn:schemas-upnp-org:device:MediaRenderer:1\r\n\r\n'
      );
      socket.send(packet, 1900, '239.255.255.250', () => {
        /* 发送失败会走上面的 error */
      });
    });
  });
}

function privateIpv4(ip: string): boolean {
  return (
    /^10\./.test(ip) || /^192\.168\./.test(ip) || /^172\.(1[6-9]|2\d|3[01])\./.test(ip)
  );
}

/**
 * 猜出「局域网 /24 网段」的候选：
 * 1. 本机网卡上的私网地址（Windows/macOS 直接本地跑、或 docker host 模式）；
 * 2. /etc/resolv.conf 里的 DNS 服务器（docker 桥接时容器 DNS 常被指到路由器，如 192.168.31.1，
 *    这一条正是「容器里发现不了电视」的破解点）。
 * docker 默认网段（172.17/172.18）直接跳过，扫了也白扫。
 */
function localSubnetCandidates(): string[] {
  const subnets: string[] = [];
  const push = (ip: string) => {
    if (!/^\d+\.\d+\.\d+\.\d+$/.test(ip)) return;
    if (SKIP_SUBNET_PREFIXES.some((p) => ip.startsWith(p))) return;
    if (!privateIpv4(ip)) return;
    const prefix = ip.split('.').slice(0, 3).join('.');
    if (!subnets.includes(prefix)) subnets.push(prefix);
  };

  try {
    for (const list of Object.values(os.networkInterfaces())) {
      for (const info of list || []) {
        if (info.family === 'IPv4' && !info.internal) push(info.address);
      }
    }
  } catch {
    /* 取不到网卡就只靠 resolv.conf */
  }

  try {
    const text = readFileSync('/etc/resolv.conf', 'utf8');
    for (const m of text.matchAll(/^\s*nameserver\s+(\d+\.\d+\.\d+\.\d+)/gm)) push(m[1]);
    // docker 的 embedded DNS（127.0.0.11）会把真实上游写在注释里：
    // "# ExtServers: [192.168.31.1]" —— 容器里能拿到家庭网段就靠这一行
    for (const m of text.matchAll(/ExtServers:\s*\[([^\]]*)\]/g)) {
      for (const ip of m[1].split(/[,\s]+/)) push(ip.trim());
    }
  } catch {
    /* 非 Linux 环境没有这个文件 */
  }

  // 家庭网段优先：192.168.x 排在最前，扫描更早命中
  return subnets.sort((a, b) => Number(b.startsWith('192.168')) - Number(a.startsWith('192.168')));
}

interface DiscoveryCache {
  devices: CastDevice[];
  at: number;
}

let discoveryCache: DiscoveryCache | null = null;
const DISCOVERY_TTL = 5 * 60 * 1000;

/**
 * 自动发现局域网里的电视：SSDP 与网段扫描并行发。
 * 只靠 SSDP 不行（docker 桥接里组播出不去），只靠扫描又慢（254 台逐个打），
 * 两条路同时跑，谁先命中用谁，整体 2~3 秒出结果。
 * 结果缓存 5 分钟，避免每次点投屏都重新扫一遍。
 */
export async function discover(force = false): Promise<CastDevice[]> {
  if (!force && discoveryCache && Date.now() - discoveryCache.at < DISCOVERY_TTL) {
    return discoveryCache.devices;
  }

  const devices = new Map<string, CastDevice>();
  const subnets = localSubnetCandidates();

  const describeSsdp = async (): Promise<CastDevice[]> => {
    const found: CastDevice[] = [];
    for (const location of await ssdpSearch(1500)) {
      try {
        const res = await fetch(location, { signal: AbortSignal.timeout(2000), cache: 'no-store' });
        if (!res.ok) continue;
        const device = parseDescription(await res.text(), new URL(location).host);
        if (device) found.push(device);
      } catch {
        continue;
      }
    }
    return found;
  };

  const [ssdpDevices, firstSubnetDevices] = await Promise.all([
    describeSsdp(),
    subnets.length > 0 ? scanSubnet(`${subnets[0]}.1`) : Promise.resolve([]),
  ]);
  for (const device of [...ssdpDevices, ...firstSubnetDevices]) devices.set(device.host, device);

  // 第一个候选网段没扫到，再顺延扫剩下的（家用一般只有 192.168.31 这一个）
  if (devices.size === 0) {
    for (const subnet of subnets.slice(1, 3)) {
      for (const device of await scanSubnet(`${subnet}.1`)) devices.set(device.host, device);
      if (devices.size > 0) break;
    }
  }

  const list = [...devices.values()];
  if (list.length > 0) discoveryCache = { devices: list, at: Date.now() };
  return list;
}

async function soap(controlUrl: string, action: string, body: string): Promise<string> {
  const envelope =
    '<?xml version="1.0" encoding="utf-8"?>' +
    '<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" ' +
    's:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/">' +
    `<s:Body><u:${action} xmlns:u="${SERVICE_TYPE}">${body}</u:${action}></s:Body></s:Envelope>`;
  const res = await fetch(controlUrl, {
    method: 'POST',
    headers: {
      'Content-Type': 'text/xml; charset="utf-8"',
      SOAPACTION: `"${SERVICE_TYPE}#${action}"`,
    },
    body: envelope,
    signal: AbortSignal.timeout(8000),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`电视返回 ${res.status}：${text.slice(0, 200)}`);
  return text;
}

/** 推一个播放地址过去并起播 */
export async function play(device: CastDevice, url: string, title: string): Promise<void> {
  const metadata =
    '<DIDL-Lite xmlns="urn:schemas-upnp-org:metadata-1-0/DIDL-Lite/" ' +
    'xmlns:dc="http://purl.org/dc/elements/1.1/" ' +
    'xmlns:upnp="urn:schemas-upnp-org:metadata-1-0/upnp/">' +
    `<item id="1" parentID="0" restricted="1"><dc:title>${escapeXml(title)}</dc:title>` +
    '<upnp:class>object.item.videoItem</upnp:class>' +
    `<res protocolInfo="http-get:*:video/mp4:*">${escapeXml(url)}</res></item></DIDL-Lite>`;
  await soap(
    device.controlUrl,
    'SetAVTransportURI',
    `<InstanceID>0</InstanceID><CurrentURI>${escapeXml(url)}</CurrentURI>` +
      `<CurrentURIMetaData>${escapeXml(metadata)}</CurrentURIMetaData>`
  );
  await soap(device.controlUrl, 'Play', '<InstanceID>0</InstanceID><Speed>1</Speed>');
}

export type CastCommand = 'play' | 'pause' | 'stop';

export async function control(device: CastDevice, command: CastCommand): Promise<void> {
  if (command === 'stop') {
    await soap(device.controlUrl, 'Stop', '<InstanceID>0</InstanceID>');
    return;
  }
  if (command === 'pause') {
    await soap(device.controlUrl, 'Pause', '<InstanceID>0</InstanceID>');
    return;
  }
  await soap(device.controlUrl, 'Play', '<InstanceID>0</InstanceID><Speed>1</Speed>');
}

export interface CastStatus {
  state: string;
  position: number;
  duration: number;
}

/** H:MM:SS / MM:SS 转秒 */
function toSeconds(value: string | null): number {
  if (!value) return 0;
  const parts = value.split(':').map((p) => Number(p));
  if (parts.some((n) => !Number.isFinite(n))) return 0;
  return parts.reduce((acc, n) => acc * 60 + n, 0);
}

export async function status(device: CastDevice): Promise<CastStatus> {
  const transport = await soap(device.controlUrl, 'GetTransportInfo', '<InstanceID>0</InstanceID>');
  const positionXml = await soap(device.controlUrl, 'GetPositionInfo', '<InstanceID>0</InstanceID>');
  return {
    state: pickTag(transport, 'CurrentTransportState') || 'UNKNOWN',
    position: toSeconds(pickTag(positionXml, 'RelTime')),
    duration: toSeconds(pickTag(positionXml, 'TrackDuration')),
  };
}
