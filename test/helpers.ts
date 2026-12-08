import { DatabaseSync } from "node:sqlite";
import { HubCore, type Sql, type Turns } from "../src/core";
import type { SlackApi, SlackResponse } from "../src/slack/client";
import type { SlackEnvelope, SlackEvent } from "../src/slack/events";
import type { TurnJob, TurnReport } from "../src/types";

/** node:sqlite with the same exec() shape as Durable Object SqlStorage. */
export function memorySql(): Sql {
  const db = new DatabaseSync(":memory:");
  return {
    exec(query: string, ...bindings: unknown[]) {
      const stmt = db.prepare(query);
      const rows = stmt.columns().length ? (stmt.all(...(bindings as any[])) as any[]) : (stmt.run(...(bindings as any[])), []);
      return { toArray: () => rows };
    },
  };
}

export const KEY = btoa(String.fromCharCode(...new Uint8Array(32).fill(7)));

/** Bots in the fake workspace: token → identity. */
export const IDS: Record<string, { user: string; bot: string; app: string }> = {
  "xoxb-opus": { user: "UOPUS", bot: "BOPUS", app: "AOPUS" },
  "xoxb-neon": { user: "UNEON", bot: "BNEON", app: "ANEON" },
  "xoxb-sol": { user: "USOL", bot: "BSOL", app: "ASOL" },
};

export class FakeSlack implements SlackApi {
  calls: Array<{ token: string; method: string; args: Record<string, any> }> = [];
  private ts = 2000;
  /** conversations.replies / history results, keyed by channel. */
  history: Record<string, any[]> = {};
  async call(token: string, method: string, args: Record<string, unknown>): Promise<SlackResponse> {
    this.calls.push({ token, method, args: args as Record<string, any> });
    const id = IDS[token];
    switch (method) {
      case "auth.test":
        return id ? { ok: true, user_id: id.user, bot_id: id.bot, team_id: "T1", team: "Acme", user: token.slice(5) } : { ok: false, error: "invalid_auth" };
      case "bots.info":
        return { ok: true, bot: { app_id: id?.app ?? "A?" } };
      case "users.info":
        return { ok: true, user: { profile: { display_name: args.user === "UALEX" ? "Alex" : "someone" } } };
      case "chat.postMessage":
        return { ok: true, ts: `${++this.ts}.000100` };
      case "conversations.replies":
        return { ok: true, messages: this.history[String(args.channel)] ?? [] };
      case "conversations.history":
        return { ok: true, messages: [...(this.history[String(args.channel)] ?? [])].reverse() };
      default:
        return { ok: true };
    }
  }
  named(method: string) {
    return this.calls.filter((c) => c.method === method);
  }
}

export class FakeTurns implements Turns {
  jobs: TurnJob[] = [];
  cancelled: string[] = [];
  async enqueue(job: TurnJob) {
    this.jobs.push(job);
  }
  async cancel(slug: string, channel: string, root: string) {
    this.cancelled.push(`${slug}:${channel}:${root}`);
  }
}

export async function setup() {
  const slack = new FakeSlack();
  const turns = new FakeTurns();
  let now = Date.UTC(2026, 11, 8, 12);
  const core = new HubCore({ sql: memorySql(), slack, turns, encryptionKey: KEY, now: () => now });
  await core.saveProvider({ name: "anthropic", api_key: "key-anthropic" });
  await core.saveProvider({ name: "google", api_key: "key-google" });
  await core.saveProvider({ name: "openai", api_key: "key-openai" });
  for (const [slug, provider, model] of [
    ["opus", "anthropic", "claude-opus-5-5"],
    ["neon", "google", "gemini-4-neon"],
    ["sol", "openai", "gpt-6.2-sol"],
  ]) {
    await core.saveBot({ slug, provider, model });
    await core.connectSlack(slug, `xoxb-${slug}`, `secret-${slug}`);
  }
  slack.calls = [];
  return { core, slack, turns, advance: (ms: number) => (now += ms) };
}

let tsCounter = 100;
export function nextTs() {
  return `${++tsCounter}.000100`;
}

export function envelope(e: Partial<SlackEvent>): SlackEnvelope {
  return {
    type: "event_callback",
    event: { type: "message", channel: "C1", channel_type: "channel", ts: nextTs(), user: "UALEX", text: "<@UOPUS> hello", ...e } as SlackEvent,
  };
}

export function report(job: TurnJob, extra: Partial<TurnReport> = {}): TurnReport {
  return {
    job,
    ok: true,
    replyTs: nextTs(),
    text: "an answer",
    endDiscussion: false,
    cancelled: false,
    usage: { input: 1000, cached: 0, write: 0, output: 500 },
    cost: 0.01,
    tools: [],
    durationMs: 1000,
    ...extra,
  };
}
