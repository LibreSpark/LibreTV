import { NextResponse } from 'next/server';
import { guardRequest, jsonError } from '@/lib/api-guard';
import { control, discover, play, probe, scanSubnet, status, type CastCommand } from '@/lib/dlna';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * 投屏接口：手机端唯一入口。
 * POST body：{ action, host?, url?, title?, command?, force? }
 * - discover：自动发现局域网里的电视（SSDP + 网段扫描），不需要用户输地址
 * - probe  ：按指定地址探测一次（手动兜底）
 * - scan   ：扫描指定地址所在网段（手动兜底）
 * - play   ：把 url 推给电视并起播
 * - control：play / pause / stop
 * - status ：当前播放状态与进度
 */
export async function POST(req: Request) {
  const denied = guardRequest(req);
  if (denied) return denied;

  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body) return jsonError('请求体格式不正确', 400);

  const action = String(body.action || '');
  const host = typeof body.host === 'string' ? body.host.trim() : '';

  try {
    if (action === 'discover') {
      const devices = await discover(body.force === true);
      return NextResponse.json({
        devices: devices.map((d) => ({ host: d.host, name: d.name })),
      });
    }

    if (!host) return jsonError('缺少电视地址', 400);

    switch (action) {
      case 'probe': {
        const device = await probe(host);
        if (!device) return jsonError('没找到可投屏的电视，检查地址与电视是否开机', 404);
        return NextResponse.json({ device: { host: device.host, name: device.name } });
      }
      case 'scan': {
        const devices = await scanSubnet(host);
        return NextResponse.json({ devices: devices.map((d) => ({ host: d.host, name: d.name })) });
      }
      case 'play': {
        const url = typeof body.url === 'string' ? body.url.trim() : '';
        if (!url) return jsonError('缺少播放地址', 400);
        if (!/^https?:\/\//i.test(url)) return jsonError('只支持 http(s) 播放地址', 400);
        const device = await probe(host);
        if (!device) return jsonError('电视未响应，检查是否开机', 404);
        await play(device, url, typeof body.title === 'string' ? body.title : '');
        return NextResponse.json({ ok: true, device: { name: device.name } });
      }
      case 'control': {
        const command = String(body.command || '') as CastCommand;
        if (!['play', 'pause', 'stop'].includes(command)) return jsonError('不支持的操作', 400);
        const device = await probe(host);
        if (!device) return jsonError('电视未响应，检查是否开机', 404);
        await control(device, command);
        return NextResponse.json({ ok: true });
      }
      case 'status': {
        const device = await probe(host);
        if (!device) return jsonError('电视未响应，检查是否开机', 404);
        return NextResponse.json(await status(device));
      }
      default:
        return jsonError('未知操作', 400);
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : '投屏失败';
    return jsonError(message, 502);
  }
}
