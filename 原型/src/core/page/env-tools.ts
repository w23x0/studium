// 标准学习环境的页面工具（W23，`docs/设计/会话/学习对话.md` §11.3）：读、整份写（或从工作区 / 只读区拷）、按原文改、删。
// 写法照 Claude Code 的 Read / Write / Edit。一次调用检查都过了才生效：内容按指纹存、正本记一行 page_change（版本 = 行号，
// 模型不用管），然后等开着这一页的浏览器应用这次改动、交回加载报错，写进结果。检查不过整次不生效，页面照旧。
// 统一学习环境（W25，试验中）：学习者眼前只有这份页面，直接写的话、内容文件、他的话都是上面的项，先后是一张表
// （src/shared/page-env.ts 的 pageFlow）。
// · 新建的内容文件默认接在这一轮当前写到的地方；after 插在 / 挪到某一项后面；place 挪过来或拿出表。
// · 学习对话直接写的每段话是 `对话/<行号>.md`，没改过时内容取正本里那条，改它才另存成页面文件；学习者的话叫 L<行号>，
//   能挪、能从页面上拿掉并按原名放回，不能改。
// · page_read 不给 path：按页面顺序列出每一项、分成了哪几段；改了 index.html 的结果里也带这份顺序。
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
  flowFroms,
  flowSections,
  flowShape,
  isLearnerName,
  pageExt,
  pageFiles,
  pageFlow,
  pageMessage,
  sayLine,
  sayText,
  type PageFlow,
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
    'true = 挪到这一轮当前写到的地方，隐藏的消息也可按原名放回；false = 拿出页面上的表，保留内容（内容文件仍可由别的文件引用显示）；不给 = 新建的内容文件接在这一轮当前写到的地方，已有的位置不动',
  );

const AFTER = z
  .string()
  .optional()
  .describe(
    '插在 / 挪到页面上哪一项后面：那一项的名字（page_read 列出的，如 内容/受力.md、对话/58.md、L57）。不给 = 照 place 的默认',
  );

export function envTools(o: EnvToolDeps, loopId: string): ToolSpec[] {
  const records = (): Promise<NumberedRecord[]> => o.hub().records(loopId);
  const text = async (hash: string) => (await o.store.file(loopId, hash)).toString('utf8');
  /** 一个文字文件现在的内容：页面文件，或未改过的模型话（含隐藏的）；都不是返回 undefined。 */
  const current = async (
    recs: NumberedRecord[],
    files: Files,
    path: string,
  ): Promise<string | undefined> => {
    const f = files.get(path);
    return f !== undefined ? text(f.hash) : sayText(recs, path);
  };

  /**
   * 把算好的新内容记成一次改动；返回给模型的结果（已生效 + 放在哪 + 引用提醒 + 浏览器报错）。
   * after：touched 里能放上表的都插到那一项后面；place：true = 挪到这一轮当前写到的地方，false = 拿出表；都不给 = 新建的、
   * 能显示的、还没有别的文件引用的接在这一轮当前写到的地方，别的不动。hide：从表里拿掉的消息。
   */
  const commit = async (
    recs: NumberedRecord[],
    changes: { path: string; bytes: Buffer | null }[],
    opts: { compare?: boolean; place?: boolean; after?: string; touch?: string[]; hide?: string[] },
    what: string,
  ): Promise<ToolResult> => {
    const before = pageFiles(recs);
    const flow = pageFlow(recs);
    const names = new Set(flow.items.map((it) => it.name));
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
    const fileItem = (path: string) =>
      path !== PAGE_ENTRY &&
      sayLine(path) === undefined &&
      !isLearnerName(path) &&
      flowShape(path) !== undefined;
    const movable = (path: string) => fileItem(path) || pageMessage(recs, path) !== undefined;
    const place: string[] = [];
    const unplace: string[] = [...(opts.hide ?? [])];
    const cannot: string[] = [];
    const kept: string[] = [];
    const touched = new Set([
      ...changes.flatMap((c) => (c.bytes !== null ? [c.path] : [])),
      ...(opts.touch ?? []),
    ]);
    for (const path of touched) {
      if (opts.after !== undefined || opts.place === true) {
        if (movable(path)) place.push(path);
        else if (path !== PAGE_ENTRY) cannot.push(path);
      } else if (opts.place === false) {
        if (names.has(path)) unplace.push(path);
      } else if (fileItem(path) && !before.has(path)) {
        // 新建的内容文件默认放进表；别的文件真的引用了它（由那里显示）才不放，并在结果里说明，不悄悄不显示
        const by = referencedBy(texts, path);
        if (by === undefined) place.push(path);
        else
          kept.push(
            `${path} 没有另外放进表：${by} 里引用了它，由那里显示。要它单独出现在表里，给 place: true 或 after。`,
          );
      }
    }
    if (files.length === 0 && place.length === 0 && unplace.length === 0) {
      return err(
        cannot.length > 0
          ? `${cannot.join('、')} 放不上页面上的表（只有 .md、.html、.svg、图片、直接写的话和学习者的话能放）；由别的文件引用。`
          : '内容和位置都和现在一样，没有改动。',
      );
    }
    const compare = opts.compare === true;
    const line = await o.hub().record(loopId, {
      type: 'page_change',
      at: o.iso(),
      by: 'model',
      files,
      ...(compare ? { compare: true as const } : {}),
      ...(place.length > 0 ? { place } : {}),
      ...(place.length > 0 && opts.after !== undefined ? { after: opts.after } : {}),
      ...(unplace.length > 0 ? { unplace } : {}),
    });
    const notes: string[] = [...kept];
    if (place.length > 0) {
      notes.push(
        opts.after !== undefined
          ? `${place.join('、')} 插在 ${opts.after} 后面。`
          : `${place.join('、')} 接在这一轮当前写到的地方（${flow.tail ?? '页面开头'} 后面）。`,
      );
    }
    const hidden = unplace.filter((p) => pageMessage(recs, p) !== undefined);
    const taken = unplace.filter((p) => !hidden.includes(p));
    if (hidden.length > 0) {
      notes.push(
        `${hidden.join('、')} 已拿出表，内容与对话原文保留；给原名和 place: true / after 可放回。`,
      );
    }
    if (taken.length > 0) {
      notes.push(
        `${taken.join('、')} 已从页面上的表里拿出来；要显示就在别的文件里引用它，或再给 place / after。`,
      );
    }
    if (cannot.length > 0) {
      notes.push(
        `${cannot.join('、')} 放不上页面上的表（只有 .md、.html、.svg、图片能放）；由别的文件引用。`,
      );
    }
    const shown = new Set([
      ...flow.items.flatMap((it) => (it.kind === 'file' ? [it.path] : [])),
      ...place,
    ]);
    for (const p of unplace) shown.delete(p);
    notes.push(...referenceNotes(after, texts, files, shown));
    if (compare && !files.some((f) => pageExt(f.path) === '.md' && f.hash !== null)) {
      notes.push('compare 只对 .md 文字起作用；别的形式要对比，在页面上自己摆出前后。');
    }
    if (files.some((f) => f.path === PAGE_ENTRY && f.hash !== null)) {
      const now = await records();
      notes.push(await order(now, pageFlow(now), texts.get(PAGE_ENTRY) ?? '', texts));
    }
    const applied = await o.applies.wait(loopId, line);
    const browser =
      'timeout' in applied
        ? `${applied.timeout === 'received' ? `等待 ${String(applied.waitMs / 1000)} 秒未收到浏览器确认` : `浏览器已确认收到改动，但随后 ${String(applied.waitMs / 1000)} 秒内未交回应用结果`}；改动已保存，浏览器是否已显示尚未确认。这不代表学习者不在看。`
        : applied.errors.length > 0
          ? `学习者的浏览器里应用后报错（改动已生效，页面就是这样）：\n${applied.errors.map((e) => `- ${e}`).join('\n')}`
          : '学习者的页面已更新。';
    return ok([what, ...notes, browser].join('\n'));
  };

  /** 页面顺序：各项从上到下（名字、谁的、开头几个字）、分成了哪几段。 */
  const order = async (
    recs: NumberedRecord[],
    flow: PageFlow,
    entry: string,
    texts?: Map<string, string>,
  ): Promise<string> => {
    const files = pageFiles(recs);
    const head = async (path: string): Promise<string> => {
      if (pageExt(path) !== '.md') return '';
      const f = files.get(path);
      const t = texts?.get(path) ?? (f !== undefined ? await text(f.hash) : '');
      return t === '' ? '' : `：「${short(t)}」`;
    };
    const lines = new Map<string, string>();
    for (const it of flow.items) {
      let l: string;
      switch (it.kind) {
        case 'learner':
          l = `- ${it.name} 学习者${it.op !== undefined ? `（在「${it.op}」上）` : ''}：「${short(it.text)}」`;
          break;
        case 'say':
          l = `- ${it.name} 你直接写的话${it.file ? '（改过）' : ''}${it.file ? await head(it.path) : `：「${short(it.text)}」`}`;
          break;
        case 'file':
          l = `- ${it.name}${await head(it.path)}`;
          break;
      }
      if (it.name === flow.tail) l += '  ← 这一轮接下来写的接在这里';
      lines.set(it.name, l);
    }
    if (flow.items.length === 0) return '他的页面上的表还是空的。';
    const froms = flowFroms(entry);
    const names = flow.items.map((it) => it.name);
    if (froms.length <= 1) {
      const bad = froms[0] !== undefined && froms[0] !== null && !names.includes(froms[0]);
      return [
        `他的页面从上到下：`,
        ...names.map((n) => lines.get(n) ?? ''),
        ...(bad
          ? [`（<studium-flow from="${froms[0] ?? ''}"> 指不到页面上的项，按从头画。）`]
          : []),
      ].join('\n');
    }
    const sections = flowSections(froms, names);
    const out = [
      `他的页面从上到下，${PAGE_ENTRY} 里有 ${String(froms.length)} 个 <studium-flow>：`,
    ];
    froms.forEach((f, k) => {
      const which = `第 ${String(k + 1)} 段（${f === null ? '不写 from' : `from="${f}"`}）`;
      const got = sections[k] ?? [];
      if (f !== null && !names.includes(f)) {
        out.push(`${which}：from 指不到页面上的项，这一段不画，里面的项并进前一段。`);
      } else if (got.length === 0) out.push(`${which}：空的。`);
      else out.push(`${which}：`, ...got.map((n) => lines.get(n) ?? ''));
    });
    return out.join('\n');
  };

  /** page_read 不给 path：页面顺序，和不在表里的页面文件。 */
  const listing = async (recs: NumberedRecord[], files: Files): Promise<string> => {
    const flow = pageFlow(recs);
    const entry = files.get(PAGE_ENTRY);
    const inFlow = new Set(flow.items.map((it) => it.name));
    const rest = [...files.keys()]
      .filter((p) => !inFlow.has(p))
      .sort((x, y) => (x === PAGE_ENTRY ? -1 : y === PAGE_ENTRY ? 1 : x.localeCompare(y)));
    return [
      await order(recs, flow, entry !== undefined ? await text(entry.hash) : ''),
      `不在表里的页面文件（${PAGE_ENTRY} 里直接写的、被别的文件引用的按各自的位置显示）：\n${rest.map((p) => `- ${p}`).join('\n')}`,
    ].join('\n\n');
  };

  const tools: ToolSpec[] = [
    {
      name: PAGE_TOOLS.read,
      description:
        '读学习者的页面。不给 path：按页面顺序列出每一项（名字、谁的、开头几个字：他的话 L<行号>、你直接写的每段话 对话/<行号>.md、放在表里的内容文件）、分成了哪几段，和别的页面文件；给 path：那个文件现在的原文。',
      input: {
        path: z.string().optional().describe('页面文件的路径，如 内容/受力.md、对话/58.md'),
      },
      run: async (a) => {
        const recs = await records();
        const files = pageFiles(recs);
        const raw = typeof a.path === 'string' ? a.path : '';
        if (raw.trim() === '') return ok(await listing(recs, files));
        const path = checkPagePath(raw);
        if (typeof path !== 'string') return err(path.error);
        const f = files.get(path);
        if (f !== undefined && PAGE_TYPES[pageExt(path)]?.binary === true) {
          const n = (await o.store.file(loopId, f.hash)).length;
          return ok(`${path} 是图片（${size(n)}），不能按文字读。`);
        }
        const cur = await current(recs, files, path);
        if (cur === undefined) return err(`页面上没有 ${path}。\n${await listing(recs, files)}`);
        return ok(cur);
      },
    },
    {
      name: PAGE_TOOLS.write,
      description:
        '新建或整份换掉页面上的一个文件：给 content（全文），或给 from 把工作区 / 只读/ 里现成的文件拷上来（用脚本画的图、以前学习的页面文件，不用把内容再写一遍；图片只能这样放）。改一处用 page_edit，不用整份重写。新建的 .md、.html、.svg、图片默认接在这一轮当前写到的地方；给 after 就插在那一项后面；已经被别的文件引用的、脚本和数据不放进表。只给 path 和 after / place：不改内容，只挪位置或隐藏（path 也可以是 对话/<行号>.md 或学习者的话 L<行号>）；隐藏的消息用原名和 after / place: true 放回，沿用隐藏前的有效展示内容。',
      input: {
        path: z
          .string()
          .describe(
            '页面文件的路径，如 内容/受力.md、内容/图/斜面.svg；只挪位置时也可以是 L<行号>',
          ),
        content: z.string().optional().describe('文件全文'),
        from: z.string().optional().describe('从哪里拷：工作区里的相对路径，或 只读/… 下的路径'),
        compare: z
          .boolean()
          .optional()
          .describe('让学习者连删掉的也看到（.md：删掉的划线）；不给 = 只标出新的、改过的段'),
        place: PLACE,
        after: AFTER,
      },
      run: async (a) => {
        await o.assertOpen(loopId);
        const rawPath = typeof a.path === 'string' ? a.path.trim() : '';
        const hasContent = typeof a.content === 'string';
        const from = typeof a.from === 'string' && a.from.trim() !== '' ? a.from.trim() : undefined;
        const place = typeof a.place === 'boolean' ? a.place : undefined;
        const recs = await records();
        const where = afterOf(recs, a.after, place);
        if (typeof where === 'object') return err(where.error);
        const at = where !== undefined ? { after: where } : place !== undefined ? { place } : {};
        if (isLearnerName(rawPath)) {
          if (hasContent || from !== undefined) return err('学习者的话不能改，只能挪或拿掉。');
          if (pageMessage(recs, rawPath)?.kind !== 'learner') {
            return err(`没有 ${rawPath} 这句学习者的话。`);
          }
          if (where === undefined && place === undefined)
            return err('只挪位置或隐藏就给 after 或 place。');
          if (where === rawPath) return err('after 不能是它自己。');
          return commit(
            recs,
            [],
            { touch: [rawPath], ...at },
            place === false ? `${rawPath} 的内容没动。` : `已挪 ${rawPath}。`,
          );
        }
        const path = checkPagePath(rawPath);
        if (typeof path !== 'string') return err(path.error);
        if (where === path) return err('after 不能是它自己。');
        const binary = PAGE_TYPES[pageExt(path)]?.binary === true;
        const before = pageFiles(recs);
        const say = sayLine(path);
        if (say !== undefined && pageMessage(recs, path)?.kind !== 'say') {
          return err(
            `${PAGE_SAY_DIR}/ 下只有你直接写过的话（程序按行号起名），没有 ${path}；自己的内容放 内容/ 等别处。`,
          );
        }
        if (!hasContent && from === undefined) {
          // 只挪位置
          if (where === undefined && place === undefined)
            return err('content 和 from 给且只给一个（只挪位置就给 after 或 place）。');
          if (!before.has(path) && say === undefined) {
            return err(`页面上没有 ${path}；要新建就给 content 或 from。`);
          }
          return commit(
            recs,
            [],
            { ...at, touch: [path] },
            place === false ? `${path} 的内容没动。` : `已挪 ${path}。`,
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
          { compare: a.compare === true, ...at },
          existed ? `已换掉 ${path}。` : `已新建 ${path}。`,
        );
      },
    },
    {
      name: PAGE_TOOLS.edit,
      description:
        '按原文改页面上的文件，像改代码文件一样：把 old_string 换成 new_string。old_string 照文件原文写，要在那个文件里唯一（不唯一就多带点上下文，或开 replace_all）。edits 里可以有几处（可跨文件），按顺序一起生效：有一处不通，整次都不生效。你直接写过的话也能这样改（对话/<行号>.md）。给 after / place 时改到的项一起挪过去。',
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
          .describe('让学习者连删掉的也看到（.md：删掉的划线）；不给 = 只标出新的、改过的段'),
        place: PLACE,
        after: AFTER,
      },
      run: async (a) => {
        await o.assertOpen(loopId);
        const recs = await records();
        const before = pageFiles(recs);
        const place = typeof a.place === 'boolean' ? a.place : undefined;
        const where = afterOf(recs, a.after, place);
        if (typeof where === 'object') return err(where.error);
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
        if (where !== undefined && work.has(where)) return err('after 不能是正在改的这一项。');
        return commit(
          recs,
          changes,
          {
            compare: a.compare === true,
            ...(where !== undefined ? { after: where } : place !== undefined ? { place } : {}),
          },
          `已改好 ${changes.map((c) => c.path).join('、')}。`,
        );
      },
    },
    {
      name: PAGE_TOOLS.remove,
      description: `删掉页面上的一个文件（${PAGE_ENTRY} 不能删）；对话/<行号>.md 和学习者的话 L<行号> 只拿出表，保留当前展示内容与对话原文，可用 page_write 给原名和 after / place: true 放回。内容文件若只想拿出表并保留，用 page_write 给 place: false。`,
      input: { path: z.string().describe('页面文件的路径，或学习者那句话的名字 L<行号>') },
      run: async (a) => {
        await o.assertOpen(loopId);
        const raw = typeof a.path === 'string' ? a.path.trim() : '';
        if (isLearnerName(raw)) {
          const recs = await records();
          if (!pageFlow(recs).items.some((it) => it.name === raw)) {
            return err(`页面上没有 ${raw} 这一项。`);
          }
          return commit(recs, [], { hide: [raw] }, `已从页面上拿掉 ${raw}。`);
        }
        const path = checkPagePath(raw);
        if (typeof path !== 'string') return err(path.error);
        if (path === PAGE_ENTRY) return err(`${PAGE_ENTRY} 是入口，不能删；要清空就改它。`);
        const recs = await records();
        if (sayLine(path) !== undefined) {
          if (!pageFlow(recs).items.some((it) => it.kind === 'say' && it.name === path)) {
            return err(`页面上没有 ${path} 这一项。`);
          }
          return commit(recs, [], { hide: [path] }, `已从页面上拿掉 ${path}。`);
        }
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
 * 改完之后的提醒（不挡改动）：新放上的文件既不在页面上的表里、也没有别的文件提到（学习者看不到）；改到的 HTML / Markdown 里
 * 引用了不存在的文件；删掉的文件还有别处在引用。按字面查（注释里的不算），只作提醒。
 */
function referenceNotes(
  files: Files,
  texts: Map<string, string>,
  changed: { path: string; hash: string | null }[],
  shown: Set<string>,
): string[] {
  const notes: string[] = [];
  const mentionedElsewhere = (path: string) => referencedBy(texts, path) !== undefined;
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
          ? `${c.path} 不在页面上的表里，也还没有别的文件提到它，学习者看不到；要显示就给 place: true 或 after，或在别的已显示的文件里引用它。`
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

/**
 * 别的页面文件里有没有真的引用这个文件；有就返回引用它的那个文件。只认写成引用的地方：HTML / Markdown 的 src、href、
 * 图片写法，样式里的 url(…)，脚本和数据里引号括起来的整段路径（import、fetch、给 src 赋值）。正文里只是提到文件名不算，
 * 别的目录下同名的文件也不算。相对路径按页面根目录和所在目录两种都试（两种写法页面上都有）。
 */
function referencedBy(texts: Map<string, string>, path: string): string | undefined {
  for (const [p, raw] of texts) {
    if (p === path) continue;
    const ext = pageExt(p);
    const t = stripComments(raw);
    const refs: string[] = [];
    if (ext === '.html' || ext === '.md') refs.push(...refsOf(raw, ext));
    if (ext === '.html' || ext === '.css') {
      for (const m of t.matchAll(/url\(\s*["']?([^"')\s]+)/g))
        if (m[1] !== undefined) refs.push(m[1]);
    }
    if (ext === '.html' || ext === '.js' || ext === '.mjs' || ext === '.json') {
      for (const m of t.matchAll(/(["'`])([^"'`\n]{1,300})\1/g))
        if (m[2] !== undefined) refs.push(m[2]);
    }
    for (const r of refs) {
      let one = (r.split(/[?#]/)[0] ?? '').trim();
      if (one === '' || /^(?:[a-z][a-z0-9+.-]*:|\/)/i.test(one)) continue;
      try {
        one = decodeURIComponent(one);
      } catch {
        // 不是合法的 % 写法：照原样比
      }
      if (
        posix.normalize(one) === path ||
        posix.normalize(posix.join(posix.dirname(p), one)) === path
      ) {
        return p;
      }
    }
  }
  return undefined;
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

/** after 参数：没给 = undefined；给了要是页面上表里的一项，且不能和 place: false 一起给。 */
function afterOf(
  recs: NumberedRecord[],
  raw: unknown,
  place: boolean | undefined,
): string | undefined | { error: string } {
  const after = typeof raw === 'string' ? raw.trim() : '';
  if (after === '') return undefined;
  if (place === false) return { error: 'after 和 place: false 不能一起给。' };
  if (!pageFlow(recs).items.some((it) => it.name === after)) {
    return { error: `页面上的表里没有 ${after} 这一项；page_read 看有哪些。` };
  }
  return after;
}

function short(t: string): string {
  const one = t.replace(/\s+/g, ' ').trim();
  return one.length > 40 ? `${one.slice(0, 40)}…` : one;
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
