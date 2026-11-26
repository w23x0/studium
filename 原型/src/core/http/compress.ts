// 响应的压缩与缓存校验：手机经 Tailscale / Cloudflare 隧道进来，网速和来回延迟都比本机差得多。
// · 文字类（JSON、JS、CSS、HTML、SVG、Markdown）超过 1KB 且浏览器收 gzip 时压缩；
// · 给了 etag 的（界面首页、页面底座）：浏览器带着同一个校验值来问，回 304 不再传整份。
import { createHash } from 'node:crypto';
import type { IncomingMessage, OutgoingHttpHeaders, ServerResponse } from 'node:http';
import { gzipSync } from 'node:zlib';

const TEXTUAL = /^(application\/(json|javascript)|text\/|image\/svg\+xml)/;
const MIN_BYTES = 1024;

/** 不变的大文件（界面包、底座）压一次就留着：按校验值记，最多 32 份。 */
const gzCache = new Map<string, Buffer>();

export function etagOf(body: Buffer | string): string {
  return `"${createHash('sha1').update(body).digest('base64url').slice(0, 22)}"`;
}

function accepts(req: IncomingMessage): boolean {
  const h = req.headers['accept-encoding'];
  return typeof h === 'string' && /\bgzip\b/.test(h);
}

/**
 * 写出一个完整的响应：能压就压；opts.etag 给了就带上，请求里的 if-none-match 一样时回 304。
 * req 不给时用 res.req（Node 的 ServerResponse 都带着发起它的请求）。
 */
export function endBody(
  res: ServerResponse,
  status: number,
  headers: OutgoingHttpHeaders,
  body: Buffer | string,
  opts: { etag?: string; req?: IncomingMessage } = {},
): void {
  const req = opts.req ?? res.req;
  const head: OutgoingHttpHeaders = { ...headers };
  if (opts.etag !== undefined) {
    head.etag = opts.etag;
    if (status === 200 && req.headers['if-none-match'] === opts.etag) {
      delete head['content-type'];
      res.writeHead(304, head);
      res.end();
      return;
    }
  }
  const type = head['content-type'] ?? '';
  const size = typeof body === 'string' ? Buffer.byteLength(body) : body.length;
  if (TEXTUAL.test(type) && size >= MIN_BYTES) {
    head.vary = 'accept-encoding';
    if (accepts(req)) {
      let gz = opts.etag !== undefined ? gzCache.get(opts.etag) : undefined;
      if (gz === undefined) {
        gz = gzipSync(body, { level: 6 });
        if (opts.etag !== undefined) {
          gzCache.set(opts.etag, gz);
          if (gzCache.size > 32) {
            const oldest = gzCache.keys().next().value;
            if (oldest !== undefined) gzCache.delete(oldest);
          }
        }
      }
      head['content-encoding'] = 'gzip';
      res.writeHead(status, head);
      res.end(gz);
      return;
    }
  }
  res.writeHead(status, head);
  res.end(body);
}
