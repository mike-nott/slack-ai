/**
 * Remote MCP servers as AI SDK tools. One client per server per turn, tools named
 * `<server>__<tool>`, every call wrapped in safeExecute (timeout, size cap, injection
 * screen). Clients are closed when the turn ends.
 */

import { createMCPClient, type MCPClient } from "@ai-sdk/mcp";
import type { ToolSet } from "ai";
import { safeExecute } from "./safe-execute";
import type { McpServerConfig } from "../types";

export interface McpTools {
  tools: ToolSet;
  /** Servers that failed to connect, with the reason (the turn carries on without them). */
  failed: Array<{ name: string; error: string }>;
  close(): Promise<void>;
}

const NAME_RE = /[^a-zA-Z0-9_-]/g;

export function toolName(server: string, tool: string): string {
  return `${server}__${tool}`.replace(NAME_RE, "_").slice(0, 64);
}

/** MCP CallToolResult to something compact the model can read. */
export function flattenResult(r: any): Record<string, unknown> {
  if (!r || typeof r !== "object" || !Array.isArray(r.content)) return { result: r };
  const texts: string[] = [];
  for (const part of r.content) {
    if (part?.type === "text") texts.push(String(part.text));
    else if (part?.type === "resource" && part.resource?.text) texts.push(String(part.resource.text));
    else if (part?.type === "image") texts.push(`[image returned by the tool: ${part.mimeType ?? "image"}]`);
  }
  const text = texts.join("\n\n");
  if (r.isError) return { error: text || "the tool reported an error" };
  return r.structuredContent ? { result: text, structured: r.structuredContent } : { result: text };
}

export async function connectMcp(
  servers: McpServerConfig[],
  opts: { timeoutMs: number; connectTimeoutMs?: number },
): Promise<McpTools> {
  const clients: MCPClient[] = [];
  const tools: ToolSet = {};
  const failed: McpTools["failed"] = [];
  await Promise.all(
    servers.map(async (s) => {
      try {
        const client = await withTimeout(
          createMCPClient({
            name: "slack-ai",
            transport: { type: "http", url: s.url, headers: s.token ? { Authorization: `Bearer ${s.token}` } : undefined },
          }),
          opts.connectTimeoutMs ?? 15_000,
          `${s.name}: connect`,
        );
        clients.push(client);
        const serverTools = await withTimeout(client.tools(), opts.connectTimeoutMs ?? 15_000, `${s.name}: list tools`);
        for (const [name, t] of Object.entries(serverTools)) {
          const original = t as any;
          tools[toolName(s.name, name)] = {
            ...original,
            description: `[${s.name}] ${original.description ?? ""}`.trim(),
            execute: (input: unknown, callOpts: unknown) =>
              safeExecute(name, async () => flattenResult(await original.execute(input, callOpts)), { timeoutMs: opts.timeoutMs }),
          };
        }
      } catch (err) {
        failed.push({ name: s.name, error: err instanceof Error ? err.message : String(err) });
      }
    }),
  );
  return {
    tools,
    failed,
    async close() {
      await Promise.all(clients.map((c) => c.close().catch(() => {})));
    },
  };
}

/** Connect to one server and list its tool names (the admin page's Test button). */
export async function testServer(s: McpServerConfig): Promise<string[]> {
  const m = await connectMcp([s], { timeoutMs: 10_000 });
  try {
    if (m.failed.length) throw new Error(m.failed[0].error);
    return Object.keys(m.tools).map((n) => n.slice(s.name.length + 2));
  } finally {
    await m.close();
  }
}

function withTimeout<T>(p: Promise<T>, ms: number, label: string): Promise<T> {
  return Promise.race([p, new Promise<never>((_, rej) => setTimeout(() => rej(new Error(`${label} timed out after ${ms / 1000}s`)), ms))]);
}
