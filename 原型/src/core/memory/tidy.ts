// 对话结束整理（工单 W22；设计 `docs/设计/会话/记忆整理.md` §1）：学习对话收起后，从它结束时的上下文分出一支，
// 在后台把这次对学习者的理解写进记忆。分出的那一支用原对话的系统提示、工具名单与沙盒（续接要同一工作目录，
// 也保住提示缓存），另加可写的记忆草稿；原有工具一调就回“整理时不能用”。指令与产出不写回原对话的正本，
// 那一支的原始消息记在 `<数据>/memory/整理/<整理 id>.jsonl`。草稿改完由程序比对、核对，作为一批写进记忆。
import {
  appendFile,
  lstat,
  mkdir,
  readFile,
  readdir,
  readlink,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { dirname, join, relative } from 'node:path';
import { localMinute } from '../../shared/time.ts';
import { threadEnded } from '../../shared/threads.ts';
import type { Hub } from '../hub.ts';
import type { ModelConversation, SandboxSpec, ToolSpec } from '../model/port.ts';
import { memoryPathProblem, parseHead, type MemoryChange, type MemoryStore } from './store.ts';

/** 草稿交回后不对、改了还不对，最多再让它改几次。 */
const MAX_FIXES = 2;

/** 原对话里算“这次有新内容”的记录：学习者、模型、别的对话的话，学习者在组件上的操作。 */
const NEW_CONTENT = new Set([
  'user_message',
  'assistant_message',
  'thread_message',
  'component_action',
]);

export interface TidyDeps {
  hub: () => Hub;
  store: MemoryStore;
  /** `prompts/memory.md`。 */
  prompt: string;
  /** 原对话的系统提示（与学习对话开模型对话时算的一样）。 */
  systemPrompt: (loopId: string) => Promise<string>;
  /** 原对话的工具名单。 */
  tools: (loopId: string) => Promise<ToolSpec[]>;
  /** 原对话的沙盒（同一工作区）。 */
  sandbox: (loopId: string) => Promise<SandboxSpec>;
  /** 那一行是不是学习者的（他的话、他改过的话、他在组件上的操作、别的对话照抄附上的他的原话）。 */
  isLearnerLine: (session: string, line: number) => Promise<boolean>;
  newId: (prefix: string) => string;
}

class TidyFailure extends Error {}

export class Tidier {
  private chain: Promise<void> = Promise.resolve();
  private readonly pending = new Set<string>();
  private closing = false;
  private current: ModelConversation | undefined;

  /** 正在整理的那个对话（驱动接口等安静用）。 */
  private runningFor: string | undefined;

  constructor(private readonly o: TidyDeps) {}

  /** 排一次整理（全局一次只跑一个；同一个对话已在排就不重复排，跑的时候会整理到最新）。 */
  enqueue(loopId: string): void {
    if (this.closing || this.pending.has(loopId)) return;
    this.pending.add(loopId);
    this.chain = this.chain.then(async () => {
      this.pending.delete(loopId);
      if (this.closing) return;
      this.runningFor = loopId;
      try {
        await this.run(loopId);
      } catch (e) {
        console.error(`记忆整理（${loopId}）失败：`, e);
      } finally {
        this.runningFor = undefined;
      }
    });
  }

  /** 正在整理或排着整理的对话。 */
  busy(): string[] {
    return [...(this.runningFor !== undefined ? [this.runningFor] : []), ...this.pending];
  }

  /** 关服务：停掉正在跑的那一支（没写进去的那批不算，也不记失败，下次启动重排），不再排新的。 */
  async stop(): Promise<void> {
    this.closing = true;
    await this.current?.close();
    await this.chain;
  }

  /** 关服务了没有（方法而不是直接读字段：跨 await 时类型检查会把字段当成没变）。 */
  private stopped(): boolean {
    return this.closing;
  }

  private async run(loopId: string): Promise<void> {
    const hub = this.o.hub();
    // close_thread 是在一轮中间调的：等这一轮跑完，续接凭据才包含整场
    await hub.idle(loopId);
    if (this.stopped()) return;
    const recs = await hub.records(loopId);
    // 排队期间删了、又重开了的不整理（重开的等下次结束再整理到那时）
    if (hub.isDeleted(loopId) || !threadEnded(recs)) return;
    const upTo = recs.at(-1)?.line ?? 0;
    const from = this.o.store.lastTidy(loopId)?.upTo ?? 0;
    if (!recs.some((r) => r.line > from && NEW_CONTENT.has(r.record.type))) return;
    const run = this.o.newId('tidy');
    const logPath = join(this.o.store.workRoot, '整理', `${run}.jsonl`);
    await mkdir(join(this.o.store.workRoot, '整理'), { recursive: true });
    const log = (entry: unknown) =>
      appendFile(
        logPath,
        `${JSON.stringify({ at: new Date().toISOString(), ...(entry as object) })}\n`,
        'utf8',
      );
    const fail = async (reason: string) => {
      console.error(`记忆整理（${loopId}，${run}）没写进去：${reason}`);
      await log({ type: 'tidy_failed', reason });
      await this.o.store.fail(loopId, run, upTo, reason);
    };
    const selected = hub.selectedModel(loopId, 'loop');
    const token = recs
      .map((r) => r.record)
      .filter((r) => r.type === 'model_session')
      .at(-1);
    if (
      token?.type !== 'model_session' ||
      token.adapter !== selected.adapter.name ||
      token.connection !== selected.connection
    ) {
      // 不退回从零读原文：接不上这次的上下文，整理就不等价（00 §7）
      await fail('拿不到这次对话在当前模型服务上的续接凭据（可能换过模型服务）');
      return;
    }
    const base = this.o.store.snapshot();
    const draft = join(this.o.store.workRoot, '草稿', run);
    let link: string | undefined;
    let model: string | undefined;
    try {
      const sandbox = await this.o.sandbox(loopId);
      link = join(sandbox.workdir, '记忆');
      await rm(draft, { recursive: true, force: true });
      await mkdir(draft, { recursive: true });
      for (const [p, f] of base) await writeFileIn(draft, p, f.text);
      await writeFileIn(draft, '索引.md', `${this.o.store.indexText()}\n`);
      if (!(await placeLink(link, draft))) {
        await fail('学习对话的工作区里已有一个叫 记忆 的东西，草稿链接放不进去');
        return;
      }
      const tools = (await this.o.tools(loopId)).map((t): ToolSpec => ({
        ...t,
        run: () =>
          Promise.resolve({
            text: '记忆整理时不能用这个工具：这里只整理记忆，改 记忆/ 下的文件就行，改完直接结束这一轮。',
            isError: true,
          }),
      }));
      if (this.stopped()) return;
      const conv = selected.adapter.open({
        ...(selected.model !== undefined ? { model: selected.model } : {}),
        ...(selected.effort !== undefined ? { effort: selected.effort } : {}),
        systemPrompt: await this.o.systemPrompt(loopId),
        tools,
        sandbox: { ...sandbox, writable: [{ name: '记忆', path: draft }] },
        webSearch: true,
        session: { id: loopId, kind: 'loop' },
        resumeToken: token.token,
        fork: true,
        ephemeral: true,
      });
      this.current = conv;
      await log({
        type: 'tidy_started',
        session: loopId,
        from,
        upTo,
        adapter: selected.adapter.name,
      });
      try {
        let text = this.firstMessage(loopId, from, upTo, base.size);
        for (let round = 0; ; round++) {
          await log({ type: 'input', text });
          for await (const e of conv.send({ role: 'program', text, plain: true })) {
            if (e.kind === 'text_delta' || e.kind === 'thinking_delta') continue;
            await log({ type: 'event', event: e });
            if (e.kind === 'model') model = e.name;
            if (e.kind === 'turn_error') throw new TidyFailure(e.notice ?? e.reason);
          }
          if (this.stopped()) return;
          const collected = await this.collect(loopId, draft, base);
          if (collected.problems.length === 0) {
            const { conflicts } = await this.o.store.commit(
              {
                kind: 'tidy',
                session: loopId,
                run,
                adapter: selected.adapter.name,
                ...(model !== undefined ? { model } : {}),
              },
              collected.changes,
              upTo,
            );
            if (conflicts.length === 0) {
              await log({ type: 'tidy_committed', changes: collected.changes.map((c) => c.path) });
              return;
            }
            // 被别处改过：草稿里这几项换成最新内容（它不重写就等于这次不改，不会盖掉别处的），请它把改动重新加上
            for (const p of conflicts) {
              const now = this.o.store.snapshot().get(p);
              if (now === undefined) continue;
              base.set(p, now);
              await writeFileIn(draft, p, now.text);
            }
            collected.problems.push(
              ...conflicts.map(
                (p) =>
                  `记忆/${p} 在你整理期间被别处改过（多半是别的学习对话中途记了一笔）。草稿里这一项已换成最新内容：先读它，把你这次的改动重新加上去，不要删掉那边新加的。`,
              ),
            );
          }
          if (round >= MAX_FIXES) {
            await fail(
              `草稿改了 ${String(round + 1)} 次还有问题：${collected.problems.join('；')}`,
            );
            return;
          }
          text = `程序（${localMinute(new Date().toISOString())}）：草稿还不能收，下面几处改好后直接结束这一轮：\n${collected.problems.map((p) => `- ${p}`).join('\n')}`;
        }
      } catch (e) {
        if (this.stopped()) return;
        if (e instanceof TidyFailure) {
          await fail(`模型报错：${e.message}`);
          return;
        }
        throw e;
      } finally {
        this.current = undefined;
        await conv.close();
      }
    } catch (e) {
      // 别的出错（开模型对话、文件）同样记一行失败，下次结束时连同这次一起整理
      if (this.stopped()) return;
      await fail(`出错：${e instanceof Error ? e.message : String(e)}`);
    } finally {
      // 链接只在还指向这份草稿时拿掉（不碰学习对话后来自己放的东西）
      if (link !== undefined && (await linkTarget(link)) === draft) await rm(link, { force: true });
      await rm(draft, { recursive: true, force: true });
    }
  }

  private firstMessage(loopId: string, from: number, upTo: number, entries: number): string {
    const hub = this.o.hub();
    const title = hub.listSessions().find((s) => s.sessionId === loopId)?.title ?? '';
    return [
      `程序（${localMinute(new Date().toISOString())}）：`,
      this.o.prompt.trim(),
      '',
      '**这次的事实**',
      '',
      `- 对话：${loopId}「${title}」；这次整理到 L${String(upTo)}。`,
      ...(from > 0
        ? [
            `- 这是重开后再次结束：上次整理到 L${String(from)}。只整理 L${String(from + 1)}–L${String(upTo)} 新增的部分；之前的内容上次已经整理过，不当新证据。`,
          ]
        : []),
      `- 记忆草稿在 记忆/（现有 ${String(entries)} 个条目）；这次的经历条目写 记忆/经历/${loopId}.md（已有就在上面改写）。`,
      `- 现在 ${localMinute(new Date().toISOString())}。`,
    ].join('\n');
  }

  /** 比对草稿：改了、新建的作为一批；不对的写成要它改的几句话。 */
  private async collect(
    loopId: string,
    draft: string,
    base: Map<string, { text: string; version: number }>,
  ): Promise<{ changes: MemoryChange[]; problems: string[] }> {
    const files = await walk(draft);
    const problems: string[] = [];
    const changes: MemoryChange[] = [];
    const seen = new Set(files);
    for (const p of base.keys()) {
      if (!seen.has(p)) {
        problems.push(
          `删了 记忆/${p}：条目不删；拆、合、取代时旧条目留着，写一句指向新条目，开头的 现在 改成 已被取代`,
        );
      }
    }
    const episode = `经历/${loopId}.md`;
    for (const p of files) {
      if (p === '索引.md') continue; // 程序生成，改了不收
      const bad = memoryPathProblem(p);
      if (bad !== undefined) {
        problems.push(`记忆/${bad}`);
        continue;
      }
      const text = await readFile(join(draft, p), 'utf8');
      const old = base.get(p);
      if (old?.text === text) continue;
      if (p.startsWith('经历/') && p !== episode) {
        problems.push(`记忆/${p}：这里只写这次对话的经历条目 记忆/${episode}，别的对话的不改`);
        continue;
      }
      if (p.startsWith('认识/')) {
        const head = parseHead(text);
        if (typeof head === 'string') {
          problems.push(`记忆/${p}：${head}`);
          continue;
        }
      }
      const wrong = await this.wrongLearnerRefs(text);
      if (wrong.length > 0) {
        problems.push(
          `记忆/${p}：标成“学习者说的做的”的这几处，那一行不是学习者的话或操作：${wrong.join('、')}（是模型说的就标“模型的推断”，程序的事就标“程序观测到的”，或改对行号）`,
        );
        continue;
      }
      changes.push({ path: p, text, base: old?.version ?? null });
    }
    if (!changes.some((c) => c.path === episode) && !problems.some((x) => x.includes(episode))) {
      problems.push(`这次对话的经历条目 记忆/${episode} 还没写`);
    }
    return { changes, problems };
  }

  /** 依据里标“学习者说的做的”的 `会话id:L行号`，那一行不是学习者的。 */
  private async wrongLearnerRefs(text: string): Promise<string[]> {
    const wrong: string[] = [];
    for (const row of text.split('\n')) {
      if (!row.includes('学习者说的做的')) continue;
      const refs = [...row.matchAll(/([0-9A-Za-z_-]+):L(\d+)/g)];
      if (refs.length === 0) {
        wrong.push(`“${row.trim().slice(0, 40)}”（没写成 会话id:L行号）`);
        continue;
      }
      for (const m of refs) {
        const [ref, session, line] = m;
        if (session === undefined || line === undefined) continue;
        if (!(await this.o.isLearnerLine(session, Number(line)))) wrong.push(ref);
      }
    }
    return wrong;
  }
}

/** 链接指向哪里；不是链接或不存在给 undefined。 */
export async function linkTarget(link: string): Promise<string | undefined> {
  try {
    return await readlink(link);
  } catch (e) {
    const code = (e as { code?: string }).code;
    if (code === 'ENOENT' || code === 'EINVAL') return undefined;
    throw e;
  }
}

/** 工作区里放 记忆 → 草稿 的链接；已有别的链接就换掉，已有真文件 / 目录就放不进（返回 false）。 */
async function placeLink(link: string, draft: string): Promise<boolean> {
  try {
    const st = await lstat(link);
    if (!st.isSymbolicLink()) return false;
    await rm(link, { force: true });
  } catch (e) {
    if ((e as { code?: string }).code !== 'ENOENT') throw e;
  }
  await symlink(draft, link, 'dir');
  return true;
}

async function writeFileIn(root: string, path: string, text: string): Promise<void> {
  const dest = join(root, path);
  await mkdir(dirname(dest), { recursive: true });
  await writeFile(dest, text, 'utf8');
}

/** 草稿里全部文件（相对草稿、用 `/` 分隔）；不跟进链接。 */
async function walk(root: string): Promise<string[]> {
  const out: string[] = [];
  const entries = await readdir(root, { recursive: true, withFileTypes: true });
  for (const e of entries) {
    if (!e.isFile()) continue;
    out.push(relative(root, join(e.parentPath, e.name)).split('\\').join('/'));
  }
  return out.sort();
}
