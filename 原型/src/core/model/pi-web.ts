// pi 内核的联网：pi 不带联网搜索，接本机配好的 MCP 服务（STUDIUM_PI_MCP 指向的配置文件），
// 格式同 Claude / oh-my-pi 的 mcpServers，每个服务可多一项 tools 只开其中几个工具。
import { readFileSync } from 'node:fs';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import {
  getDefaultEnvironment,
  StdioClientTransport,
} from '@modelcontextprotocol/sdk/client/stdio.js';
import type { ToolDefinition } from '@earendil-works/pi-coding-agent';
import { z } from 'zod';
import { asError } from './codex-rpc.ts';

const serverSchema = z.object({
  command: z.string().min(1),
  args: z.array(z.string()).default([]),
  env: z.record(z.string(), z.string()).default({}),
  /** 只开这几个工具；不写 = 这个服务的全部工具。 */
  tools: z.array(z.string()).optional(),
});
const fileSchema = z.object({ mcpServers: z.record(z.string(), serverSchema) });
type Server = z.infer<typeof serverSchema>;

/** 进程级共用：每个服务一个子进程，第一次要用时起，断了下次再起。 */
export class PiWebTools {
  private readonly servers: Record<string, Server>;
  private readonly clients = new Map<string, Promise<Client>>();

  constructor(file: string | undefined) {
    this.servers =
      file === undefined
        ? {}
        : fileSchema.parse(JSON.parse(readFileSync(file, 'utf8')) as unknown).mcpServers;
  }

  get configured(): boolean {
    return Object.keys(this.servers).length > 0;
  }

  private client(name: string, server: Server): Promise<Client> {
    let pending = this.clients.get(name);
    if (pending === undefined) {
      pending = (async () => {
        const client = new Client({ name: 'studium', version: '1.0.0' });
        client.onclose = () => this.clients.delete(name);
        await client.connect(
          new StdioClientTransport({
            command: server.command,
            args: server.args,
            env: { ...getDefaultEnvironment(), ...server.env },
            stderr: 'ignore',
          }),
        );
        return client;
      })().catch((error: unknown) => {
        this.clients.delete(name);
        throw error;
      });
      this.clients.set(name, pending);
    }
    return pending;
  }

  /** 各服务的工具；起不来的服务跳过并记日志，不挡这一轮。 */
  async tools(): Promise<ToolDefinition[]> {
    const out: ToolDefinition[] = [];
    for (const [name, server] of Object.entries(this.servers)) {
      let listed: Awaited<ReturnType<Client['listTools']>>['tools'];
      try {
        listed = (await (await this.client(name, server)).listTools()).tools;
      } catch (error) {
        console.error(`联网 MCP 服务 ${name} 起不来：`, asError(error).message);
        continue;
      }
      for (const tool of listed) {
        if (server.tools !== undefined && !server.tools.includes(tool.name)) continue;
        out.push({
          name: tool.name,
          label: tool.title ?? tool.name,
          description: tool.description ?? tool.name,
          parameters: {
            ...tool.inputSchema,
            type: 'object',
            properties: tool.inputSchema.properties ?? {},
          },
          execute: async (_id, params, signal) => {
            const client = await this.client(name, server);
            const result = await client.callTool(
              { name: tool.name, arguments: params as Record<string, unknown> },
              undefined,
              signal !== undefined ? { signal } : {},
            );
            const content = Array.isArray(result.content) ? (result.content as unknown[]) : [];
            const text = content
              .map((c) => {
                const item = z
                  .object({ type: z.string(), text: z.string().optional() })
                  .safeParse(c);
                return item.success && item.data.type === 'text'
                  ? (item.data.text ?? '')
                  : JSON.stringify(c);
              })
              .join('\n');
            return {
              content: [{ type: 'text', text }],
              details: undefined,
              isError: result.isError === true,
            };
          },
        });
      }
    }
    return out;
  }

  async close(): Promise<void> {
    const clients = [...this.clients.values()];
    this.clients.clear();
    for (const pending of clients) {
      try {
        await (await pending).close();
      } catch (error) {
        console.error('关闭联网 MCP 服务失败：', asError(error).message);
      }
    }
  }
}
