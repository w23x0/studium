// 标准学习环境的页面怎么送到浏览器（W23，`工单/W23-可编辑的标准学习环境.md` §5）。
// 页面跑在不同源、只给脚本的小窗里，地址是 /page/<学习 id>/<钥>/<now | at-行号>/<路径>：相对路径、ES 模块、fetch 都照普通
// 网页用。钥由核心口令按学习 id 算（小窗拿不到核心口令；有钥只能读这次学习的页面文件）。送 index.html 时在最前面插底座
// （/page-lib/runtime.js 与 KaTeX 样式），带内容安全策略头：脚本、样式、图、fetch 只放这条路径与 /page-lib/，不联网。
import { createHmac, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import {
  checkPagePath,
  PAGE_ENTRY,
  PAGE_TYPES,
  pageExt,
  pageFiles,
} from '../../shared/page-env.ts';
import { NotFoundError, type Hub } from '../hub.ts';
import type { Studium } from '../studium.ts';

/** 页面文件的地址前缀。 */
export const PAGE_PREFIX = '/page';

/** 这次学习的钥（口令的 HMAC，取前 32 位十六进制）。 */
export function pageKey(token: string, loopId: string): string {
  return createHmac('sha256', token).update(`page:${loopId}`).digest('hex').slice(0, 32);
}

/** 界面拿去开小窗的地址前缀（带钥），后面接 now/ 或 at-行号/ 再接路径。 */
export function pageBase(token: string, loopId: string): string {
  return `${PAGE_PREFIX}/${loopId}/${pageKey(token, loopId)}/`;
}

/** 认出 /page/… 就回答并返回真（不要口令，要钥）。 */
export async function pageFileRoute(
  req: IncomingMessage,
  res: ServerResponse,
  pathname: string,
  o: { hub: Hub; studium: Studium; token: string },
): Promise<boolean> {
  if (!pathname.startsWith(`${PAGE_PREFIX}/`)) return false;
  let segs: string[];
  try {
    segs = pathname
      .slice(PAGE_PREFIX.length + 1)
      .split('/')
      .map(decodeURIComponent);
  } catch {
    notFound(res);
    return true;
  }
  const [loopId, key, ver, ...rest] = segs;
  if (loopId === undefined || key === undefined || ver === undefined || rest.length === 0) {
    notFound(res);
    return true;
  }
  const want = pageKey(o.token, loopId);
  if (key.length !== want.length || !timingSafeEqual(Buffer.from(key), Buffer.from(want))) {
    notFound(res);
    return true;
  }
  if (ver === 'images') {
    if (rest.length !== 1 || req.method !== 'GET' || o.hub.isDeleted(loopId)) {
      notFound(res);
      return true;
    }
    try {
      const imageId = rest[0] ?? '';
      // 页钥只读已经发出的图片，草稿附件仍只在经过登录验证的外壳里可见。
      const sent = (await o.hub.records(loopId)).some(
        ({ record }) =>
          record.type === 'user_message' && record.images?.some((image) => image.id === imageId),
      );
      if (!sent) {
        notFound(res);
        return true;
      }
      const { image, data } = await o.hub.readImage(loopId, imageId);
      res.writeHead(200, {
        'content-type': image.mimeType,
        'content-length': data.length,
        'access-control-allow-origin': '*',
        'x-content-type-options': 'nosniff',
        'cache-control': 'private, no-store',
        'content-security-policy': "sandbox; default-src 'none'",
      });
      res.end(data);
    } catch (error) {
      if (!(error instanceof NotFoundError)) throw error;
      notFound(res);
    }
    return true;
  }
  const at = /^at-(\d+)$/.exec(ver);
  if (ver !== 'now' && at === null) {
    notFound(res);
    return true;
  }
  const path = checkPagePath(rest.join('/'));
  if (typeof path !== 'string') {
    notFound(res);
    return true;
  }
  let records;
  try {
    records = await o.hub.records(loopId);
  } catch (e) {
    if (e instanceof NotFoundError) {
      notFound(res);
      return true;
    }
    throw e;
  }
  const opened = records[0]?.record;
  if (opened?.type !== 'session_opened' || opened.page !== 'env') {
    notFound(res);
    return true;
  }
  const f = pageFiles(records, at !== null ? Number(at[1]) : Infinity).get(path);
  if (f === undefined) {
    notFound(res);
    return true;
  }
  let body = await o.studium.screenStore.file(loopId, f.hash);
  const headers: Record<string, string> = {
    'content-type': PAGE_TYPES[pageExt(path)]?.mime ?? 'application/octet-stream',
    // 小窗不同源（opaque）：模块脚本、fetch、字体都按跨源取
    'access-control-allow-origin': '*',
    'x-content-type-options': 'nosniff',
    'cache-control': at !== null ? 'private, max-age=31536000, immutable' : 'no-store',
    // 每个页面文件都带：别的 .html / .svg 被嵌进来或被直接打开时，同样只能取本页文件
    'content-security-policy': policy(req.headers.host ?? '', loopId, key),
  };
  if (path === PAGE_ENTRY) {
    body = Buffer.from(withRuntime(body.toString('utf8')), 'utf8');
  }
  res.writeHead(200, headers);
  res.end(body);
  return true;
}

/** 插在 index.html 最前面的底座：先于模型写的任何东西执行（定义 <studium-md> 等、接住报错）。 */
const RUNTIME_TAGS =
  '<meta charset="utf-8"><link rel="stylesheet" href="/page-lib/katex/katex.min.css"><script src="/page-lib/runtime.js"></script>';

function withRuntime(html: string): string {
  const head = /<head\b[^>]*>/i.exec(html);
  if (head !== null) {
    const end = head.index + head[0].length;
    return `${html.slice(0, end)}${RUNTIME_TAGS}${html.slice(end)}`;
  }
  const root = /<html\b[^>]*>/i.exec(html);
  if (root !== null) {
    const end = root.index + root[0].length;
    return `${html.slice(0, end)}<head>${RUNTIME_TAGS}</head>${html.slice(end)}`;
  }
  const doctype = /^\s*<!doctype[^>]*>/i.exec(html);
  const cut = doctype !== null ? doctype[0].length : 0;
  return `${html.slice(0, cut)}${RUNTIME_TAGS}${html.slice(cut)}`;
}

/**
 * 内容安全策略：小窗不同源，'self' 靠不住，按请求的 Host 写明本机地址（经 tailscale 来的是 https，本机是 http，两样都写）。
 * 只放这次学习的页面路径与 /page-lib/：取不到网上的资源、发不出网络请求、不能调核心的接口。
 * 管不到的一处：小窗里的脚本或链接把小窗自己导航到外部地址（策略不管导航）；页面是我们自己的模型写的，提示词里写明不放外链。
 */
function policy(host: string, loopId: string, key: string): string {
  const origins = host === '' ? [] : [`http://${host}`, `https://${host}`];
  const page = origins.map((x) => `${x}${PAGE_PREFIX}/${loopId}/${key}/`).join(' ');
  const lib = origins.map((x) => `${x}/page-lib/`).join(' ');
  return [
    "default-src 'none'",
    `script-src 'unsafe-inline' 'unsafe-eval' blob: ${page} ${lib}`,
    `style-src 'unsafe-inline' ${page} ${lib}`,
    `img-src data: blob: ${page}`,
    `media-src data: blob: ${page}`,
    `font-src data: ${page} ${lib}`,
    `connect-src ${page}`,
    'worker-src blob:',
    `frame-src blob: data: ${page}`,
    "base-uri 'none'",
    "form-action 'none'",
  ].join('; ');
}

function notFound(res: ServerResponse): void {
  res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
  res.end('没有这个页面文件');
}
