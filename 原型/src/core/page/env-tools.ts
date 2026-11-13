// 标准学习环境的页面工具（W23，`docs/设计/会话/学习对话.md` §11.3）：读、整份写（或从工作区 / 只读区拷）、按原文改、删。
// 写法照 Claude Code 的 Read / Write / Edit。一次调用检查都过了才生效：内容按指纹存、正本记一行 page_change（版本 = 行号，
// 模型不用管），然后等开着这一页的浏览器应用这次改动、交回加载报错，写进结果。检查不过整次不生效，页面照旧。
// 统一学习环境（W25，试验中）：学习者眼前只有这份页面，对话也画在里面（对话流，src/shared/page-env.ts 的 pageFlow）。
// · 新建的内容文件默认接在对话流当前末尾（place）；学习对话直接写的每段话是 `对话/<行号>.md`，没改过时内容取正本里那条，
//   改它才另存成页面文件。
// · page_read 不给 path：列出他的页面现在从上到下有什么。
import { readFile, realpath, stat } from 'node:fs/promises';
import { isAbsolute, join, posix, sep } from 'node:path';
import { z } from 'zod';
import {
  checkPagePath,
  MAX_PAGE_FILE_BYTES,
  PAGE_ENTRY,
  PAGE_TOOLS,
  PAGE_SAY_DIR,
  PAGE_TYPES,
  flowShape,
  pageExt,
  pageFiles,
  pageFlow,
  sayLine,
  sayText,
} from '../../shared/page-env.ts';
import type { NumberedRecord } from '../../shared/records.ts';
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

const PLACE = z
  .boolean()
  .optional()
  .describe(
    'true = 把这份内容挪到他的页面当前末尾；false = 不接进对话流（已接的拿出来），由别的文件引用才显示；不给 = 新建的内容文件接在当前末尾，已有的位置不动',
  );

export function envTools(o: EnvToolDeps, loopId: string): ToolSpec[] {
  const records = (): Promise<NumberedRecord[]> => o.hub().records(loopId);
  const text = async (hash: string) => (await o.store.file(loopId, hash)).toString('utf8');
  /** 一个文字文件现在的原文：页面文件，或还照原样显示着的一段直接写的话；都不是返回 undefined。 */
  const current = async (
    recs: NumberedRecord[],
    files: Files,
    path: string,
  ): Promise<string | undefined> => {
    const f = files.get(path);
    return f !== undefined ? text(f.hash) : sayText(recs, path);
  };

  /**
   * 把算好的新内容记成一次改动；返回给模型的结果（已生效 + 接在哪 + 引用提醒 + 浏览器报错）。
   * place：true = 这些文件挪到对话流当前末尾；false = 不接进对话流（已接的拿出来）；不给 = 新建的、能显示的、还没有别的
   * 文件引用的接上，别的不动。
   */
  const commit = async (
    recs: NumberedRecord[],
    changes: { path: string; bytes: Buffer | null }[],
    opts: { compare?: boolean; place?: boolean; touch?: string[] },
    what: string,
  ): Promise<ToolResult> => {
    const before = pageFiles(recs);
    const files: { path: string; hash: string | null }[] = [];
    for (const c of changes) {
      if (c.bytes === null) {
        files.push({ path: c.path, hash: null });
        continue;
      }
      const hash = await o.store.putFile(loopId, c.bytes);
      if (before.get(c.path)?.hash !== hash) files.push({ path: c.path, hash });
    }
    // 改完之后页面上的文字文件（查引用用）
    const after = new Map(before);
    for (const f of files) {
      if (f.hash === null) after.delete(f.path);
      else after.set(f.path, { hash: f.hash, line: 0 });
    }
    const texts = new Map<string, string>();
    for (const [p, f] of after) {
      if (PAGE_TYPES[pageExt(p)]?.binary !== true) texts.set(p, await text(f.hash));
    }
    const mentioned = (path: string) => {
      const name = path.slice(path.lastIndexOf('/') + 1);
      return [...texts].some(([p, t]) => p !== path && stripComments(t).includes(name));
    };
    const inFlow = new Set(pageFlow(recs).flatMap((it) => (it.kind === 'file' ? [it.path] : [])));
    const placeable = (path: string) =>
      path !== PAGE_ENTRY && sayLine(path) === undefined && flowShape(path) !== undefined;
    const place: string[] = [];
    const unplace: string[] = [];
    const touched = new Set([
      ...files.flatMap((f) => (f.hash !== null ? [f.path] : [])),
      ...(opts.touch ?? []),
    ]);
    for (const path of touched) {
      if (!placeable(path)) continue;
      if (opts.place === true) place.push(path);
      else if (opts.place === false) {
        if (inFlow.has(path)) unplace.push(path);
      } else if (!before.has(path) && !mentioned(path)) place.push(path);
    }
    if (files.length === 0 && place.length === 0 && unplace.length === 0) {
      return err('内容和现在一样，没有改动。');
    }
    const compare = opts.compare === true;
    const line = await o.hub().record(loopId, {
      type: 'page_change',
      at: o.iso(),
      by: 'model',
      files,
      ...(compare ? { compare: true as const } : {}),
      ...(place.length > 0 ? { place } : {}),
      ...(unplace.length > 0 ? { unplace } : {}),
    });
    const notes: string[] = [];
    if (place.length > 0) {
      notes.push(`${place.join('、')} 接在他的页面当前末尾（他最后一句话和已有内容之后）。`);
    }
    if (unplace.length > 0) {
      notes.push(
        `${unplace.join('、')} 已从对话流里拿出来；要显示就在别的文件里引用它，或再给 place: true。`,
      );
    }
    if (opts.place === true) {
      const no = [...touched].filter((p) => !placeable(p));
      if (no.length > 0) {
        notes.push(
          `${no.join('、')} 接不进对话流（只有 .md、.html、.svg、图片能接）；由别的文件引用。`,
        );
      }
    }
    const shown = new Set([...inFlow, ...place]);
    for (const p of unplace) shown.delete(p);
    notes.push(...referenceNotes(after, texts, files, shown));
    if (compare && !files.some((f) => pageExt(f.path) === '.md' && f.hash !== null)) {
      notes.push('compare 只对 .md 文字起作用；别的形式要对比，在页面上自己摆出前后。');
    }
    const applied = await o.applies.wait(loopId, line);
    const browser =
      applied === undefined
        ? '学习者这会儿没开着这一页，浏览器里还没跑过；他打开时就是改后的样子。'
        : applied.errors.length > 0
          ? `学习者的浏览器里应用后报错（改动已生效，页面就是这样）：\n${applied.errors.map((e) => `- ${e}`).join('\n')}`
          : '学习者的页面已更新。';
    return ok([what, ...notes, browser].join('\n'));
  };

  const tools: ToolSpec[] = [
    {
      name: PAGE_TOOLS.read,
      description:
        '读学习者的页面。不给 path：列出他的页面现在从上到下有什么（他的话、你直接写的每段话 对话/<行号>.md、接在对话流里的内容文件，各在哪一行），和别的页面文件；给 path：那个文件现在的原文。',
      input: {
        path: z.string().optional().describe('页面文件的路径，如 内容/受力.md、对话/58.md'),
      },
      run: async (a) => {
        const recs = await records();
        const files = pageFiles(recs);
        const raw = typeof a.path === 'string' ? a.path : '';
        if (raw.trim() === '') return ok(listing(recs, files));
        const path = checkPagePath(raw);
        if (typeof path !== 'string') return err(path.error);
        const f = files.get(path);
        if (f !== undefined && PAGE_TYPES[pageExt(path)]?.binary === true) {
          const n = (await o.store.file(loopId, f.hash)).length;
          return ok(`${path} 是图片（${size(n)}），不能按文字读。`);
        }
        const cur = await current(recs, files, path);
        if (cur === undefined) return err(`页面上没有 ${path}。\n${listing(recs, files)}`);
        return ok(cur);
      },
    },
    {
      name: PAGE_TOOLS.write,
      description:
        '新建或整份换掉页面上的一个文件：给 content（全文），或给 from 把工作区 / 只读/ 里现成的文件拷上来（用脚本画的图、以前学习的页面文件，不用把内容再写一遍；图片只能这样放）。改一处用 page_edit，不用整份重写。新建的 .md、.html、.svg、图片默认接在他的页面当前末尾（他最后一句话之后）；已经被别的文件引用的、脚本和数据不接。只给 path 和 place：不改内容，只挪位置。',
      input: {
        path: z.string().describe('页面文件的路径，如 内容/受力.md、内容/图/斜面.svg'),
        content: z.string().optional().describe('文件全文'),
        from: z.string().optional().describe('从哪里拷：工作区里的相对路径，或 只读/… 下的路径'),
        compare: z
          .boolean()
          .optional()
          .describe('让学习者看到改前改后（.md：删掉的划线、新加的标出）；不给 = 只标出改了哪'),
        place: PLACE,
      },
      run: async (a) => {
        await o.assertOpen(loopId);
        const path = checkPagePath(typeof a.path === 'string' ? a.path : '');
        if (typeof path !== 'string') return err(path.error);
        const binary = PAGE_TYPES[pageExt(path)]?.binary === true;
        const hasContent = typeof a.content === 'string';
        const from = typeof a.from === 'string' && a.from.trim() !== '' ? a.from.trim() : undefined;
        const place = typeof a.place === 'boolean' ? a.place : undefined;
        const recs = await records();
        const before = pageFiles(recs);
        const say = sayLine(path);
        if (say !== undefined && !before.has(path) && sayText(recs, path) === undefined) {
          return err(
            `${PAGE_SAY_DIR}/ 下只有你直接写过的话（程序按行号起名），没有 ${path}；自己的内容放 内容/ 等别处。`,
          );
        }
        if (!hasContent && from === undefined) {
          // 只挪位置
          if (place === undefined)
            return err('content 和 from 给且只给一个（只挪位置就给 place）。');
          if (!before.has(path)) return err(`页面上没有 ${path}；要新建就给 content 或 from。`);
          return commit(
            recs,
            [],
            { place, touch: [path] },
            place ? `已把 ${path} 挪到当前末尾。` : `${path} 的内容没动。`,
          );
        }
        if (hasContent && from !== undefined) return err('content 和 from 给且只给一个。');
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
        const existed = before.has(path) || say !== undefined;
        return commit(
          recs,
          [{ path, bytes }],
          { compare: a.compare === true, ...(place !== undefined ? { place } : {}) },
          existed ? `已换掉 ${path}。` : `已新建 ${path}。`,
        );
      },
    },
    {
      name: PAGE_TOOLS.edit,
      description:
        '按原文改页面上的文件，像改代码文件一样：把 old_string 换成 new_string。old_string 照文件原文写，要在那个文件里唯一（不唯一就多带点上下文，或开 replace_all）。edits 里可以有几处（可跨文件），按顺序一起生效：有一处不通，整次都不生效。你直接写过的话也能这样改（对话/<行号>.md）。',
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
        place: PLACE,
      },
      run: async (a) => {
        await o.assertOpen(loopId);
        const recs = await records();
        const before = pageFiles(recs);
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
          cur ??= await current(recs, before, path);
          if (cur === undefined) return err(`${at}页面上没有 ${path}；新文件用 page_write。`);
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
          recs,
          changes,
          {
            compare: a.compare === true,
            ...(typeof a.place === 'boolean' ? { place: a.place } : {}),
          },
          `已改好 ${changes.map((c) => c.path).join('、')}。`,
        );
      },
    },
    {
      name: PAGE_TOOLS.remove,
      description: `删掉页面上的一个文件（${PAGE_ENTRY} 不能删）；删 对话/<行号>.md 就是那段直接写的话不再显示。只是暂时不想让学习者看到某份内容，用 page_write 给 place: false 拿出对话流就行，文件可以留着以后再用。`,
      input: { path: z.string().describe('页面文件的路径') },
      run: async (a) => {
        await o.assertOpen(loopId);
        const path = checkPagePath(typeof a.path === 'string' ? a.path : '');
        if (typeof path !== 'string') return err(path.error);
        if (path === PAGE_ENTRY) return err(`${PAGE_ENTRY} 是入口，不能删；要清空就改它。`);
        const recs = await records();
        if (!pageFiles(recs).has(path) && sayText(recs, path) === undefined) {
          return err(`页面上没有 ${path}。`);
        }
        return commit(recs, [{ path, bytes: null }], {}, `已删掉 ${path}。`);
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
 * 改完之后的提醒（不挡改动）：新放上的文件既没接在对话流里、也没有别的文件提到（学习者看不到）；改到的 HTML / Markdown 里
 * 引用了不存在的文件；删掉的文件还有别处在引用。按字面查（注释里的不算），只作提醒。
 */
function referenceNotes(
  files: Files,
  texts: Map<string, string>,
  changed: { path: string; hash: string | null }[],
  shown: Set<string>,
): string[] {
  const notes: string[] = [];
  const mentionedElsewhere = (path: string) => {
    const name = path.slice(path.lastIndexOf('/') + 1);
    return [...texts].some(([p, t]) => p !== path && stripComments(t).includes(name));
  };
  for (const c of changed) {
    if (c.path === PAGE_ENTRY || sayLine(c.path) !== undefined) continue;
    if (c.hash === null) {
      if (mentionedElsewhere(c.path)) notes.push(`还有文件提到 ${c.path}，那里会找不到它。`);
      continue;
    }
    if (pageExt(c.path) === '.css' && c.path === 'style.css') continue;
    if (!shown.has(c.path) && !mentionedElsewhere(c.path)) {
      notes.push(
        flowShape(c.path) !== undefined
          ? `${c.path} 没接在对话流里，也还没有别的文件提到它，学习者看不到；要显示就给 place: true，或在别的已显示的文件里引用它。`
          : `还没有别的文件提到 ${c.path}，页面用不到它；在用它的文件里引用它。`,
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

/** 去掉 HTML 注释（起始工程的注释里有示例路径，不是真引用）。 */
function stripComments(t: string): string {
  return t.replace(/<!--[\s\S]*?-->/g, '');
}

/** 文件里写的相对引用（src / href，Markdown 的图片）；注释里的、外链、锚点、data:、底座的 /page-lib 不算。 */
function refsOf(raw: string, ext: string): string[] {
  const t = stripComments(raw);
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

/** 他的页面现在从上到下有什么（对话流），和别的页面文件。 */
function listing(recs: NumberedRecord[], files: Files): string {
  const flow = pageFlow(recs);
  const head = (t: string) => {
    const one = t.replace(/\s+/g, ' ').trim();
    return one.length > 40 ? `${one.slice(0, 40)}…` : one;
  };
  const lines = flow.map((it) => {
    switch (it.kind) {
      case 'learner':
        return `- L${String(it.line)} 学习者${it.op !== undefined ? `（在「${it.op}」上）` : ''}：「${head(it.text)}」`;
      case 'say':
        return `- L${String(it.line)} ${it.path}（你直接写的话${it.file ? '，改过' : ''}）：「${head(it.text)}」`;
      case 'file':
        return `- L${String(it.line)} ${it.path}`;
    }
  });
  const inFlow = new Set(flow.flatMap((it) => (it.kind === 'learner' ? [] : [it.path])));
  const rest = [...files.keys()]
    .filter((p) => !inFlow.has(p))
    .sort((x, y) => (x === PAGE_ENTRY ? -1 : y === PAGE_ENTRY ? 1 : x.localeCompare(y)));
  return [
    lines.length > 0
      ? `他的页面上的对话流，从上到下（L = 行号）：\n${lines.join('\n')}`
      : '他的页面上的对话流还是空的。',
    `别的页面文件（入口 ${PAGE_ENTRY}；${PAGE_ENTRY} 里直接写的内容、被别的文件引用的内容按各自的位置显示；${PAGE_ENTRY} 里给 <studium-flow> 写了 from / to 时，对话流只画范围里的行号）：\n${rest.map((p) => `- ${p}`).join('\n')}`,
  ].join('\n\n');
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
