// pi 内核（@earendil-works/pi-coding-agent 的开发包）：接 DeepSeek、GPT 等 Claude / Codex 之外的模型。
// 不套沙盒：通用工具直接在工作区里跑（只读/ 是工作区里的链接）；Claude 与 ChatGPT 订阅不经这里。
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  createAgentSession,
  createBashToolDefinition,
  createEditToolDefinition,
  createExtensionRuntime,
  createFindToolDefinition,
  createGrepToolDefinition,
  createLsToolDefinition,
  createReadToolDefinition,
  createWriteToolDefinition,
  getAgentDir,
  ModelRuntime,
  parseSessionEntries,
  SessionManager,
  SettingsManager,
  type AgentSession,
  type AgentSessionEvent,
  type ResourceLoader,
  type ToolDefinition,
} from '@earendil-works/pi-coding-agent';
import {
  getSupportedThinkingLevels,
  type Api,
  type Model,
  type Usage,
} from '@earendil-works/pi-ai';
import { z } from 'zod';
import type { AccountState, ModelChoice } from '../../shared/model-settings.ts';
import {
  modelText,
  type ConversationSpec,
  type ModelAdapter,
  type ModelConversation,
  type ModelDisclosure,
  type ModelEvent,
  type ToolResult,
  type ToolSpec,
  type TurnInput,
} from './port.ts';
import type { Profiles } from './profiles.ts';
import { asError, EventQueue } from './codex-rpc.ts';
import { sandboxActionOf } from './claude-agent-sdk.ts';
import type { PiWebTool, PiWebTools } from './pi-web.ts';

/** 订阅只能用在官方客户端：Claude 走 Agent SDK、ChatGPT 走 Codex，不在 pi 里出现。 */
const BLOCKED_PROVIDERS = new Set(['anthropic', 'openai-codex']);
const THINKING = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const;
/** 命令继承的环境里去掉密钥（我们自己的、各家模型的）。 */
const SECRET_ENV = /(^MINERU_TOKEN$|^STUDIUM_TOKEN$|_API_KEY$|_TOKEN$|_SECRET$)/;

export interface PiOptions {
  /** 数据目录：pi 的会话文件放在 `<数据>/pi/sessions/`。 */
  cwd: string;
  model?: string;
  profiles?: Profiles;
  web: PiWebTools;
}

/** 模型在选择里写作 `<服务商>/<模型 id>`（同一模型可能经几家服务商）。 */
export function piModelId(m: { provider: string; id: string }): string {
  return `${m.provider}/${m.id}`;
}

function splitModelId(value: string): { provider: string; id: string } {
  const slash = value.indexOf('/');
  if (slash <= 0) throw new Error(`pi 模型要写成 服务商/模型 id：${value}`);
  return { provider: value.slice(0, slash), id: value.slice(slash + 1) };
}

/** pi 自己的默认模型（~/.pi/agent/settings.json），没配就是 undefined。 */
function piDefaultModel(): string | undefined {
  try {
    const s = z
      .object({ defaultProvider: z.string().optional(), defaultModel: z.string().optional() })
      .parse(JSON.parse(readFileSync(join(getAgentDir(), 'settings.json'), 'utf8')) as unknown);
    return s.defaultProvider !== undefined && s.defaultModel !== undefined
      ? `${s.defaultProvider}/${s.defaultModel}`
      : undefined;
  } catch (error) {
    if ((error as { code?: string }).code === 'ENOENT') return undefined;
    throw error;
  }
}

/** 密钥与自定义模型读 pi 自己的位置（~/.pi/agent/auth.json、models.json），在终端 pi 里 /login 配。 */
async function runtime(): Promise<ModelRuntime> {
  return ModelRuntime.create();
}

async function available(rt: ModelRuntime): Promise<Model<Api>[]> {
  return (await rt.getAvailable()).filter((m) => !BLOCKED_PROVIDERS.has(m.provider));
}

export class PiModel implements ModelAdapter {
  readonly name = 'pi';
  readonly disclosure: ModelDisclosure;

  constructor(private readonly options: PiOptions) {
    this.disclosure = {
      service: '经 pi 接的模型服务（DeepSeek、OpenAI 等，按所选模型）',
      route: '本机 pi 配置的密钥（~/.pi/agent/auth.json 或环境变量）',
      profiles: options.profiles ?? {},
      ...(options.model !== undefined ? { defaultModel: options.model } : {}),
    };
  }

  open(spec: ConversationSpec): ModelConversation {
    return new PiConversation(spec, this.options);
  }

  async catalog(): Promise<ModelChoice[]> {
    const fallback = this.options.model ?? piDefaultModel();
    return (await available(await runtime())).map((m) => ({
      id: piModelId(m),
      label: `${m.name} · ${m.provider}`,
      efforts: getSupportedThinkingLevels(m),
      ...(piModelId(m) === fallback ? { isDefault: true } : {}),
    }));
  }

  async status(): Promise<AccountState> {
    const rt = await runtime();
    const models = await available(rt);
    const error = rt.getError();
    const providers = [...new Set(models.map((m) => m.provider))];
    return {
      loggedIn: models.length > 0,
      ...(providers.length > 0 ? { label: providers.join('、') } : {}),
      ...(error !== undefined ? { error } : {}),
    };
  }
}

/** 我们的工具交给 pi：参数照 JSON Schema 给，跑之前按 zod 再解析一次。 */
function ourTool(t: ToolSpec): ToolDefinition {
  const schema = z.toJSONSchema(z.object(t.input), { target: 'draft-07' }) as Record<
    string,
    unknown
  >;
  delete schema.$schema;
  return {
    name: t.name,
    label: t.name,
    description: t.description,
    parameters: schema,
    execute: async (_id, params) => {
      let r: ToolResult;
      try {
        r = await t.run(z.object(t.input).parse(params));
      } catch (error) {
        r = { text: asError(error).message, isError: true };
      }
      return {
        content: [{ type: 'text', text: r.text }],
        details: undefined,
        isError: r.isError === true,
      };
    },
  };
}

/** pi 自带工具的渲染函数按各自参数定了类型（只给 pi 的终端界面用），放进同一张工具表时抹掉。 */
function builtin(t: unknown): ToolDefinition {
  return t as ToolDefinition;
}

/** pi 的通用工具：名字与参数换成 Claude 那套，沙盒动作与界面的过程记录共用一份写法。 */
const AS_CLAUDE: Record<string, string> = {
  read: 'Read',
  write: 'Write',
  edit: 'Edit',
  bash: 'Bash',
  grep: 'Grep',
  find: 'Glob',
  ls: 'Glob',
  web_search: 'WebSearch',
  fetch_page: 'WebFetch',
};
function asClaude(name: string, args: unknown): { name: string; input: Record<string, unknown> } {
  const a = z.record(z.string(), z.unknown()).safeParse(args).data ?? {};
  if (name !== 'read' && name !== 'write' && name !== 'edit')
    return { name: AS_CLAUDE[name] ?? name, input: a };
  const edits = z.array(z.object({ newText: z.string() })).safeParse(a.edits).data;
  return {
    name: AS_CLAUDE[name] ?? name,
    input: {
      ...a,
      ...(typeof a.path === 'string' ? { file_path: a.path } : {}),
      ...(edits !== undefined ? { new_string: edits.map((e) => e.newText).join('\n…\n') } : {}),
    },
  };
}

interface Turn {
  queue: EventQueue<ModelEvent>;
  stopping: boolean;
  done: boolean;
  last?: Usage;
  sum: { input: number; cacheRead: number; cacheWrite: number; output: number };
  error?: string | undefined;
  args: Map<string, unknown>;
}

class PiConversation implements ModelConversation {
  private session: AgentSession | undefined;
  private model: Model<Api> | undefined;
  private token: string | undefined;
  private reported: string | undefined;
  private current: Turn | undefined;
  private closed = false;
  private readonly webTools = new Map<string, PiWebTool['mcp']>();

  constructor(
    private readonly spec: ConversationSpec,
    private readonly options: PiOptions,
  ) {
    this.token = spec.resumeToken;
  }

  private async start(): Promise<void> {
    if (this.closed) throw new Error('pi 对话已关闭');
    if (this.session !== undefined) return;
    const rt = await runtime();
    const key = this.spec.profile ?? this.spec.session?.kind;
    const profile = key === undefined ? undefined : this.options.profiles?.[key];
    const requested = this.spec.model ?? profile?.model ?? this.options.model ?? piDefaultModel();
    let model: Model<Api> | undefined;
    if (requested === undefined) model = (await available(rt))[0];
    else {
      const { provider, id } = splitModelId(requested);
      if (BLOCKED_PROVIDERS.has(provider))
        throw new Error('Claude 与 ChatGPT 订阅不经 pi：请在设置里换回 Claude 或 Codex 内核');
      model = rt.getModel(provider, id);
    }
    if (model === undefined)
      throw new Error(
        requested === undefined
          ? 'pi 还没有可用模型：先在终端运行 pi，用 /login 配好服务商的 Key'
          : `pi 找不到模型 ${requested}`,
      );
    this.model = model;
    const effort =
      this.spec.effort === 'default' ? undefined : (this.spec.effort ?? profile?.effort);
    // pi SDK 默认 medium；显式给出，免得“默认”在续接时恢复成上次手选的强度。
    const thinking = effort === undefined ? 'medium' : THINKING.find((t) => t === effort);
    if (effort !== undefined && thinking === undefined)
      throw new Error(`pi 不认这个思考强度：${effort}（可用：${THINKING.join(' / ')}）`);

    const piDir = join(this.options.cwd, 'pi');
    const sessionDir = join(piDir, 'sessions');
    const empty = join(piDir, 'empty');
    mkdirSync(sessionDir, { recursive: true, mode: 0o700 });
    mkdirSync(empty, { recursive: true, mode: 0o700 });
    const sb = this.spec.sandbox;
    const cwd = sb?.workdir ?? empty;

    let manager: SessionManager;
    if (this.token === undefined) {
      manager =
        this.spec.ephemeral === true
          ? SessionManager.inMemory(cwd)
          : SessionManager.create(cwd, sessionDir);
    } else {
      const saved = z
        .object({ version: z.literal(1), file: z.string() })
        .parse(JSON.parse(this.token));
      // pi 的 open 会把不存在或空的文件当新会话；这里必须先确认历史还在，不能假装续接成功。
      if (!existsSync(saved.file))
        throw new Error('pi 历史文件已丢失，无法续接；请恢复该会话文件后重试');
      const entries = parseSessionEntries(readFileSync(saved.file, 'utf8'));
      if (entries[0]?.type !== 'session' || !entries.some((e) => e.type === 'message'))
        throw new Error('pi 历史文件为空或不完整，无法续接；请恢复该会话文件后重试');
      if (this.spec.ephemeral === true) manager = SessionManager.inMemory(cwd, undefined, entries);
      else if (this.spec.fork === true)
        manager = SessionManager.forkFrom(saved.file, cwd, sessionDir);
      else manager = SessionManager.open(saved.file, sessionDir, cwd);
    }

    const tools: ToolDefinition[] = this.spec.tools.map(ourTool);
    if (sb !== undefined) {
      tools.push(
        builtin(createReadToolDefinition(cwd)),
        builtin(createWriteToolDefinition(cwd)),
        builtin(createEditToolDefinition(cwd)),
        builtin(createGrepToolDefinition(cwd)),
        builtin(createFindToolDefinition(cwd)),
        builtin(createLsToolDefinition(cwd)),
      );
      if (sb.commands !== false)
        tools.push(
          builtin(
            createBashToolDefinition(cwd, {
              exposeSessionEnvironment: false,
              spawnHook: (c) => ({
                ...c,
                env: Object.fromEntries(Object.entries(c.env).filter(([k]) => !SECRET_ENV.test(k))),
              }),
            }),
          ),
        );
    }
    if (this.spec.webSearch === true) {
      for (const tool of await this.options.web.tools()) {
        this.webTools.set(tool.name, tool.mcp);
        tools.push(tool);
      }
    }
    const names = new Set<string>();
    for (const tool of tools) {
      if (names.has(tool.name)) throw new Error(`pi 工具重名：${tool.name}`);
      names.add(tool.name);
    }

    const systemPrompt = [
      this.spec.systemPrompt,
      ...(sb !== undefined
        ? [
            '当前使用 pi 内核，没有文件或网络沙盒。上文“只读区”“命令不联网”是任务约定，程序不强制隔离；通用工具实际能访问工作区之外的路径，命令环境去掉常见密钥变量也不等于磁盘凭据不可读。仍须遵守给定的读写与联网范围，密钥和登录配置不作为学习资料。',
          ]
        : []),
      ...(this.spec.webSearch === true
        ? [
            this.webTools.size > 0
              ? '联网搜索与网页抓取通过当前工具表中的 MCP 工具进行。'
              : '当前没有加载可用的联网 MCP 工具，无法通过它们搜索或抓取网页；需要外部核实时说明这个缺口。',
          ]
        : []),
    ].join('\n\n');
    const resourceLoader: ResourceLoader = {
      getExtensions: () => ({ extensions: [], errors: [], runtime: createExtensionRuntime() }),
      getSkills: () => ({ skills: [], diagnostics: [] }),
      getPrompts: () => ({ prompts: [], diagnostics: [] }),
      getThemes: () => ({ themes: [], diagnostics: [] }),
      getAgentsFiles: () => ({ agentsFiles: [] }),
      getSystemPrompt: () => systemPrompt,
      getSystemPromptSource: () => undefined,
      getAppendSystemPrompt: () => [],
      getAppendSystemPromptSources: () => [],
      extendResources: () => {},
      reload: async () => {},
    };
    const { session } = await createAgentSession({
      cwd,
      agentDir: piDir,
      modelRuntime: rt,
      model,
      ...(thinking !== undefined ? { thinkingLevel: thinking } : {}),
      resourceLoader,
      noTools: 'builtin',
      customTools: tools,
      sessionManager: manager,
      settingsManager: SettingsManager.inMemory({}),
    });
    const activeTools = new Set(session.getActiveToolNames());
    this.current?.queue.push({
      kind: 'raw',
      payload: {
        type: 'pi_context',
        systemPrompt: session.systemPrompt,
        tools: session.getAllTools().filter((tool) => activeTools.has(tool.name)),
      },
    });
    session.subscribe((ev) => {
      this.event(ev);
    });
    this.session = session;
  }

  async *send(input: TurnInput): AsyncGenerator<ModelEvent> {
    if (this.current !== undefined) throw new Error('pi 对话一次只能运行一轮');
    const turn: Turn = {
      queue: new EventQueue(),
      stopping: false,
      done: false,
      sum: { input: 0, cacheRead: 0, cacheWrite: 0, output: 0 },
      args: new Map(),
    };
    this.current = turn;
    try {
      // 起不来（没 Key、模型不对）就抛出去：输入还没被接收，Hub 丢掉这份对话。
      await this.start();
      const session = this.session;
      if (session === undefined || this.model === undefined) throw new Error('pi 对话没有起来');
      if (
        input.images !== undefined &&
        input.images.length > 0 &&
        !this.model.input.includes('image')
      ) {
        throw new Error(
          `当前模型 ${piModelId(this.model)} 不支持图片，请切换支持图片的模型后重试。`,
        );
      }
      this.reportModel(piModelId(this.model));
      session
        .prompt(modelText(input), {
          expandPromptTemplates: false,
          ...(input.images !== undefined
            ? { images: input.images.map((image) => ({ type: 'image' as const, ...image })) }
            : {}),
        })
        .then(
          () => {
            this.finish();
          },
          (error: unknown) => {
            this.finish(asError(error).message);
          },
        );
      if (turn.stopping) await session.abort();
      yield* turn.queue;
    } finally {
      if (!turn.done) await this.close();
      this.current = undefined;
    }
  }

  private reportModel(name: string): void {
    if (name === this.reported) return;
    this.reported = name;
    this.current?.queue.push({ kind: 'model', name });
  }

  private event(ev: AgentSessionEvent): void {
    const turn = this.current;
    if (turn === undefined || turn.done) return;
    if (ev.type === 'message_update') {
      const e = ev.assistantMessageEvent;
      if (e.type === 'text_delta') turn.queue.push({ kind: 'text_delta', text: e.delta });
      else if (e.type === 'thinking_delta')
        turn.queue.push({ kind: 'thinking_delta', text: e.delta });
      return;
    }
    if (ev.type === 'message_end') {
      const m = ev.message;
      if (m.role !== 'assistant' && m.role !== 'toolResult') return;
      turn.queue.push({ kind: 'raw', payload: { type: ev.type, message: m } });
      if (m.role !== 'assistant') return;
      this.reportModel(piModelId({ provider: m.provider, id: m.model }));
      turn.last = m.usage;
      turn.sum.input += m.usage.input;
      turn.sum.cacheRead += m.usage.cacheRead;
      turn.sum.cacheWrite += m.usage.cacheWrite;
      turn.sum.output += m.usage.output;
      // 自动重试成功后以最后一条为准
      turn.error = m.stopReason === 'error' ? (m.errorMessage ?? 'pi 本轮失败') : undefined;
      const text = m.content
        .flatMap((c) => (c.type === 'text' ? [c.text] : []))
        .join('')
        .trim();
      if (text !== '') turn.queue.push({ kind: 'assistant_text', text });
      return;
    }
    if (ev.type === 'tool_execution_start') {
      turn.args.set(ev.toolCallId, ev.args);
      const remote = this.webTools.get(ev.toolName);
      const name =
        remote?.tool === 'web_search' || remote?.tool === 'fetch_page' ? remote.tool : ev.toolName;
      const use = asClaude(name, ev.args);
      turn.queue.push({ kind: 'activity', tool: use.name, input: use.input });
      return;
    }
    if (ev.type === 'tool_execution_end') {
      const args = turn.args.get(ev.toolCallId);
      turn.args.delete(ev.toolCallId);
      const remote = this.webTools.get(ev.toolName);
      if (remote !== undefined) {
        turn.queue.push({
          kind: 'sandbox_action',
          action: {
            op: 'search',
            summary: `联网工具：${remote.server} / ${remote.tool}`,
            ok: !ev.isError,
          },
        });
        return;
      }
      const sb = this.spec.sandbox;
      if (sb === undefined) return;
      const action = sandboxActionOf(sb, asClaude(ev.toolName, args), {
        is_error: ev.isError,
      });
      if (action !== undefined) turn.queue.push({ kind: 'sandbox_action', action });
      return;
    }
    if (
      ev.type === 'compaction_end' ||
      ev.type === 'auto_retry_start' ||
      ev.type === 'auto_retry_end'
    )
      turn.queue.push({ kind: 'raw', payload: ev });
  }

  private finish(error?: string): void {
    const turn = this.current;
    if (turn === undefined || turn.done) return;
    turn.done = true;
    if (turn.last !== undefined) {
      turn.queue.push({
        kind: 'usage',
        context: turn.last.input + turn.last.cacheRead + turn.last.cacheWrite,
        output: turn.sum.output,
        parts: { ...turn.sum },
        ...(this.model !== undefined ? { limit: this.model.contextWindow } : {}),
      });
    }
    const file = this.session?.sessionFile;
    // 首轮在输入落盘前失败时，不登记一个尚不存在的历史文件。
    if (file !== undefined && this.spec.ephemeral !== true && existsSync(file)) {
      const token = JSON.stringify({ version: 1, file });
      if (token !== this.token) {
        this.token = token;
        turn.queue.push({ kind: 'session', token });
      }
    }
    const reason = error ?? turn.error;
    turn.queue.push(
      reason !== undefined && !turn.stopping
        ? { kind: 'turn_error', reason, notice: reason }
        : { kind: 'turn_end' },
    );
    turn.queue.end();
  }

  async interrupt(): Promise<void> {
    const turn = this.current;
    if (turn === undefined || turn.done) return;
    turn.stopping = true;
    await this.session?.abort();
  }

  close(): Promise<void> {
    this.closed = true;
    this.finish('pi 对话已关闭');
    this.session?.dispose();
    this.session = undefined;
    return Promise.resolve();
  }
}
