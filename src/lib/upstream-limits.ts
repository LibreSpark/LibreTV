/**
 * 上游响应体大小上限。
 *
 * 直播订阅 / XMLTV 由用户提供的 URL 驱动，服务端解析前必须先设边界：
 * Content-Length 只能作为快速拒绝，真正的限制必须按流累计，防止撒谎/分块传输
 * 把几十 MB 甚至更多内容一次性读进内存拖垮 Node 进程。
 */

export const MAX_LIVE_PLAYLIST_BYTES = 20 * 1024 * 1024;
export const MAX_XMLTV_COMPRESSED_BYTES = 48 * 1024 * 1024;

/** 读取响应体为 Uint8Array，超过上限立即取消流并抛错 */
export async function readBytesWithLimit(
  res: Response,
  maxBytes: number,
  label: string
): Promise<Uint8Array> {
  const declared = Number(res.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > maxBytes) {
    throw new Error(`${label}体积超出上限（${Math.round(maxBytes / 1024 / 1024)}MB）`);
  }
  if (!res.body) {
    const buffer = await res.arrayBuffer();
    if (buffer.byteLength > maxBytes) throw new Error(`${label}体积超出上限`);
    return new Uint8Array(buffer);
  }

  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        throw new Error(`${label}体积超出上限（${Math.round(maxBytes / 1024 / 1024)}MB）`);
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  const result = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    result.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return result;
}

/** 读取为 UTF-8 文本（M3U / JSON 等） */
export async function readTextWithLimit(res: Response, maxBytes: number, label: string): Promise<string> {
  return new TextDecoder('utf-8').decode(await readBytesWithLimit(res, maxBytes, label));
}
