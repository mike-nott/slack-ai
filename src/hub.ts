/**
 * Hub: the single Durable Object holding every bot, setting, MCP server and usage row.
 * It checks Slack signatures, routes events to ThreadAgents, and serves the admin API.
 * The logic lives in HubCore (src/core.ts); this class wires it to the runtime.
 */

import { DurableObject } from "cloudflare:workers";
import { generateText } from "ai";
import { HubCore } from "./core";
import { slackApi } from "./slack/client";
import { verifySlackSignature } from "./slack/verify";
import type { SlackEnvelope } from "./slack/events";
import { buildManifest, createAppLink } from "./slack/manifest";
import { getModel, listModels } from "./agent/model";
import { buildInstructions } from "./agent/prompt";
import { testServer } from "./tools/mcp";
import { threadStub } from "./thread";
import { PROVIDERS, type Env, type Provider, type TurnReport, type TurnSetup } from "./types";

export type VerifyResult = { kind: "ok"; envelope: SlackEnvelope } | { kind: "challenge"; challenge: string } | { kind: "reject" };

export class Hub extends DurableObject<Env> {
  private core: HubCore;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    if (!env.ENCRYPTION_KEY) throw new Error("ENCRYPTION_KEY is not set (npx wrangler secret put ENCRYPTION_KEY)");
    this.core = new HubCore({
      sql: ctx.storage.sql,
      slack: slackApi,
      encryptionKey: env.ENCRYPTION_KEY,
      turns: {
        enqueue: (job) => threadStub(env, job.slug, job.channel, job.root).enqueue(job),
        cancel: (slug, channel, root) => threadStub(env, slug, channel, root).cancel(),
      },
    });
  }

  async verifySlack(slug: string, ts: string, sig: string, raw: string): Promise<VerifyResult> {
    if (!this.core.botExists(slug)) return { kind: "reject" };
    const secret = await this.core.signingSecret(slug);
    let body: SlackEnvelope;
    try {
      body = JSON.parse(raw);
    } catch {
      return { kind: "reject" };
    }
    // Slack checks the events URL when the app is created, before we have its signing secret.
    if (!secret) return body.type === "url_verification" && body.challenge ? { kind: "challenge", challenge: body.challenge } : { kind: "reject" };
    if (!(await verifySlackSignature(secret, ts, raw, sig))) return { kind: "reject" };
    if (body.type === "url_verification" && body.challenge) return { kind: "challenge", challenge: body.challenge };
    return { kind: "ok", envelope: body };
  }

  async handleSlackEvent(slug: string, envelope: SlackEnvelope): Promise<void> {
    await this.core.handleEvent(slug, envelope);
  }

  async turnSetup(slug: string): Promise<TurnSetup | undefined> {
    return this.core.turnSetup(slug);
  }

  async turnDone(report: TurnReport, model: string): Promise<void> {
    await this.core.onTurnDone(report, model);
  }

  /** Admin API. `origin` and `base` build the Slack events URL. */
  async api(method: string, path: string, search: string, body: any, origin: string, base: string): Promise<{ status: number; json: string }> {
    const r = await this.route(method, path, search, body, origin, base);
    return { status: r.status, json: JSON.stringify(r.data) };
  }

  private async route(method: string, path: string, search: string, body: any, origin: string, base: string): Promise<{ status: number; data: unknown }> {
    const q = new URLSearchParams(search);
    try {
      switch (`${method} ${path}`) {
        case "GET /api/state":
          return ok({ ...this.core.state(), eventsBase: `${origin}${base}/slack/` });
        case "POST /api/bots":
          await this.core.saveBot(body);
          this.core.invalidate(body.slug);
          return ok({ saved: true });
        case "POST /api/bots/delete":
          this.core.deleteBot(String(body.slug));
          this.core.invalidate(String(body.slug));
          return ok({ deleted: true });
        case "POST /api/bots/connect":
          await this.core.connectSlack(String(body.slug), String(body.token ?? ""), String(body.signing_secret ?? ""));
          return ok({ connected: true });
        case "POST /api/bots/test":
          return ok(await this.testBot(String(body.slug)));
        case "GET /api/manifest": {
          const slug = q.get("slug") ?? "";
          const st = this.core.state().bots.find((b) => b.slug === slug);
          if (!st) return fail(`No bot called ${slug}`);
          const manifest = buildManifest(st, `${origin}${base}/slack/${slug}`);
          return ok({ manifest, link: createAppLink(manifest) });
        }
        case "POST /api/providers":
          await this.core.saveProvider(body);
          return ok({ saved: true });
        case "POST /api/providers/delete":
          this.core.deleteProvider(String(body.name));
          return ok({ deleted: true });
        case "POST /api/models": {
          // Models for a saved provider, a saved bot (its own key or its provider's), or a key being typed in.
          const typed = String(body.api_key ?? "").trim();
          let access: { kind: Provider; base_url: string; api_key: string } | undefined;
          if (typed) {
            const saved = body.provider ? await this.core.providerAccess(String(body.provider)) : undefined;
            const kind = (saved?.kind ?? body.kind ?? body.provider) as Provider;
            if (!PROVIDERS.includes(kind)) return fail("Choose a provider first");
            access = { kind, base_url: String(body.base_url ?? saved?.base_url ?? ""), api_key: typed };
          } else if (body.slug) {
            const k = await this.core.botApiKey(String(body.slug));
            if (k) access = { kind: k.provider, base_url: k.base_url, api_key: k.api_key };
          }
          if (!access && body.provider) access = await this.core.providerAccess(String(body.provider));
          if (!access) return fail("Add the provider's API key under Providers first");
          return ok({ models: await listModels(access.kind, access.api_key, access.base_url) });
        }
        case "POST /api/servers":
          await this.core.saveServer(body);
          return ok({ saved: true });
        case "POST /api/servers/delete":
          this.core.deleteServer(String(body.name));
          return ok({ deleted: true });
        case "POST /api/servers/test": {
          const s = await this.core.serverConfig(String(body.name));
          if (!s) return fail(`No server called ${body.name}`);
          return ok({ tools: await testServer(s) });
        }
        case "POST /api/settings":
          this.core.setSettings(body ?? {});
          return ok({ saved: true });
        case "GET /api/prompt-preview": {
          const setup = await this.core.turnSetup(q.get("slug") ?? "");
          if (!setup) return fail("Connect this bot to Slack first");
          return ok({ prompt: previewPrompt(setup) });
        }
        default:
          return { status: 404, data: { error: "not found" } };
      }
    } catch (err) {
      return fail(err instanceof Error ? err.message : String(err));
    }
  }

  /** Checks both halves: the Slack token and a one-word model call. */
  private async testBot(slug: string) {
    const k = await this.core.botApiKey(slug);
    if (!k) return { error: `No bot called ${slug}` };
    const st = this.core.state().bots.find((b) => b.slug === slug)!;
    const result: Record<string, unknown> = {};
    const bot = await this.core.getBot(slug);
    if (bot) {
      const auth = await slackApi.call(bot.token, "auth.test", {});
      result.slack = auth.ok ? `connected as @${auth.user} in ${auth.team}` : `Slack error: ${auth.error}`;
    } else {
      result.slack = "not connected yet";
    }
    const started = Date.now();
    try {
      const { model, providerOptions } = getModel({ provider: k.provider, model: st.model, effort: "auto", api_key: k.api_key, base_url: k.base_url });
      const r = await generateText({ model, prompt: "Reply with the single word: OK", providerOptions, maxRetries: 0 });
      result.model = `${st.model} replied "${r.text.trim().slice(0, 40)}" in ${((Date.now() - started) / 1000).toFixed(1)}s`;
    } catch (err) {
      result.model = `Model error: ${(err instanceof Error ? err.message : String(err)).slice(0, 300)}`;
    }
    return result;
  }
}

/** The prompt as the bot would see it at the top of a normal turn. */
export function previewPrompt(setup: TurnSetup): string {
  return buildInstructions(setup, { servers: setup.mcp.map((s) => s.name), failed: [], discuss: false, now: new Date() });
}

const ok = (data: unknown) => ({ status: 200, data });
const fail = (error: string) => ({ status: 400, data: { error } });
