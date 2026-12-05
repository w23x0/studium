import { ApiConnections, apiModels, API_EFFORTS } from './api-connection.ts';
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import type {
  AccountState,
  ConnectionInput,
  EngineSettings,
  ModelChoice,
  ModelSelection,
} from '../../shared/model-settings.ts';
import type { ConversationKind } from '../../shared/records.ts';
import type { ConversationSpec, ModelAdapter } from './port.ts';
import { ClaudeAgentSdkModel } from './claude-agent-sdk.ts';
import { claudeAuth } from './accounts.ts';
import { mergeProfiles } from './profiles.ts';

export const selectionSchema = z
  .object({
    model: z.string().trim().min(1).optional(),
    effort: z.string().trim().min(1).optional(),
  })
  .strict();

// 兼容旧版带 engine / codex / pi 字段的配置文件：只取 claude 分支，其余忽略。
const stateSchema = z.object({
  apiSessions: z.record(z.string(), z.record(z.string(), selectionSchema)).default({}),
  apiDefaults: z.record(z.string(), selectionSchema).default({}),
  sessions: z
    .record(
      z.string(),
      z.object({
        claude: selectionSchema.optional(),
      }),
    )
    .default({}),
});

/** 用户选择存配置文件；模型记录和续接仍由 Hub 写正本。 */
export class ModelSettings implements ModelAdapter {
  private state: z.infer<typeof stateSchema>;
  private readonly file: string;
  readonly connections: ApiConnections;
  private readonly loginAdapter: ClaudeAgentSdkModel;
  private adapter: ClaudeAgentSdkModel;
  private cachedCatalog: { at: number; value: Promise<ModelChoice[]> } | undefined;
  private knownAccount: string | undefined;
  private accountBusy = false;
  private revision = 0;

  constructor(private readonly root: string) {
    this.connections = new ApiConnections(root);
    this.file = join(root, 'model-settings.json');
    this.state = existsSync(this.file)
      ? stateSchema.parse(JSON.parse(readFileSync(this.file, 'utf8')) as unknown)
      : {
          sessions: {},
          apiSessions: {},
          apiDefaults: {},
        };
    const raw = process.env.STUDIUM_PROFILES;
    const overrides: unknown = raw === undefined ? undefined : JSON.parse(raw);
    this.loginAdapter = new ClaudeAgentSdkModel({
      cwd: root,
      profiles: mergeProfiles(overrides),
      ...(process.env.STUDIUM_CLAUDE_MODEL !== undefined
        ? { model: process.env.STUDIUM_CLAUDE_MODEL }
        : {}),
    });
    this.adapter = this.loginAdapter;
    this.updateAdapter();
  }

  private updateAdapter(): void {
    const api = this.connections.api();
    this.adapter =
      api === undefined ? this.loginAdapter : new ClaudeAgentSdkModel({ cwd: this.root, api });
  }

  setConnection(input: ConnectionInput): void {
    this.connections.save(input);
    this.updateAdapter();
    this.cachedCatalog = undefined;
    this.revision++;
    this.onChange?.();
  }

  onChange: (() => void) | undefined;

  get name(): string {
    return this.adapter.name;
  }
  get disclosure() {
    return this.adapter.disclosure;
  }

  selection(sessionId: string, kind: ConversationKind) {
    const adapter = this.adapter;
    const connection = this.connections.scope();
    const scope = `claude:${connection ?? 'login'}`;
    const profile =
      connection === undefined
        ? {
            ...adapter.disclosure.profiles[kind],
            ...this.state.sessions[sessionId]?.claude,
          }
        : { ...this.state.apiDefaults[scope], ...this.state.apiSessions[scope]?.[sessionId] };
    if (profile.model === undefined && adapter.disclosure.defaultModel !== undefined)
      profile.model = adapter.disclosure.defaultModel;
    return {
      adapter,
      ...(connection !== undefined ? { connection } : {}),
      ...(profile.model !== undefined ? { model: profile.model } : {}),
      ...(profile.effort !== undefined ? { effort: profile.effort } : {}),
      key: JSON.stringify(['claude', profile, this.revision, this.connections.view().revision]),
    };
  }

  open(spec: ConversationSpec) {
    const selected = this.selection(
      spec.session?.id ?? '',
      spec.profile ?? spec.session?.kind ?? 'main',
    );
    return selected.adapter.open({
      ...spec,
      ...(selected.model !== undefined ? { model: selected.model } : {}),
      ...(selected.effort !== undefined ? { effort: selected.effort } : {}),
    });
  }

  quota() {
    if (this.connections.view().mode === 'api') return Promise.resolve(undefined);
    return this.adapter.quota();
  }

  private save(next: typeof this.state): void {
    const temp = `${this.file}.tmp`;
    writeFileSync(temp, `${JSON.stringify(next, null, 2)}\n`, { mode: 0o600 });
    renameSync(temp, this.file);
    this.state = next;
  }

  catalog(): Promise<ModelChoice[]> {
    if (this.cachedCatalog !== undefined && Date.now() - this.cachedCatalog.at < 60_000)
      return this.cachedCatalog.value;
    const api = this.connections.api();
    const value = (api !== undefined ? apiModels(api) : this.loginAdapter.catalog()).catch(
      (error: unknown) => {
        this.cachedCatalog = undefined;
        throw error;
      },
    );
    this.cachedCatalog = { at: Date.now(), value };
    return value;
  }

  async setSelection(
    sessionId: string,
    selection: ModelSelection,
    revision?: string,
  ): Promise<void> {
    const initialRevision = this.connections.view().revision;
    if (revision !== initialRevision) throw new Error('连接配置已改变，请刷新后重试');
    const connection = this.connections.scope();
    if (selection.model !== undefined && selection.effort === undefined)
      selection = { ...selection, effort: 'default' };
    if (selection.model !== undefined || selection.effort !== undefined) {
      const models =
        connection === undefined
          ? await this.catalog()
          : selection.model !== undefined
            ? [
                {
                  id: selection.model,
                  resolvedModel: selection.model,
                  efforts: API_EFFORTS,
                },
              ]
            : [];
      const model = models.find(
        (m) => m.id === selection.model || m.resolvedModel === selection.model,
      );
      if (model === undefined) throw new Error('请选择当前提供的模型');
      if (
        selection.effort !== undefined &&
        selection.effort !== 'default' &&
        !model.efforts.includes(selection.effort)
      )
        throw new Error('这个模型不支持所选思考强度');
    }
    if (initialRevision !== this.connections.view().revision)
      throw new Error('连接配置已改变，请刷新后重试');
    if (connection !== undefined) {
      const scope = `claude:${connection}`;
      this.save({
        ...this.state,
        apiSessions: {
          ...this.state.apiSessions,
          [scope]: { ...this.state.apiSessions[scope], [sessionId]: selection },
        },
        apiDefaults:
          this.state.apiDefaults[scope] === undefined && selection.model !== undefined
            ? { ...this.state.apiDefaults, [scope]: { model: selection.model, effort: 'default' } }
            : this.state.apiDefaults,
      });
      return;
    }
    this.save({
      ...this.state,
      sessions: {
        ...this.state.sessions,
        [sessionId]: { claude: selection },
      },
    });
  }

  async settings(): Promise<EngineSettings> {
    let account: AccountState;
    if (this.connections.view().mode === 'api') {
      account = { loggedIn: false };
    } else {
      try {
        account = await claudeAuth('status');
        const fingerprint = JSON.stringify([account.loggedIn, account.label]);
        const before = this.knownAccount;
        this.knownAccount = fingerprint;
        if (before !== undefined && before !== fingerprint) {
          this.revision++;
          this.cachedCatalog = undefined;
          this.onChange?.();
        }
      } catch (error) {
        account = {
          loggedIn: false,
          error: error instanceof Error ? error.message : String(error),
        };
      }
    }
    return {
      account,
      connection: this.connections.view(),
    };
  }

  async accountAction(action: 'login' | 'logout'): Promise<void> {
    if (this.accountBusy) throw new Error('账号操作正在进行，请稍后重试');
    this.accountBusy = true;
    try {
      if (action !== 'logout')
        throw new Error('请在核心所在电脑执行 claude auth login，再刷新登录状态');
      await claudeAuth('logout');
      this.revision++;
      this.cachedCatalog = undefined;
    } finally {
      this.accountBusy = false;
    }
  }

  close(): Promise<void> {
    return Promise.resolve();
  }
}
