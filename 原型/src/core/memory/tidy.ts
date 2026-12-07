// 自然冷却后台增量提炼（深入 3 & 深入 4）：
// - 彻底取消人工“结束讨论串”门禁；讨论串静置满自然冷却阈值（默认 2 小时）且水位线后有实质交流时自动入队；
// - 用与原串完全相同的冻结 systemPrompt + 工具表 + `fork: true, ephemeral: true` 无损复用前缀缓存；
// - 在可写目录 `记忆草稿/` 产出 `提交.json`（支持 `noop` 零改动推进水位线，或 `updated` 更新双栏条件电报）；
// - 若提炼中途学习者继续发言，`abortIfRunning(sessionId)` 立即中断当前提炼、不落半成品、不推进水位线。
import {
  appendFile,
  lstat,
  mkdir,
  readFile,
  readlink,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { z } from 'zod';
import { isLinearLoop } from '../../shared/quotes.ts';
import { localMinute } from '../../shared/time.ts';
import type { Hub } from '../hub.ts';
import type { ModelConversation, SandboxSpec, ToolSpec } from '../model/port.ts';
import { ATTRIBUTION_TAGS, type LedgerEntry, type MemoryStore } from './store.ts';

const MAX_FIXES = 2;
const DEFAULT_COOLDOWN_MS = 2 * 60 * 60 * 1000;
const SCAN_INTERVAL_MS = 60_000;

const TelegramSchema = z.object({
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'date 须为 YYYY-MM-DD'),
  tag: z.enum(ATTRIBUTION_TAGS),
  fact: z.string().trim().min(1, 'fact 不能为空').max(220, 'fact 单行不超过 220 字'),
  change: z.string().trim().max(40, 'change 不超过 40 字').optional(),
  refs: z.array(z.string().trim().min(1)).min(1, '至少附一处出处坐标'),
});

const EntrySchema = z.object({
  id: z
    .string()
    .trim()
    .regex(/^[a-z0-9][a-z0-9_-]{1,63}$/, 'id 须为 2–64 位小写字母、数字、连字符或下划线'),
  concept: z.string().trim().min(1).max(80),
  carrier: z.string().trim().min(1).max(80),
  lines: z
    .array(TelegramSchema)
    .min(1)
    .max(3, '同一条目最多保留 3 行时序电报，超出的中间过渡请压缩折叠'),
});

const SubmissionSchema = z.discriminatedUnion('outcome', [
  z.object({
    outcome: z.literal('noop'),
    reason: z.string().trim().max(200).optional(),
  }),
  z.object({
    outcome: z.literal('updated'),
    upserts: z
      .array(EntrySchema)
      .min(1, 'outcome 为 updated 时 upserts 不能为空；若无值得入账的锚点请填 noop'),
  }),
]);

export interface EngineeringRefCheck {
  ok: boolean;
  humanProposedDecision: boolean;
  reason?: string;
}

export type SessionLineKind = 'missing' | 'learner' | 'other';

export interface TidyDeps {
  hub: () => Hub;
  store: MemoryStore;
  prompt: string;
  systemPrompt: (loopId: string) => Promise<string>;
  tools: (loopId: string) => Promise<ToolSpec[]>;
  sandbox: (loopId: string) => Promise<SandboxSpec>;
  /** 核对 `<sessionId>:L<line>` 是否真实存在，以及是否为学习者本人发言/修订（含热分叉母串原坐标）。 */
  checkSessionLine: (session: string, line: number) => Promise<SessionLineKind>;
  /** 核对 `eng:<dirName>:L<line>` 是否属于本项目绑定工程日志且是否为 `origin === "human_proposed"` 的 `decision`。 */
  checkEngineeringRef: (
    loopId: string,
    dirName: string,
    line: number,
  ) => Promise<EngineeringRefCheck>;
  newId: (prefix: string) => string;
  cooldownMs?: number;
}

class TidyFailure extends Error {}

export class Tidier {
  private chain: Promise<void> = Promise.resolve();
  private readonly pending = new Set<string>();
  private readonly cancelGen = new Map<string, number>();
  private closing = false;
  private current: ModelConversation | undefined;
  private runningFor: string | undefined;
  private abortedSession: string | undefined;
  private timer: NodeJS.Timeout | undefined;
  private readonly cooldownMs: number;

  constructor(private readonly o: TidyDeps) {
    const fromEnv = Number(process.env.STUDIUM_TIDY_COOLDOWN_MS);
    this.cooldownMs =
      o.cooldownMs ?? (Number.isFinite(fromEnv) && fromEnv >= 0 ? fromEnv : DEFAULT_COOLDOWN_MS);
  }

  /** 启动自然冷却定时扫描器。 */
  startScheduler(): void {
    if (this.timer !== undefined || this.closing) return;
    this.timer = setInterval(() => {
      void this.scanIdleLoops();
    }, SCAN_INTERVAL_MS);
    this.timer.unref();
    void this.scanIdleLoops();
  }

  /** 扫描静置已满冷却阈值且有新增实质交流的单栏学习串。 */
  async scanIdleLoops(): Promise<void> {
    if (this.closing) return;
    const hub = this.o.hub();
    const now = Date.now();
    for (const s of hub.listSessions()) {
      if (s.kind !== 'loop' || !isLinearLoop(s.page) || hub.isDeleted(s.sessionId)) continue;
      if (
        hub.isRunning(s.sessionId) ||
        this.pending.has(s.sessionId) ||
        this.runningFor === s.sessionId
      ) {
        continue;
      }
      const lastIso = s.lastVisibleAt ?? s.lastAt ?? s.openedAt;
      if (now - Date.parse(lastIso) < this.cooldownMs) continue;
      const recs = await hub.records(s.sessionId).catch(() => []);
      const watermark = this.watermarkOf(s.sessionId, recs);
      if (!hasSubstantiveExchangeAfter(recs, watermark)) continue;
      const headLine = recs.at(-1)?.line ?? 0;
      const lastFail = this.o.store.lastFailure(s.sessionId);
      const retryGap = Math.max(this.cooldownMs, 10 * 60_000);
      if (
        lastFail !== undefined &&
        lastFail.upTo >= headLine &&
        now - Date.parse(lastFail.at) < retryGap
      ) {
        continue;
      }
      void this.enqueue(s.sessionId, false);
    }
  }

  /** 排入后台增量提炼队列（`manual = true` 供驱动工具立即触发单串提炼，免除冷却时长等待）。 */
  enqueue(loopId: string, manual = true): Promise<void> {
    if (this.closing) return Promise.resolve();
    if (!this.pending.has(loopId) && this.runningFor !== loopId) {
      this.pending.add(loopId);
      const gen = this.cancelGen.get(loopId) ?? 0;
      this.chain = this.chain.then(async () => {
        this.pending.delete(loopId);
        if (
          this.closing ||
          (this.cancelGen.get(loopId) ?? 0) !== gen ||
          this.o.hub().isRunning(loopId)
        ) {
          return;
        }
        this.runningFor = loopId;
        this.abortedSession = undefined;
        try {
          await this.run(loopId, manual, gen);
        } catch (e) {
          console.error(`记忆提炼（${loopId}）异常：`, e);
        } finally {
          this.runningFor = undefined;
          this.abortedSession = undefined;
        }
      });
    }
    return this.chain;
  }

  /** 学习者突然继续在该串发言：立即取消排队或中断正在跑的后台提炼，不写半批、不推进水位线。 */
  abortIfRunning(sessionId: string): void {
    this.cancelGen.set(sessionId, (this.cancelGen.get(sessionId) ?? 0) + 1);
    this.pending.delete(sessionId);
    if (this.runningFor === sessionId) {
      this.abortedSession = sessionId;
      void this.current?.close();
    }
  }

  busy(): string[] {
    return [...(this.runningFor !== undefined ? [this.runningFor] : []), ...this.pending];
  }

  async stop(): Promise<void> {
    this.closing = true;
    if (this.timer !== undefined) {
      clearInterval(this.timer);
      this.timer = undefined;
    }
    await this.current?.close();
    await this.chain;
  }

  private interrupted(loopId: string, gen?: number): boolean {
    return (
      this.closing ||
      this.abortedSession === loopId ||
      (gen !== undefined && (this.cancelGen.get(loopId) ?? 0) !== gen) ||
      this.o.hub().isRunning(loopId)
    );
  }

  private watermarkOf(
    loopId: string,
    recs: readonly { line: number; record: { type: string; throughLine?: number } }[],
  ): number {
    const inSession = recs.reduce(
      (max, r) =>
        r.record.type === 'memory_tidied' && typeof r.record.throughLine === 'number'
          ? Math.max(max, r.record.throughLine)
          : max,
      0,
    );
    return Math.max(inSession, this.o.store.lastTidy(loopId)?.upTo ?? 0);
  }

  private async run(loopId: string, manual: boolean, gen: number): Promise<void> {
    const hub = this.o.hub();
    if (this.interrupted(loopId, gen) || hub.isDeleted(loopId)) return;
    const opened = await hub.opened(loopId);
    if (opened.kind !== 'loop' || !isLinearLoop(opened.page)) return;
    if (!manual) {
      const summary = hub.listSessions().find((s) => s.sessionId === loopId);
      const lastIso = summary?.lastVisibleAt ?? summary?.lastAt ?? opened.at;
      if (Date.now() - Date.parse(lastIso) < this.cooldownMs) return;
    }
    const recs = await hub.records(loopId);
    const from = this.watermarkOf(loopId, recs);
    if (!hasSubstantiveExchangeAfter(recs, from)) return;
    const upTo = recs.at(-1)?.line ?? 0;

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
      if (this.interrupted(loopId, gen)) return;
      console.error(`记忆提炼（${loopId}，${run}）未落盘：${reason}`);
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
      await fail('缺少当前模型服务的续接凭据，无法做无损前缀分叉提炼');
      return;
    }

    const existingEntries = this.o.store.entriesSnapshot();
    const draft = join(this.o.store.workRoot, '草稿', run);
    let link: string | undefined;
    let model: string | undefined;

    try {
      const sandbox = await this.o.sandbox(loopId);
      link = join(sandbox.workdir, '记忆草稿');
      await rm(draft, { recursive: true, force: true });
      await mkdir(draft, { recursive: true });
      await writeFileIn(draft, '当前账本.json', `${JSON.stringify(existingEntries, null, 2)}\n`);
      if (!(await placeLink(link, draft))) {
        await fail('工作区已有非符号链接的 记忆草稿 条目，无法挂载提炼草稿目录');
        return;
      }
      // 工具定义与原学习串完全一致以命中 100% 前缀缓存；调用时拦截提示只写 记忆草稿/提交.json
      const tools = (await this.o.tools(loopId)).map((t): ToolSpec => ({
        ...t,
        run: () =>
          Promise.resolve({
            text: '后台增量提炼阶段不调用外部会话工具；请直接用 Write 把结果写入 记忆草稿/提交.json 后结束本轮。',
            isError: true,
          }),
      }));
      if (this.interrupted(loopId, gen)) return;
      const systemPrompt =
        (await hub.frozenSystemPrompt(loopId)) ?? (await this.o.systemPrompt(loopId));
      const conv = selected.adapter.open({
        ...(selected.model !== undefined ? { model: selected.model } : {}),
        ...(selected.effort !== undefined ? { effort: selected.effort } : {}),
        systemPrompt,
        tools,
        sandbox: { ...sandbox, writable: [{ name: '记忆草稿', path: draft }] },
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
        let text = this.buildPrompt(loopId, from, upTo, existingEntries.length);
        for (let round = 0; ; round++) {
          await log({ type: 'input', text });
          for await (const e of conv.send({ role: 'program', text, plain: true })) {
            if (this.interrupted(loopId, gen)) return;
            if (e.kind === 'text_delta' || e.kind === 'thinking_delta') continue;
            await log({ type: 'event', event: e });
            if (e.kind === 'model') model = e.name;
            if (e.kind === 'turn_error') throw new TidyFailure(e.notice ?? e.reason);
          }
          // 二次检查：若提炼期间学习者在原串追加了新发言，立即放弃本次落盘
          const latestRecs = await hub.records(loopId);
          if (
            this.interrupted(loopId, gen) ||
            latestRecs.some((r) => r.line > upTo && r.record.type === 'user_message')
          ) {
            await log({ type: 'tidy_aborted_learner_spoke' });
            return;
          }

          const checked = await this.validateSubmission(loopId, draft);
          if ('ok' in checked) {
            const sub = checked.ok;
            if (sub.outcome === 'noop') {
              await this.o.store.commitNoop(loopId, run, upTo, model, sub.reason);
              await hub.record(loopId, {
                type: 'memory_tidied',
                at: new Date().toISOString(),
                throughLine: upTo,
                outcome: 'noop',
                run,
                ...(model !== undefined ? { model } : {}),
              });
              await log({ type: 'tidy_noop', upTo, reason: sub.reason });
              return;
            }
            const cleaned: LedgerEntry[] = sub.upserts.map((u) => ({
              id: u.id,
              concept: u.concept,
              carrier: u.carrier,
              lines: u.lines.map((l) => ({
                date: l.date,
                tag: l.tag,
                fact: l.fact,
                ...(l.change !== undefined && l.change !== '' ? { change: l.change } : {}),
                refs: l.refs,
              })),
            }));
            await this.o.store.commitLedger(
              {
                kind: 'tidy',
                session: loopId,
                run,
                adapter: selected.adapter.name,
                ...(model !== undefined ? { model } : {}),
              },
              cleaned,
              upTo,
            );
            await hub.record(loopId, {
              type: 'memory_tidied',
              at: new Date().toISOString(),
              throughLine: upTo,
              outcome: 'updated',
              run,
              ...(model !== undefined ? { model } : {}),
            });
            await log({ type: 'tidy_committed', upTo, ids: cleaned.map((c) => c.id) });
            return;
          }

          if (round >= MAX_FIXES) {
            await fail(
              `提交校验连续 ${String(round + 1)} 次未通过：${checked.problems.join('；')}`,
            );
            return;
          }
          text = `程序（${localMinute(new Date().toISOString())}）：记忆草稿/提交.json 校验未通过，请修正以下问题后重新用 Write 覆盖 记忆草稿/提交.json 并结束本轮：\n${checked.problems.map((p) => `- ${p}`).join('\n')}`;
        }
      } catch (e) {
        if (this.interrupted(loopId, gen)) return;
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
      if (this.interrupted(loopId, gen)) return;
      await fail(`异常：${e instanceof Error ? e.message : String(e)}`);
    } finally {
      if (link !== undefined && (await linkTarget(link)) === draft) await rm(link, { force: true });
      await rm(draft, { recursive: true, force: true });
    }
  }

  private buildPrompt(loopId: string, from: number, upTo: number, count: number): string {
    const hub = this.o.hub();
    const s = hub.listSessions().find((x) => x.sessionId === loopId);
    const forkHint =
      s?.forkedFrom !== undefined
        ? `\n- 注意：本串自母串 \`${s.forkedFrom.sessionId}:L${String(s.forkedFrom.line)}\` 热分叉而来；分叉点之前的母串内容不属于本串新增进展，若引用分叉前对比上下文请保留母串原坐标。`
        : '';
    return [
      `程序（${localMinute(new Date().toISOString())}）：`,
      this.o.prompt.trim(),
      '',
      '**本次增量提炼边界**',
      `- 当前讨论串：\`${loopId}\`「${s?.title ?? ''}」`,
      `- 仅提炼本串正本新增区间：\`${loopId}:L${String(from + 1)}–L${String(upTo)}\`（此前内容已处理过，勿重复记账）。${forkHint}`,
      `- 现有常驻账本共 ${String(count)} 条，完整 JSON 在 \`记忆草稿/当前账本.json\`。`,
      `- 请将提炼结果写入 \`记忆草稿/提交.json\`（不对学习者说话，写完直接结束本轮）：`,
      `  1. 若该新增区间只是纯事务性问答、查语法/API、或未产生高价值认知锚点变化，写：\`{"outcome":"noop","reason":"简述原因"}\``,
      `  2. 若确有需要新建或追加更新的高价值锚点，写：\`{"outcome":"updated","upserts":[{"id":"...","concept":"底层数理关系","carrier":"当年具体载体","lines":[{"date":"${new Date().toISOString().slice(0, 10)}","tag":"独立用出","fact":"条件化事实","change":"演变简注","refs":["${loopId}:L..."]}]}]}\`（更新已有 id 时保留其仍有效的旧行并追加新行，总行数不超过 3 行）。`,
    ].join('\n');
  }

  private async validateSubmission(
    loopId: string,
    draft: string,
  ): Promise<{ ok: z.infer<typeof SubmissionSchema> } | { problems: string[] }> {
    const filePath = join(draft, '提交.json');
    let rawText: string;
    try {
      rawText = await readFile(filePath, 'utf8');
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') {
        return { problems: ['尚未写出 记忆草稿/提交.json（无改动也请写 {"outcome":"noop"}）'] };
      }
      throw e;
    }
    let rawJson: unknown;
    try {
      rawJson = JSON.parse(rawText);
    } catch (e) {
      return {
        problems: [
          `记忆草稿/提交.json 不是合法 JSON：${e instanceof Error ? e.message : String(e)}`,
        ],
      };
    }
    const parsed = SubmissionSchema.safeParse(rawJson);
    if (!parsed.success) {
      return {
        problems: parsed.error.issues.map((i) => `${i.path.join('.') || 'root'}：${i.message}`),
      };
    }
    if (parsed.data.outcome === 'noop') return { ok: parsed.data };

    const problems: string[] = [];
    for (const entry of parsed.data.upserts) {
      for (const line of entry.lines) {
        const check = await this.verifyAttributionRefs(loopId, entry.id, line.tag, line.refs);
        if (check !== undefined) problems.push(check);
      }
    }
    return problems.length > 0 ? { problems } : { ok: parsed.data };
  }

  /**
   * 机械核查归因红线（深入 3 & 深入 4）：
   * - 标为 `独立用出` 或 `强提示算出` 的电报，其 `refs` 必须至少命中一行真实的学习者本人发言（`<sessionId>:L<start>(-L<end>)?`），
   *   或命中一条 `origin === "human_proposed"` 的外部工程决策（`eng:<dirName>:L<line>`）；
   * - 若引用外部工程 `agent_proposed_human_approved` 决策或纯硬件 `observation` 却标成 `独立用出`/`强提示算出` 且无讨论串推导原话，当场驳回。
   */
  private async verifyAttributionRefs(
    loopId: string,
    entryId: string,
    tag: (typeof ATTRIBUTION_TAGS)[number],
    refs: string[],
  ): Promise<string | undefined> {
    let hasLearnerSpeech = false;
    let hasHumanEngDecision = false;
    const engRejections: string[] = [];

    for (const ref of refs) {
      const engMatch = /^eng:([^:]+):L(\d+)$/.exec(ref.trim());
      if (engMatch?.[1] !== undefined && engMatch[2] !== undefined) {
        const res = await this.o.checkEngineeringRef(loopId, engMatch[1], Number(engMatch[2]));
        if (!res.ok) {
          return `条目 ${entryId} 引用的工程日志 ${ref} 不存在：${res.reason ?? '请核对目录名与行号'}`;
        }
        if (res.humanProposedDecision) hasHumanEngDecision = true;
        else if (res.reason !== undefined) engRejections.push(`${ref}（${res.reason}）`);
        continue;
      }
      const sessMatch = /^([0-9A-Za-z_-]+):L(\d+)(?:-L?(\d+))?$/.exec(ref.trim());
      if (sessMatch?.[1] !== undefined && sessMatch[2] !== undefined) {
        const sid = sessMatch[1];
        const start = Number(sessMatch[2]);
        const end = sessMatch[3] !== undefined ? Number(sessMatch[3]) : start;
        if (end < start || end - start > 80) {
          return `条目 ${entryId} 的出处 ${ref} 行段不合理（起止需递增且跨度不超过 80 行）`;
        }
        const startKind = await this.o.checkSessionLine(sid, start);
        const endKind = end === start ? startKind : await this.o.checkSessionLine(sid, end);
        if (startKind === 'missing' || endKind === 'missing') {
          return `条目 ${entryId} 引用的会话或行号 ${ref} 不存在（请核对真实会话 id 与有效行号范围）`;
        }
        if (startKind === 'learner' || endKind === 'learner') {
          hasLearnerSpeech = true;
        } else {
          for (let l = start + 1; l < end; l++) {
            if ((await this.o.checkSessionLine(sid, l)) === 'learner') {
              hasLearnerSpeech = true;
              break;
            }
          }
        }
        continue;
      }
      return `条目 ${entryId} 的出处格式不合法：「${ref}」（应为 会话id:L起-L止 或 eng:目录名:L行号）`;
    }

    if (tag === '独立用出' || tag === '强提示算出') {
      if (!hasLearnerSpeech && !hasHumanEngDecision) {
        const detail =
          engRejections.length > 0
            ? `；所引工程记录 ${engRejections.join('、')} 不能单独充当掌握度证据（agent_proposed_human_approved 最高只能标“确认代理方案/仅取结论”，实测异常须经排障讨论串验证）`
            : '；所引行段里没有学习者本人的发言';
        return `条目 ${entryId} 标为 [${tag}]，但未包含学习者本人发言行或 human_proposed 工程决策${detail}`;
      }
    }
    return undefined;
  }
}

/** 在给定水位线之后是否至少有一句学习者发言 + 一句教学回复（排除空壳串或只问未答半截串）。 */
function hasSubstantiveExchangeAfter(
  recs: readonly { line: number; record: { type: string } }[],
  afterLine: number,
): boolean {
  let hasLearner = false;
  let hasAssistant = false;
  for (const r of recs) {
    if (r.line <= afterLine) continue;
    if (r.record.type === 'user_message' || r.record.type === 'message_edited') hasLearner = true;
    if (r.record.type === 'assistant_message') hasAssistant = true;
    if (hasLearner && hasAssistant) return true;
  }
  return false;
}

export async function linkTarget(link: string): Promise<string | undefined> {
  try {
    return await readlink(link);
  } catch (e) {
    const code = (e as { code?: string }).code;
    if (code === 'ENOENT' || code === 'EINVAL') return undefined;
    throw e;
  }
}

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
