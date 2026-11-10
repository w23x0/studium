// 标准学习环境的页面工具（W23，`docs/设计/会话/学习对话.md` §11.3）：读、整份写（或从工作区 / 只读区拷）、按原文改、删。
// 写法照 Claude Code 的 Read / Write / Edit。一次调用检查都过了才生效：内容按指纹存、正本记一行 page_change（版本 = 行号，
// 模型不用管），然后等开着这一页的浏览器应用这次改动、交回加载报错，写进结果。检查不过整次不生效，页面照旧。
import { readFile, realpath, stat } from 'node:fs/promises';
import { isAbsolute, join, posix, sep } from 'node:path';
import { z } from 'zod';
import {
  checkPagePath,
  MAX_PAGE_FILE_BYTES,
  PAGE_ENTRY,
  PAGE_TOOLS,
  PAGE_TYPES,
  pageExt,
  pageFiles,
} from '../../shared/page-env.ts';
import type { Hub } from '../hub.ts';
import type { ToolResult, ToolSpec } from '../model/port.ts';
import type { PageApplies } from './applies.ts';
import type { PageStore } from './store.ts';

export interface EnvToolDeps {
  hub: () => Hub;
  store: PageStore;
  applies: PageApplies;
  iso: () => string;
  /** 这次学习还开着、是标准学习环境开的；不是就抛错（工具结果里写原因）。 */
  assertOpen: (loopId: string) => Promise<void>;
  /** 学习对话的工作区（from 的相对路径从这里起）。 */
  workdir: (loopId: string) => string;
  /** from 能拷的范围（沙盒根、记忆、本项目资料的正文目录）。 */
  fromRoots: (loopId: string) => Promise<string[]>;
}

type Files = Map<string, { hash: string; line: number }>;

export function envTools(o: EnvToolDeps, loopId: string): ToolSpec[] {
  const now = async (): Promise<Files> => pageFiles(await o.hub().records(loopId));
  const text = async (hash: string) => (await o.store.file(loopId, hash)).toString('utf8');

  /** 把算好的新内容记成一次改动；返回给模型的结果（已生效 + 引用提醒 + 浏览器报错）。 */
  const commit = async (
    before: Files,
    changes: { path: string; bytes: Buffer | null }[],
    compare: boolean,
    what: string,
  ): Promise<ToolResult> => {
    const files: { path: string; hash: string | null }[] = [];
    for (const c of changes) {
      if (c.bytes === null) {
        files.push({ path: c.path, hash: null });
        continue;
      }
      const hash = await o.store.putFile(loopId, c.bytes);
      if (before.get(c.path)?.hash !== hash) files.push({ path: c.path, hash });
    }
    if (files.length === 0) return err('内容和现在一样，没有改动。');
    const line = await o.hub().record(loopId, {
      type: 'page_change',
      at: o.iso(),
      by: 'model',
      files,
      ...(compare ? { compare: true as const } : {}),
    });
    const notes = await referenceNotes(await now(), files, text);
    if (compare && !files.some((f) => pageExt(f.path) === '.md' && f.hash !== null)) {
      notes.push('compare 只对 .md 文字起作用；别的形式要对比，在页面上自己摆出前后。');
    }
    const applied = await o.applies.wait(loopId, line);
    const browser =
      applied === undefined
        ? '学习者这会儿没开着这一页，浏览器里还没跑过；他打开时就是改后的样子。'
        : applied.errors.length > 0
          ? `学习者的浏览器里应用后报错（改动已生效，页面就是这样）：\n${applied.errors.map((e) => `- ${e}`).join('\n')}`
          : '学习者的页面已更新，改到的地方标出来了。';
    return ok([what, ...notes, browser].join('\n'));
  };

  const tools: ToolSpec[] = [
    {
      name: PAGE_TOOLS.read,
      description:
        '读学习者页面的文件。不给 path：列出页面上的全部文件；给 path：那个文件现在的原文。页面就是这些文件跑出来的样子（入口 index.html）。',
      input: { path: z.string().optional().describe('页面文件的路径，如 内容/受力.md') },
      run: async (a) => {
        const files = await now();
        const raw = typeof a.path === 'string' ? a.path : '';
        if (raw.trim() === '') return ok(listing(files));
        const path = checkPagePath(raw);
        if (typeof path !== 'string') return err(path.error);
        const f = files.get(path);
        if (f === undefined) return err(`页面上没有 ${path}。\n${listing(files)}`);
        if (PAGE_TYPES[pageExt(path)]?.binary === true) {
          const n = (await o.store.file(loopId, f.hash)).length;
          return ok(`${path} 是图片（${size(n)}），不能按文字读。`);
        }
        return ok(await text(f.hash));
      },
    },
    {
      name: PAGE_TOOLS.write,
      description:
        '新建或整份换掉页面上的一个文件：给 content（全文），或给 from 把工作区 / 只读/ 里现成的文件拷上来（用脚本画的图、以前学习的页面文件，不用把内容再写一遍；图片只能这样放）。改一处用 page_edit，不用整份重写。新文件要有地方引用它（index.html 里的 <studium-md src>、<studium-include src>、<img src> 等）学习者才看得到。',
      input: {
        path: z.string().describe('页面文件的路径，如 内容/受力.md、内容/图/斜面.svg'),
        content: z.string().optional().describe('文件全文'),
        from: z.string().optional().describe('从哪里拷：工作区里的相对路径，或 只读/… 下的路径'),
        compare: z
          .boolean()
          .optional()
          .describe('让学习者看到改前改后（.md：删掉的划线、新加的标出）；不给 = 只标出改了哪'),
      },
      run: async (a) => {
        await o.assertOpen(loopId);
        const path = checkPagePath(typeof a.path === 'string' ? a.path : '');
        if (typeof path !== 'string') return err(path.error);
        const binary = PAGE_TYPES[pageExt(path)]?.binary === true;
        const hasContent = typeof a.content === 'string';
        const from = typeof a.from === 'string' && a.from.trim() !== '' ? a.from.trim() : undefined;
        if (hasContent === (from !== undefined)) return err('content 和 from 给且只给一个。');
        let bytes: Buffer;
        if (from !== undefined) {
          const got = await readFrom(o, loopId, from);
          if (typeof got === 'string') return err(got);
          if (!binary && !isText(got)) {
            return err(`${from} 不是文字文件，不能拷成 ${path}；图片用图片的扩展名。`);
          }
          bytes = got;
        } else {
          if (binary) return err(`${path} 是图片，只能用 from 从工作区拷来。`);
          const c = a.content as string;
          if (c.trim() === '') return err('content 是空的；要删文件用 page_delete。');
          bytes = Buffer.from(c, 'utf8');
        }
        if (bytes.length > MAX_PAGE_FILE_BYTES) {
          return err(
            `文件太大（${size(bytes.length)}，最多 ${size(MAX_PAGE_FILE_BYTES)}）；大段数据用脚本在页面里生成。`,
          );
        }
        const before = await now();
        const existed = before.has(path);
        return commit(
          before,
          [{ path, bytes }],
          a.compare === true,
          existed ? `已换掉 ${path}。` : `已新建 ${path}。`,
        );
      },
    },
    {
      name: PAGE_TOOLS.edit,
      description:
        '按原文改页面上的文件，像改代码文件一样：把 old_string 换成 new_string。old_string 照文件原文写，要在那个文件里唯一（不唯一就多带点上下文，或开 replace_all）。edits 里可以有几处（可跨文件），按顺序一起生效：有一处不通，整次都不生效。',
      input: {
        edits: z
          .array(
            z.object({
              path: z.string().describe('页面文件的路径'),
              old_string: z.string().describe('文件里要换掉的原文，照原样'),
              new_string: z.string().describe('换成什么；空 = 删掉这段'),
              replace_all: z.boolean().optional().describe('这个文件里所有出现处都换'),
            }),
          )
          .min(1),
        compare: z
          .boolean()
          .optional()
          .describe('让学习者看到改前改后（.md：删掉的划线、新加的标出）；不给 = 只标出改了哪'),
      },
      run: async (a) => {
        await o.assertOpen(loopId);
        const before = await now();
        const edits = Array.isArray(a.edits) ? (a.edits as Record<string, unknown>[]) : [];
        if (edits.length === 0) return err('edits 是空的。');
        const work = new Map<string, string>();
        for (const [i, e] of edits.entries()) {
          const at = edits.length > 1 ? `第 ${String(i + 1)} 处：` : '';
          const path = checkPagePath(typeof e.path === 'string' ? e.path : '');
          if (typeof path !== 'string') return err(`${at}${path.error}`);
          if (PAGE_TYPES[pageExt(path)]?.binary === true)
            return err(`${at}${path} 是图片，不能按文字改。`);
          let cur = work.get(path);
          if (cur === undefined) {
            const f = before.get(path);
            if (f === undefined) return err(`${at}页面上没有 ${path}；新文件用 page_write。`);
            cur = await text(f.hash);
          }
          const old = typeof e.old_string === 'string' ? e.old_string : '';
          const neu = typeof e.new_string === 'string' ? e.new_string : '';
          if (old === '') return err(`${at}old_string 不能是空的。`);
          if (old === neu) return err(`${at}old_string 和 new_string 一样，没有要改的。`);
          const n = cur.split(old).length - 1;
          if (n === 0) return err(`${at}${path} 里没找到要替换的原文：\n${clip(old)}`);
          if (n > 1 && e.replace_all !== true) {
            return err(
              `${at}${path} 里找到 ${String(n)} 处要替换的原文。要全部替换就把 replace_all 设为 true；只换一处就多给点上下文，让它唯一。\n原文：${clip(old)}`,
            );
          }
          const next = cur.split(old).join(neu);
          if (next.trim() === '') return err(`${at}改完 ${path} 是空的；要删文件用 page_delete。`);
          work.set(path, next);
        }
        const changes = [...work].map(([path, t]) => ({ path, bytes: Buffer.from(t, 'utf8') }));
        const big = changes.find((c) => c.bytes.length > MAX_PAGE_FILE_BYTES);
        if (big !== undefined) return err(`改完 ${big.path} 太大（${size(big.bytes.length)}）。`);
        return commit(
          before,
          changes,
          a.compare === true,
          `已改好 ${changes.map((c) => c.path).join('、')}。`,
        );
      },
    },
    {
      name: PAGE_TOOLS.remove,
      description: `删掉页面上的一个文件（${PAGE_ENTRY} 不能删）。只是不想让学习者看到某段内容，改引用它的地方就行，文件可以留着以后再用。`,
      input: { path: z.string().describe('页面文件的路径') },
      run: async (a) => {
        await o.assertOpen(loopId);
        const path = checkPagePath(typeof a.path === 'string' ? a.path : '');
        if (typeof path !== 'string') return err(path.error);
        if (path === PAGE_ENTRY) return err(`${PAGE_ENTRY} 是入口，不能删；要清空就改它。`);
        const before = await now();
        if (!before.has(path)) return err(`页面上没有 ${path}。`);
        return commit(before, [{ path, bytes: null }], false, `已删掉 ${path}。`);
      },
    },
  ];
  // 同一次学习的页面工具一个一个跑：读现状 → 算新内容 → 记一行之间不能插进另一次改动，
  // 否则并行的两次调用里后记的会整份盖掉先记的。
  let queue: Promise<unknown> = Promise.resolve();
  return tools.map((t) => ({
    ...t,
    run: (a) => {
      const r = queue.then(() => t.run(a));
      queue = r.catch(() => undefined);
      return r;
    },
  }));
}

/** from：工作区里的相对路径或 只读/… 路径（也认绝对路径）；解开链接后要在能拷的范围里。 */
async function readFrom(o: EnvToolDeps, loopId: string, from: string): Promise<Buffer | string> {
  const raw = isAbsolute(from) ? from : join(o.workdir(loopId), from);
  let real: string;
  try {
    real = await realpath(raw);
  } catch {
    return `找不到 ${from}（相对路径从工作区起，只读区写 只读/…）。`;
  }
  const roots = await Promise.all(
    (await o.fromRoots(loopId)).map((r) => realpath(r).catch(() => r)),
  );
  if (!roots.some((r) => real === r || real.startsWith(r.endsWith(sep) ? r : r + sep))) {
    return `${from} 不在工作区或只读区里，不能拷。`;
  }
  const st = await stat(real);
  if (!st.isFile()) return `${from} 不是文件。`;
  if (st.size > MAX_PAGE_FILE_BYTES) {
    return `${from} 太大（${size(st.size)}，最多 ${size(MAX_PAGE_FILE_BYTES)}）。`;
  }
  return readFile(real);
}

/**
 * 改完之后的提醒（不挡改动）：新放上的文件还没有别的文件提到（学习者看不到）；改到的 HTML / Markdown 里引用了不存在的
 * 文件；删掉的文件还有别处在引用。按字面查，只作提醒。
 */
async function referenceNotes(
  files: Files,
  changed: { path: string; hash: string | null }[],
  text: (hash: string) => Promise<string>,
): Promise<string[]> {
  const texts = new Map<string, string>();
  for (const [p, f] of files) {
    if (PAGE_TYPES[pageExt(p)]?.binary !== true) texts.set(p, await text(f.hash));
  }
  const notes: string[] = [];
  const mentionedElsewhere = (path: string) => {
    const name = path.slice(path.lastIndexOf('/') + 1);
    return [...texts].some(([p, t]) => p !== path && t.includes(name));
  };
  for (const c of changed) {
    if (c.path === PAGE_ENTRY) continue;
    if (c.hash === null) {
      if (mentionedElsewhere(c.path)) notes.push(`还有文件提到 ${c.path}，那里会找不到它。`);
      continue;
    }
    if (pageExt(c.path) === '.css' && c.path === 'style.css') continue;
    if (!mentionedElsewhere(c.path)) {
      notes.push(
        `还没有别的文件提到 ${c.path}，学习者看不到它；要显示就在 ${PAGE_ENTRY}（或别的已显示的文件）里引用它。`,
      );
    }
  }
  for (const c of changed) {
    if (c.hash === null) continue;
    const ext = pageExt(c.path);
    if (ext !== '.html' && ext !== '.md') continue;
    const missing = refsOf(texts.get(c.path) ?? '', ext)
      .map((r) => posix.normalize(posix.join(posix.dirname(c.path), r)))
      .filter((r) => !files.has(r));
    for (const m of [...new Set(missing)]) notes.push(`${c.path} 引用的 ${m} 页面上还没有。`);
  }
  return notes;
}

/** 文件里写的相对引用（src / href，Markdown 的图片）；外链、锚点、data:、底座的 /page-lib 不算。 */
function refsOf(t: string, ext: string): string[] {
  const out: string[] = [];
  for (const m of t.matchAll(/\b(?:src|href)\s*=\s*["']([^"'#?]+)/g)) {
    if (m[1] !== undefined) out.push(m[1]);
  }
  if (ext === '.md') {
    for (const m of t.matchAll(/!\[[^\]]*\]\(\s*<?([^)\s>#?]+)/g)) {
      if (m[1] !== undefined) out.push(m[1]);
    }
  }
  return out.filter((r) => !/^(?:[a-z][a-z0-9+.-]*:|\/\/|\/)/i.test(r.trim())).map((r) => r.trim());
}

function listing(files: Files): string {
  if (files.size === 0) return '页面上还没有文件。';
  const paths = [...files.keys()].sort((x, y) =>
    x === PAGE_ENTRY ? -1 : y === PAGE_ENTRY ? 1 : x.localeCompare(y),
  );
  return `页面上的文件（入口 ${PAGE_ENTRY}）：\n${paths.map((p) => `- ${p}`).join('\n')}`;
}

/** 合法的 UTF-8 文字、没有 NUL：文字类的页面文件之后要按文字读、改。 */
function isText(b: Buffer): boolean {
  if (b.includes(0)) return false;
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(b);
    return true;
  } catch {
    // 解不出来就是不合法的 UTF-8，按“不是文字”回给模型
    return false;
  }
}

function size(n: number): string {
  return n < 1024 ? `${String(n)} B` : `${(n / 1024).toFixed(n < 10240 ? 1 : 0)} KB`;
}

function clip(t: string): string {
  return t.length > 300 ? `${t.slice(0, 200)}……${t.slice(-80)}` : t;
}

function ok(text: string): Promise<ToolResult> {
  return Promise.resolve({ text });
}

function err(text: string): Promise<ToolResult> {
  return Promise.resolve({ text, isError: true });
}
