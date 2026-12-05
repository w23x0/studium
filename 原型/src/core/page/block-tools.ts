// 块页面的工具（11-26，`原型/块页面.md` §3–§4）：page（定向操作：动作 + 目标 + 内容）与 page_read（读大纲、
// 某块全文、某块旧版）。一次 page 调用里的几条操作按顺序在页面的副本上预演，有一条不通整次都不生效；都通了才把解析好的
// 操作记成一行 page_ops（内容按指纹存），等开着页面的浏览器画好、交回报错，写进结果。名字不变、版本由程序数。
import { readFile, realpath, stat } from 'node:fs/promises';
import { isAbsolute, join, posix, sep } from 'node:path';
import { z } from 'zod';
import {
  applyOp,
  BLOCK_TOOLS,
  checkPagePath,
  childrenOf,
  isLearnerId,
  MAX_PAGE_FILE_BYTES,
  onPage,
  PAGE_ROOT_NAME,
  PAGE_TYPES,
  pageExt,
  pageState,
  within,
  type Block,
  type BlockContent,
  type PageState,
} from '../../shared/page-blocks.ts';
import type { NumberedRecord, PageOp, PagePos } from '../../shared/records.ts';
import type { Hub } from '../hub.ts';
import type { ToolResult, ToolSpec } from '../model/port.ts';
import type { PageApplies } from './applies.ts';
import type { PageStore } from './store.ts';

export interface BlockToolDeps {
  hub: () => Hub;
  store: PageStore;
  applies: PageApplies;
  iso: () => string;
  /** 这次学习还开着；不是就抛错（工具结果里写原因）。 */
  assertOpen: (loopId: string) => Promise<void>;
  /** 学习对话的工作区（from 的相对路径从这里起）。 */
  workdir: (loopId: string) => string;
  /** from 能拷的范围（沙盒根、记忆、本项目资料的正文目录）。 */
  fromRoots: (loopId: string) => Promise<string[]>;
}

const KIND_LABEL: Record<Block['kind'], string> = {
  md: '文字',
  html: 'HTML',
  image: '图',
  group: '组',
  learner: '学习者的话',
};

const OP = z.object({
  op: z
    .enum(['insert', 'replace', 'edit', 'move', 'remove', 'split', 'merge', 'set', 'asset'])
    .describe(
      'insert 新增 · replace 整块改写（要带 version）· edit 按原文局部改 · move 挪动（也用来取回拿掉的块）· remove 拿掉（可取回）· split 拆开 · merge 合并 · set 设置组的标题 / 收起 / 并排 · asset 放辅助文件',
    ),
  id: z
    .string()
    .optional()
    .describe(
      '目标块的名字。insert 时是新块的名字（自己起，几个字说清是什么，如 阶跃定义；不给由程序起）；merge 时是并进去的那一块',
    ),
  after: z.string().optional().describe('放在哪一块后面（insert / move）'),
  before: z.string().optional().describe('放在哪一块前面（insert / move）'),
  into: z
    .string()
    .optional()
    .describe(`放进哪个组的最后（insert / move）；${PAGE_ROOT_NAME} = 页面本身的最后`),
  version: z.number().int().optional().describe('replace：你读到的那一版的版本号，对不上就拒绝'),
  kind: z
    .enum(['md', 'html', 'image', 'group'])
    .optional()
    .describe(
      'insert：md 文字与公式（默认）· html 可运行的片段 · image 图（SVG 写在 content，PNG 等用 from）· group 组；replace 时给就改形状',
    ),
  title: z.string().optional().describe('组的标题（insert group / set；set 给空串去掉标题）'),
  collapsed: z.boolean().optional().describe('组收起（insert group / set）'),
  layout: z
    .enum(['column', 'row'])
    .optional()
    .describe('组里的块上下排（column，默认）还是并排（row）'),
  ids: z
    .array(z.string())
    .optional()
    .describe(
      'insert group：把这些块按顺序收进新组（不写位置时组放在第一块原来的位置）；merge：要并进 id 的块',
    ),
  at_text: z.string().optional().describe('split：新的一块从这段原文开始（在块里要唯一）'),
  new_id: z.string().optional().describe('split：拆出来那一块的名字'),
  edits: z
    .array(
      z.object({
        old: z.string().describe('块里要换掉的原文，照原样，要唯一'),
        new: z.string().describe('换成什么；空 = 删掉这段'),
        all: z.boolean().optional().describe('所有出现处都换'),
      }),
    )
    .optional()
    .describe('edit：几处替换，按顺序'),
  path: z.string().optional().describe('asset：辅助文件的路径，如 内容/图.js、style.css'),
  delete: z.boolean().optional().describe('asset：删掉这个辅助文件'),
  from: z
    .string()
    .optional()
    .describe(
      'insert / replace / asset：从工作区或 只读/ 拷现成的文件当内容（脚本画的图、PNG 只能这样放）',
    ),
  content: z.string().optional().describe('insert / replace / asset：内容全文（写在最后）'),
});

type OpIn = z.infer<typeof OP>;

export function blockTools(o: BlockToolDeps, loopId: string): ToolSpec[] {
  const records = (): Promise<NumberedRecord[]> => o.hub().records(loopId);
  const read = async (c: BlockContent): Promise<string | undefined> =>
    c.text ??
    (c.hash !== undefined ? (await o.store.file(loopId, c.hash)).toString('utf8') : undefined);
  /** 一块现在的文字（学习者的话没整理过就是原话；图片返回 undefined）。 */
  const textOf = async (b: Block): Promise<string | undefined> => {
    if (b.kind === 'group') return undefined;
    if (b.kind === 'image' && b.content.ext !== '.svg') return undefined;
    const t = await read(b.content);
    return t ?? b.learner?.original;
  };
  const put = (t: string) => o.store.putFile(loopId, Buffer.from(t, 'utf8'));

  /** 一条操作 → 解析好的几条记录操作；不通返回错误句。 */
  const resolve = async (
    w: PageState,
    a: OpIn,
    fresh: () => string,
  ): Promise<{ ops: PageOp[]; note: () => string } | string> => {
    const normId = (s: string): string => s.trim().replace(/\s+/g, '-');
    const need = (id: string | undefined, what = 'id'): Block | string => {
      if (id === undefined || id.trim() === '') return `要写 ${what}`;
      const b = w.blocks.get(id.trim()) ?? w.blocks.get(normId(id));
      if (b === undefined) return `页面上没有叫 ${id} 的块（page_read 看大纲）`;
      return b;
    };
    const where = (pos: PagePos): string => {
      if (pos.after !== null) return `在 ${pos.after} 之后`;
      return pos.parent === '' ? '在页面最前' : `在组 ${pos.parent} 的最前`;
    };
    const position = (
      allowDefault: boolean,
      self?: string,
    ): PagePos | 'cursor' | { error: string } => {
      const given = [a.after, a.before, a.into].filter((x) => x !== undefined && x.trim() !== '');
      if (given.length > 1) return { error: 'after、before、into 只能给一个' };
      if (given.length === 0)
        return allowDefault ? 'cursor' : { error: '要写 after、before 或 into' };
      if (a.into !== undefined && a.into.trim() !== '') {
        const rawG = a.into.trim();
        if (rawG === PAGE_ROOT_NAME)
          return { parent: '', after: w.root.filter((x) => x !== self).at(-1) ?? null };
        const b = w.blocks.get(rawG) ?? w.blocks.get(normId(rawG));
        const g = b?.id ?? rawG;
        if (b?.kind !== 'group')
          return { error: `${rawG} 不是组；into 只能写组的名字或 ${PAGE_ROOT_NAME}` };
        if (!onPage(w, g)) return { error: `组 ${g} 现在不在页面上` };
        if (self !== undefined && within(w, g, self)) return { error: '不能挪进它自己里面' };
        return { parent: g, after: b.children.filter((x) => x !== self).at(-1) ?? null };
      }
      const rawRef = (a.after ?? a.before ?? '').trim();
      const r = w.blocks.get(rawRef) ?? w.blocks.get(normId(rawRef));
      const ref = r?.id ?? rawRef;
      if (ref === self) return { error: 'after / before 不能是它自己' };
      if (r === undefined) return { error: `页面上没有叫 ${rawRef} 的块` };
      if (!onPage(w, ref)) return { error: `${ref} 现在不在页面上（拿掉了）` };
      if (self !== undefined && within(w, r.parent, self)) return { error: '不能挪进它自己里面' };
      if (a.after !== undefined && a.after.trim() !== '') return { parent: r.parent, after: ref };
      const list = childrenOf(w, r.parent).filter((x) => x !== self);
      return { parent: r.parent, after: list[list.indexOf(ref) - 1] ?? null };
    };
    const newName = (raw: string | undefined): string => {
      if (raw === undefined || raw.trim() === '') return fresh();
      const id = normId(raw);
      if (id.length > 40) throw new OpError('名字太长，几个字就好');
      if (/[/\\<>"'`]/.test(id)) throw new OpError(`名字里不要有斜杠、引号或尖括号：${id}`);
      if (isLearnerId(id)) throw new OpError('L<数字> 是学习者的话的名字，换一个');
      if (id === PAGE_ROOT_NAME) throw new OpError(`${PAGE_ROOT_NAME} 指页面本身，换一个名字`);
      if (w.blocks.has(id)) throw new OpError(`已经有叫 ${id} 的块了（拿掉的也算），换一个名字`);
      return id;
    };
    /** content / from 二选一，读成字节与扩展名。 */
    const body = async (
      kind: 'md' | 'html' | 'image',
    ): Promise<{ bytes: Buffer; ext?: string } | string> => {
      const has = typeof a.content === 'string';
      const from = a.from?.trim();
      if (has && from !== undefined && from !== '') return 'content 和 from 只给一个';
      if (!has && (from === undefined || from === '')) return '要写 content（或 from）';
      if (from !== undefined && from !== '') {
        const got = await readFrom(o, loopId, from);
        if (typeof got === 'string') return got;
        const ext = pageExt(from);
        if (kind === 'image') {
          if (PAGE_TYPES[ext]?.binary !== true && ext !== '.svg')
            return `${from} 不是图片（.svg .png .jpg .gif .webp）`;
          return { bytes: got, ext };
        }
        if (!isText(got)) return `${from} 不是文字文件`;
        return { bytes: got };
      }
      const t = a.content ?? '';
      if (t.trim() === '') return 'content 是空的；要拿掉块用 remove';
      if (kind === 'image') {
        if (!/^\s*(?:<\?xml[^>]*>\s*)?<svg\b/i.test(t))
          return 'image 的 content 只能是 SVG；PNG 等用 from';
        // 当图片显示的 SVG 没有 xmlns 浏览器不认：补上
        const svg = /<svg\b[^>]*\bxmlns\s*=/i.test(t)
          ? t
          : t.replace(/<svg\b/i, '<svg xmlns="http://www.w3.org/2000/svg"');
        return { bytes: Buffer.from(svg, 'utf8'), ext: '.svg' };
      }
      return { bytes: Buffer.from(t, 'utf8') };
    };
    const kindOf = (): 'md' | 'html' | 'image' | 'group' | undefined => {
      if (a.kind !== undefined) return a.kind;
      const ext = a.from !== undefined ? pageExt(a.from) : '';
      if (ext === '.html') return 'html';
      if (ext === '.svg' || PAGE_TYPES[ext]?.binary === true) return 'image';
      return undefined;
    };

    switch (a.op) {
      case 'insert': {
        const kind = kindOf() ?? 'md';
        const id = newName(a.id);
        if (kind === 'group') {
          const wrap: string[] = [];
          for (const rawX of a.ids ?? []) {
            if (rawX.trim() === '') continue;
            const b = need(rawX, 'ids 里的块');
            if (typeof b === 'string') return b;
            if (!onPage(w, b.id)) return `${b.id} 现在不在页面上`;
            if (!wrap.includes(b.id)) wrap.push(b.id);
          }
          let pos = position(true);
          if (typeof pos === 'object' && 'error' in pos) return pos.error;
          let follow = false;
          if (pos === 'cursor') {
            const first = wrap[0] !== undefined ? w.blocks.get(wrap[0]) : undefined;
            if (first !== undefined) {
              const list = childrenOf(w, first.parent);
              pos = { parent: first.parent, after: list[list.indexOf(first.id) - 1] ?? null };
            } else {
              pos = { parent: w.cursor.parent, after: w.cursor.after };
              follow = true;
            }
          }
          const p = pos;
          const ops: PageOp[] = [
            {
              op: 'insert',
              id,
              kind: 'group',
              ...p,
              ...(a.title !== undefined && a.title.trim() !== '' ? { title: a.title.trim() } : {}),
              ...(a.collapsed === true ? { collapsed: true as const } : {}),
              ...(a.layout === 'row' ? { layout: 'row' as const } : {}),
              ...(follow ? { follow: true as const } : {}),
            },
          ];
          let prev: string | null = null;
          for (const x of wrap) {
            if (x === p.after) {
              // 组插在它后面又要收它：组改插在它前面
              const list = childrenOf(w, p.parent);
              const first = ops[0];
              if (first?.op === 'insert') first.after = list[list.indexOf(x) - 1] ?? null;
            }
            ops.push({ op: 'move', id: x, parent: id, after: prev });
            prev = x;
          }
          return {
            ops,
            note: () =>
              `新增组 ${id}${wrap.length > 0 ? `，收进 ${wrap.join('、')}` : ''}：${where(p)}${a.collapsed === true ? '（收起）' : ''}`,
          };
        }
        const pos = position(true);
        if (typeof pos === 'object' && 'error' in pos) return pos.error;
        const got = await body(kind);
        if (typeof got === 'string') return got;
        if (got.bytes.length > MAX_PAGE_FILE_BYTES) return `内容太大（${size(got.bytes.length)}）`;
        const hash = await o.store.putFile(loopId, got.bytes);
        const p: PagePos =
          pos === 'cursor' ? { parent: w.cursor.parent, after: w.cursor.after } : pos;
        return {
          ops: [
            {
              op: 'insert',
              id,
              kind,
              hash,
              ...(got.ext !== undefined ? { ext: got.ext } : {}),
              ...p,
              ...(pos === 'cursor' ? { follow: true as const } : {}),
            },
          ],
          note: () => `新增 ${id}（${KIND_LABEL[kind]}，第 1 版）：${where(p)}`,
        };
      }
      case 'replace': {
        const b = need(a.id);
        if (typeof b === 'string') return b;
        if (b.kind === 'group') return `${b.id} 是组，没有内容；改标题用 set`;
        if (a.version === undefined)
          return `replace 要带 version（${b.id} 现在是第 ${String(b.version)} 版）`;
        if (a.version !== b.version)
          return `${b.id} 现在是第 ${String(b.version)} 版，不是你写的第 ${String(a.version)} 版：先 page_read 读现在的样子再改`;
        const kind = b.kind === 'learner' ? 'md' : (a.kind ?? b.kind);
        if (kind === 'group') return '不能把块改成组；新建组再把它收进去';
        const got = await body(kind);
        if (typeof got === 'string') return got;
        if (got.bytes.length > MAX_PAGE_FILE_BYTES) return `内容太大（${size(got.bytes.length)}）`;
        const hash = await o.store.putFile(loopId, got.bytes);
        return {
          ops: [
            {
              op: 'content',
              id: b.id,
              hash,
              ...(got.ext !== undefined ? { ext: got.ext } : {}),
              ...(b.kind !== 'learner' && kind !== b.kind ? { kind } : {}),
            },
          ],
          note: () => `改写 ${b.id} → 第 ${String(w.blocks.get(b.id)?.version ?? 0)} 版`,
        };
      }
      case 'edit': {
        const b = need(a.id);
        if (typeof b === 'string') return b;
        let cur = await textOf(b);
        if (cur === undefined) return `${b.id} 不是文字（${KIND_LABEL[b.kind]}），不能按原文改`;
        const edits = a.edits ?? [];
        if (edits.length === 0) return '要写 edits';
        for (const [i, e] of edits.entries()) {
          const at = edits.length > 1 ? `第 ${String(i + 1)} 处：` : '';
          if (e.old === '') return `${at}old 不能是空的`;
          if (e.old === e.new) return `${at}old 和 new 一样`;
          const n = cur.split(e.old).length - 1;
          if (n === 0) return `${at}${b.id} 里没找到这段原文：\n${clip(e.old)}`;
          if (n > 1 && e.all !== true)
            return `${at}${b.id} 里有 ${String(n)} 处这段原文：多带点上下文让它唯一，或写 all: true`;
          cur = cur.split(e.old).join(e.new);
        }
        if (cur.trim() === '') return `改完 ${b.id} 是空的；要拿掉块用 remove`;
        const hash = await put(cur);
        return {
          ops: [
            {
              op: 'content',
              id: b.id,
              hash,
              ...(b.content.ext !== undefined ? { ext: b.content.ext } : {}),
            },
          ],
          note: () => `改了 ${b.id} → 第 ${String(w.blocks.get(b.id)?.version ?? 0)} 版`,
        };
      }
      case 'move': {
        const b = need(a.id);
        if (typeof b === 'string') return b;
        const pos = position(false, b.id);
        if (pos === 'cursor') return '要写 after、before 或 into';
        if ('error' in pos) return pos.error;
        const back = b.removed === true;
        return {
          ops: [{ op: 'move', id: b.id, ...pos }],
          note: () => `${back ? '取回' : '挪了'} ${b.id}：${where(pos)}`,
        };
      }
      case 'remove': {
        const b = need(a.id);
        if (typeof b === 'string') return b;
        if (!onPage(w, b.id)) return `${b.id} 已经不在页面上了`;
        return {
          ops: [{ op: 'remove', id: b.id }],
          note: () =>
            `拿掉了 ${b.id}${b.kind === 'group' ? '（连同组里的块）' : ''}；用 move 可取回`,
        };
      }
      case 'split': {
        const b = need(a.id);
        if (typeof b === 'string') return b;
        if (b.kind !== 'md' && b.kind !== 'learner') return '只有文字块和学习者的话能拆';
        const cur = await textOf(b);
        if (cur === undefined) return `${b.id} 没有文字`;
        const at = a.at_text ?? '';
        if (at === '') return '要写 at_text：新的一块从哪段原文开始';
        const n = cur.split(at).length - 1;
        if (n === 0) return `${b.id} 里没找到 at_text：\n${clip(at)}`;
        if (n > 1) return `${b.id} 里有 ${String(n)} 处 at_text，多带点让它唯一`;
        const i = cur.indexOf(at);
        const head = cur.slice(0, i).trimEnd();
        const tail = cur.slice(i).trimStart();
        if (head === '' || tail === '') return '拆开后有一边是空的';
        const nid =
          a.new_id !== undefined && a.new_id.trim() !== ''
            ? newName(a.new_id)
            : uniqueName(w, `${b.id}-2`);
        const [h1, h2] = await Promise.all([put(head), put(tail)]);
        return {
          ops: [
            { op: 'content', id: b.id, hash: h1 },
            {
              op: 'insert',
              id: nid,
              kind: b.kind === 'learner' ? 'learner' : 'md',
              hash: h2,
              parent: b.parent,
              after: b.id,
              from: b.id,
            },
          ],
          note: () =>
            `拆开 ${b.id}（→ 第 ${String(w.blocks.get(b.id)?.version ?? 0)} 版）：后半成了 ${nid}（第 1 版），在 ${b.id} 之后`,
        };
      }
      case 'merge': {
        const b = need(a.id);
        if (typeof b === 'string') return b;
        const want = b.kind === 'learner' ? 'learner' : 'md';
        if (b.kind !== 'md' && b.kind !== 'learner') return '只有文字块（或学习者的话之间）能合并';
        const others: string[] = [];
        const parts = [await textOf(b)];
        for (const rawX of a.ids ?? []) {
          if (rawX.trim() === '') continue;
          const ob = need(rawX, 'ids 里的块');
          if (typeof ob === 'string') return ob;
          if (ob.id === b.id || others.includes(ob.id)) continue;
          if (!onPage(w, ob.id)) return `${ob.id} 现在不在页面上`;
          if ((ob.kind === 'learner' ? 'learner' : ob.kind) !== want)
            return `${ob.id} 和 ${b.id} 不是同一种（${KIND_LABEL[ob.kind]} / ${KIND_LABEL[b.kind]}），不能合并`;
          others.push(ob.id);
          parts.push(await textOf(ob));
        }
        if (others.length === 0) return 'merge 要写 ids：并进 id 的块';
        const hash = await put(parts.filter((t) => t !== undefined).join('\n\n'));
        return {
          ops: [
            { op: 'content', id: b.id, hash },
            ...others.map((x): PageOp => ({ op: 'remove', id: x, into: b.id })),
          ],
          note: () =>
            `把 ${others.join('、')} 并进 ${b.id} → 第 ${String(w.blocks.get(b.id)?.version ?? 0)} 版`,
        };
      }
      case 'set': {
        const b = need(a.id);
        if (typeof b === 'string') return b;
        if (b.kind !== 'group') return 'set 只对组（标题、收起、并排）';
        if (a.title === undefined && a.collapsed === undefined && a.layout === undefined)
          return 'set 要写 title、collapsed 或 layout';
        const said = [
          ...(a.title !== undefined
            ? [a.title.trim() === '' ? '去掉标题' : `标题「${a.title.trim()}」`]
            : []),
          ...(a.collapsed !== undefined ? [a.collapsed ? '收起' : '展开'] : []),
          ...(a.layout !== undefined ? [a.layout === 'row' ? '并排' : '上下排'] : []),
        ];
        return {
          ops: [
            {
              op: 'set',
              id: b.id,
              ...(a.title !== undefined ? { title: a.title.trim() } : {}),
              ...(a.collapsed !== undefined ? { collapsed: a.collapsed } : {}),
              ...(a.layout !== undefined ? { layout: a.layout } : {}),
            },
          ],
          note: () => `组 ${b.id}：${said.join('，')}`,
        };
      }
      case 'asset': {
        const raw = a.path ?? '';
        const path = checkPagePath(raw);
        if (typeof path !== 'string') return path.error;
        if (path === 'index.html') return 'index.html 是底座，不能写';
        if (a.delete === true) {
          if (!w.assets.has(path)) return `没有辅助文件 ${path}`;
          return { ops: [{ op: 'asset', path, hash: null }], note: () => `删了辅助文件 ${path}` };
        }
        const binary = PAGE_TYPES[pageExt(path)]?.binary === true;
        let bytes: Buffer;
        if (a.from !== undefined && a.from.trim() !== '') {
          if (typeof a.content === 'string') return 'content 和 from 只给一个';
          const got = await readFrom(o, loopId, a.from.trim());
          if (typeof got === 'string') return got;
          if (!binary && !isText(got)) return `${a.from} 不是文字文件`;
          bytes = got;
        } else {
          if (binary) return `${path} 是图片，用 from 拷来`;
          if (typeof a.content !== 'string' || a.content.trim() === '')
            return '要写 content（或 from）';
          bytes = Buffer.from(a.content, 'utf8');
        }
        if (bytes.length > MAX_PAGE_FILE_BYTES) return `文件太大（${size(bytes.length)}）`;
        const hash = await o.store.putFile(loopId, bytes);
        return { ops: [{ op: 'asset', path, hash }], note: () => `写了辅助文件 ${path}` };
      }
    }
  };

  /** 页面大纲：各块名字、种类、版本、开头几个字；拿掉的、辅助文件；这一轮默认接在哪。 */
  const outline = async (s: PageState): Promise<string> => {
    const lines: string[] = [];
    const head = async (b: Block): Promise<string> => {
      if (b.kind === 'group') return b.title !== undefined ? `「${b.title}」` : '';
      if (b.kind === 'image') return '';
      let t = (await textOf(b)) ?? '';
      if (b.kind === 'html')
        t = t.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>|<[^>]+>/gi, ' ');
      return `：「${short(t)}」`;
    };
    const walk = async (ids: string[], depth: number) => {
      for (const id of ids) {
        const b = s.blocks.get(id);
        if (b === undefined || b.removed === true) continue;
        const flags = [
          ...(b.collapsed === true ? ['收起'] : []),
          ...(b.layout === 'row' ? ['并排'] : []),
          ...(b.kind === 'learner' && (b.content.hash !== undefined || b.content.text !== undefined)
            ? ['显示整理过的']
            : []),
        ];
        let l = `${'  '.repeat(depth)}- ${id} ${KIND_LABEL[b.kind]}${b.kind === 'group' ? '' : ` 第${String(b.version)}版`}${flags.length > 0 ? `［${flags.join('，')}］` : ''}${await head(b)}`;
        if (s.cursor.parent === b.parent && s.cursor.after === id)
          l += ' ← 这一轮没写位置的接在这里';
        lines.push(l);
        if (b.kind === 'group') await walk(b.children, depth + 1);
      }
    };
    if (s.cursor.after === null)
      lines.push(
        `（这一轮没写位置的接在${s.cursor.parent === '' ? '页面' : `组 ${s.cursor.parent} 的`}最前）`,
      );
    await walk(s.root, 0);
    if (lines.length === 0) lines.push('（页面是空的）');
    const removed = [...s.blocks.values()].filter((b) => b.removed === true);
    const out = ['页面从上到下：', ...lines];
    if (removed.length > 0) {
      out.push(
        '',
        '拿掉的（move 可取回）：',
        ...removed.map(
          (b) =>
            `- ${b.id} ${KIND_LABEL[b.kind]} 第${String(b.version)}版${b.into !== undefined ? `（并进了 ${b.into}）` : ''}`,
        ),
      );
    }
    if (s.assets.size > 0) out.push('', `辅助文件：${[...s.assets.keys()].join('、')}`);
    return out.join('\n');
  };

  const tools: ToolSpec[] = [
    {
      name: BLOCK_TOOLS.read,
      description:
        '读学习者的页面。不给 id：页面大纲（各块的名字、种类、版本、开头几个字，组里的缩进；拿掉的块；辅助文件；这一轮没写位置的接在哪）。给 id：那一块的全文（学习者的话给原话和页面上显示的样子）；再给 version 读那一版。',
      input: {
        id: z.string().optional().describe('块的名字'),
        version: z.number().int().optional().describe('读哪一版；不给 = 现在的'),
      },
      run: async (a) => {
        const s = pageState(await records());
        const rawId = typeof a.id === 'string' ? a.id.trim() : '';
        if (rawId === '') return ok(await outline(s));
        const b = s.blocks.get(rawId) ?? s.blocks.get(rawId.replace(/\s+/g, '-'));
        const id = b?.id ?? rawId;
        if (b === undefined) return err(`页面上没有叫 ${rawId} 的块。\n${await outline(s)}`);
        const meta = [
          `${id} ${KIND_LABEL[b.kind]} 现在第 ${String(b.version)} 版`,
          b.removed === true
            ? `不在页面上（拿掉了${b.into !== undefined ? `，并进了 ${b.into}` : ''}）`
            : `在${b.parent === '' ? '页面' : `组 ${b.parent}`}里`,
          ...(b.from !== undefined ? [`从 ${b.from} 拆出来`] : []),
        ].join('；');
        if (b.kind === 'group') {
          return ok(
            `${meta}\n标题：${b.title ?? '（没有）'}${b.collapsed === true ? '；收起' : ''}${b.layout === 'row' ? '；并排' : ''}\n里面：${b.children.join('、') || '（空的）'}`,
          );
        }
        const want = typeof a.version === 'number' ? a.version : b.version;
        const v = b.versions[want - 1];
        if (v === undefined) return err(`${id} 只有第 1 到 ${String(b.version)} 版`);
        if (b.kind === 'learner' && b.learner !== undefined) {
          const shown = await read(v);
          return ok(
            `${meta}\n学习者原话（第 ${String(b.learner.line)} 行）：\n${b.learner.original}${shown !== undefined ? `\n\n页面上显示的（第 ${String(want)} 版，整理过）：\n${shown}` : ''}`,
          );
        }
        if (b.kind === 'image' && v.ext !== '.svg') {
          const n = v.hash !== undefined ? (await o.store.file(loopId, v.hash)).length : 0;
          return ok(
            `${meta}\n第 ${String(want)} 版是图片（${v.ext ?? ''}，${size(n)}），不能按文字读。`,
          );
        }
        return ok(`${meta}\n第 ${String(want)} 版全文：\n${(await read(v)) ?? ''}`);
      },
    },
    {
      name: BLOCK_TOOLS.page,
      description:
        '改学习者的页面：给学习者看的东西都经这里放上页面。ops 里每条是一个动作 + 目标 + 内容，按顺序一起生效（有一条不通，整次都不生效，页面照旧）。新增的块不写位置就接在这一轮写到的地方（学习者这句话后面，一块接一块）。结果里写各块落在哪、新版本号、浏览器显示成功没有。',
      input: {
        ops: z.array(OP).min(1).describe('页面操作，按顺序'),
        compare: z
          .boolean()
          .optional()
          .describe('让学习者连删掉的也看到（文字块：删掉的划线）；不给 = 只标出新的、改过的段'),
      },
      run: async (args) => {
        await o.assertOpen(loopId);
        const parsed = z.array(OP).safeParse(args.ops);
        if (!parsed.success) return err(`ops 的格式不对：${parsed.error.message}`);
        const recs = await records();
        const w = structuredClone(pageState(recs));
        let n = w.blocks.size;
        const fresh = () => uniqueName(w, `块${String(++n)}`);
        const ops: PageOp[] = [];
        const notes: (() => string)[] = [];
        for (const [i, a] of parsed.data.entries()) {
          let r: Awaited<ReturnType<typeof resolve>>;
          try {
            r = await resolve(w, a, fresh);
          } catch (e) {
            if (!(e instanceof OpError)) throw e;
            r = e.message;
          }
          if (typeof r === 'string') {
            return err(
              `第 ${String(i + 1)} 条（${a.op}${a.id !== undefined ? ` ${a.id}` : ''}）不通：${r}\n整次没有生效，页面照旧。${i > 0 ? '前面几条也没有生效，改好后整次重发。' : ''}`,
            );
          }
          for (const op of r.ops) {
            applyOp(w, op, Number.MAX_SAFE_INTEGER);
            ops.push(op);
          }
          notes.push(r.note);
        }
        const done = notes.map((f) => f());
        const warn = await referenceNotes(w, ops, read);
        const line = await o.hub().record(loopId, {
          type: 'page_ops',
          at: o.iso(),
          by: 'model',
          ops,
          ...(args.compare === true ? { compare: true as const } : {}),
        });
        const applied = await o.applies.wait(loopId, line);
        const browser =
          'timeout' in applied
            ? `${applied.timeout === 'received' ? `等了 ${String(applied.waitMs / 1000)} 秒没收到浏览器确认` : `浏览器收到了，但 ${String(applied.waitMs / 1000)} 秒内没交回显示结果`}；改动已生效，显示没确认（不代表学习者不在看；后来报错会在下一轮告诉你）。`
            : applied.errors.length > 0
              ? `学习者的浏览器里显示后报错（改动已生效）：\n${applied.errors.map((e) => `- ${e}`).join('\n')}`
              : '学习者的页面已显示。';
        return ok([...done, ...warn, browser].join('\n'));
      },
    },
  ];
  // 同一次学习的页面工具一个一个跑：读现状 → 预演 → 记一行之间不能插进另一次改动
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

class OpError extends Error {}

function uniqueName(s: PageState, base: string): string {
  if (!s.blocks.has(base)) return base;
  for (let i = 2; ; i++) {
    const n = `${base}-${String(i)}`;
    if (!s.blocks.has(n)) return n;
  }
}

/** 改到的 HTML 块里引用了页面上没有的辅助文件：提醒（不挡改动）。 */
async function referenceNotes(
  s: PageState,
  ops: PageOp[],
  read: (c: BlockContent) => Promise<string | undefined>,
): Promise<string[]> {
  const out: string[] = [];
  const touched = new Set(
    ops.flatMap((o) => (o.op === 'insert' || o.op === 'content' ? [o.id] : [])),
  );
  for (const id of touched) {
    const b = s.blocks.get(id);
    if (b?.kind !== 'html') continue;
    const t = ((await read(b.content)) ?? '').replace(/<!--[\s\S]*?-->/g, '');
    const missing = new Set<string>();
    for (const m of t.matchAll(/\b(?:src|href)\s*=\s*["']([^"'#?]+)/g)) {
      const ref = (m[1] ?? '').trim();
      if (ref === '' || /^(?:[a-z][a-z0-9+.-]*:|\/\/|\/|#)/i.test(ref)) continue;
      const p = posix.normalize(ref.replace(/^\.\//, ''));
      if (!s.assets.has(p)) missing.add(p);
    }
    for (const m of missing) out.push(`${id} 引用的 ${m} 页面上还没有（用 asset 放上）。`);
  }
  return out;
}

/** from：工作区里的相对路径或 只读/… 路径（也认绝对路径）；解开链接后要在能拷的范围里。 */
async function readFrom(o: BlockToolDeps, loopId: string, from: string): Promise<Buffer | string> {
  const raw = isAbsolute(from) ? from : join(o.workdir(loopId), from);
  let real: string;
  try {
    real = await realpath(raw);
  } catch {
    return `找不到 ${from}（相对路径从工作区起，只读区写 只读/…）`;
  }
  const roots = await Promise.all(
    (await o.fromRoots(loopId)).map((r) => realpath(r).catch(() => r)),
  );
  if (!roots.some((r) => real === r || real.startsWith(r.endsWith(sep) ? r : r + sep))) {
    return `${from} 不在工作区或只读区里，不能拷`;
  }
  const st = await stat(real);
  if (!st.isFile()) return `${from} 不是文件`;
  if (st.size > MAX_PAGE_FILE_BYTES)
    return `${from} 太大（${size(st.size)}，最多 ${size(MAX_PAGE_FILE_BYTES)}）`;
  return readFile(real);
}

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

function short(t: string): string {
  const one = t.replace(/\s+/g, ' ').trim();
  return one.length > 40 ? `${one.slice(0, 40)}…` : one;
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
