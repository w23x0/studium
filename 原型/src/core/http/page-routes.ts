// 块页面怎么送到浏览器（学习对话 §11.2）。页面跑在不同源、只给脚本的小窗里：
// · /page/<学习 id>/<钥>/now/index.html：程序给的固定外壳（底座 /page-lib/runtime.js、KaTeX 样式、一个空的 <main>），块由底座
//   按界面递来的树画；
// · /page/<学习 id>/<钥>/~h/<指纹><扩展名>：块的内容，按指纹取（永远不变，可长缓存）；
// · /page/<学习 id>/<钥>/<now | at-行号>/<路径>：辅助文件（脚本、数据、图、style.css），HTML 块里的相对路径从 now/ 算。
// 钥由核心口令按学习 id 算（小窗拿不到核心口令；有钥只能读这次学习的页面）。带内容安全策略头：脚本、样式、图、fetch 只放
// 这条路径与 /page-lib/，不联网。
import { endBody } from './compress.ts';
import { createHmac, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import {
  checkPagePath,
  isPageLoop,
  PAGE_TYPES,
  pageExt,
  pageState,
} from '../../shared/page-blocks.ts';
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
  if (opened?.type !== 'session_opened' || !isPageLoop(opened.page) || o.hub.isDeleted(loopId)) {
    notFound(res);
    return true;
  }
  const policyHeader = policy(req.headers.host ?? '', loopId, key);
  if (ver === '~h') {
    const m = /^([0-9a-f]{64})(\.[a-z0-9]+)$/.exec(rest.join('/'));
    const mime = m !== null ? PAGE_TYPES[m[2] ?? ''] : undefined;
    if (m === null || mime === undefined) {
      notFound(res);
      return true;
    }
    let body: Buffer;
    try {
      body = await o.studium.screenStore.file(loopId, m[1] ?? '');
    } catch (e) {
      if ((e as { code?: string }).code !== 'ENOENT') throw e;
      notFound(res);
      return true;
    }
    endBody(
      res,
      200,
      {
        'content-type': mime.mime,
        'access-control-allow-origin': '*',
        'x-content-type-options': 'nosniff',
        'cache-control': 'private, max-age=31536000, immutable',
        'content-security-policy': policyHeader,
      },
      body,
    );
    return true;
  }
  const at = /^at-(\d+)$/.exec(ver);
  if (ver !== 'now' && at === null) {
    notFound(res);
    return true;
  }
  if (rest.join('/') === 'index.html') {
    res.writeHead(200, {
      'content-type': 'text/html; charset=utf-8',
      'access-control-allow-origin': '*',
      'x-content-type-options': 'nosniff',
      'cache-control': 'no-store',
      'content-security-policy': policyHeader,
    });
    res.end(SHELL);
    return true;
  }
  const path = checkPagePath(rest.join('/'));
  if (typeof path !== 'string') {
    notFound(res);
    return true;
  }
  const f = pageState(records, at !== null ? Number(at[1]) : Infinity).assets.get(path);
  if (f === undefined) {
    notFound(res);
    return true;
  }
  const body = await o.studium.screenStore.file(loopId, f.hash);
  endBody(
    res,
    200,
    {
      'content-type': PAGE_TYPES[pageExt(path)]?.mime ?? 'application/octet-stream',
      // 小窗不同源（opaque）：模块脚本、fetch、字体都按跨源取
      'access-control-allow-origin': '*',
      'x-content-type-options': 'nosniff',
      'cache-control': at !== null ? 'private, max-age=31536000, immutable' : 'no-store',
      // 每个文件都带：别的 .html / .svg 被嵌进来或被直接打开时，同样只能取本页文件
      'content-security-policy': policyHeader,
    },
    body,
  );
  return true;
}

/** 页面外壳：底座先于任何块执行（定义块的画法、接住报错），块画在 <main> 里。 */
const SHELL = `<!doctype html>
<html lang="zh">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<link rel="stylesheet" href="/page-lib/katex/katex.min.css">
<script src="/page-lib/runtime.js"></script>
</head>
<body>
<main class="page" data-studium="root"></main>
</body>
</html>
`;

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
