/**
 * HubCore: everything the Hub Durable Object does, free of the Workers runtime so it
 * runs under Node in tests. Storage is the DO's SQLite (injected as `Sql`), Slack is
 * injected as `SlackApi`, and model turns are handed to `Turns`.
 */

import { decrypt, encrypt } from "./crypto";
import type { SlackApi } from "./slack/client";
import { isRoutableMessage, mentions, withoutMentions, type SlackEnvelope, type SlackEvent } from "./slack/events";
import { DEFAULT_PROMPT } from "./agent/prompt";
import { defaultPrices } from "./agent/pricing";
import {
  EFFORTS,
  PROVIDERS,
  type BotConfig,
  type Effort,
  type McpServerConfig,
  type Prices,
  type Provider,
  type TurnJob,
  type TurnReport,
  type TurnSetup,
} from "./types";

export interface Sql {
  exec(query: string, ...bindings: unknown[]): { toArray(): any[] };
}

export interface Turns {
  enqueue(job: TurnJob): Promise<void>;
  cancel(slug: string, channel: string, root: string): Promise<void>;
}

export interface Deps {
  sql: Sql;
  slack: SlackApi;
  encryptionKey: string;
  turns: Turns;
  now?: () => number;
}

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS bots (
    slug TEXT PRIMARY KEY, display_name TEXT NOT NULL, provider TEXT NOT NULL, model TEXT NOT NULL,
    effort TEXT NOT NULL DEFAULT 'auto', base_url TEXT NOT NULL DEFAULT '',
    api_key_enc TEXT, api_key_hint TEXT, token_enc TEXT, secret_enc TEXT,
    app_id TEXT, team_id TEXT, team_name TEXT, bot_user_id TEXT, bot_id TEXT,
    price_in REAL NOT NULL DEFAULT 0, price_cached REAL NOT NULL DEFAULT 0, price_write REAL NOT NULL DEFAULT 0, price_out REAL NOT NULL DEFAULT 0,
    monthly_cap REAL NOT NULL DEFAULT 0, enabled INTEGER NOT NULL DEFAULT 1, instructions TEXT NOT NULL DEFAULT '',
    position INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS providers (
    name TEXT PRIMARY KEY, kind TEXT NOT NULL, base_url TEXT NOT NULL DEFAULT '',
    api_key_enc TEXT, api_key_hint TEXT, created_at INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS mcp_servers (
    name TEXT PRIMARY KEY, url TEXT NOT NULL, token_enc TEXT, token_hint TEXT,
    enabled INTEGER NOT NULL DEFAULT 1, bots TEXT NOT NULL DEFAULT '*', created_at INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS seen (key TEXT PRIMARY KEY, at INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS threads (
    channel TEXT NOT NULL, root TEXT NOT NULL, bot_streak INTEGER NOT NULL DEFAULT 0, paused INTEGER NOT NULL DEFAULT 0,
    last_bot TEXT, discuss TEXT, updated_at INTEGER NOT NULL, PRIMARY KEY (channel, root))`,
  `CREATE TABLE IF NOT EXISTS usage (
    id INTEGER PRIMARY KEY AUTOINCREMENT, ts INTEGER NOT NULL, bot TEXT NOT NULL, user TEXT, channel TEXT, root TEXT,
    model TEXT, tokens_in INTEGER, tokens_cached INTEGER, tokens_write INTEGER, tokens_out INTEGER,
    cost REAL NOT NULL DEFAULT 0, tools TEXT, ok INTEGER NOT NULL DEFAULT 1, detail TEXT)`,
  `CREATE INDEX IF NOT EXISTS usage_bot_ts ON usage (bot, ts)`,
];

const SEEN_TTL_MS = 2 * 24 * 3600 * 1000;
const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,30}$/;
const SERVER_RE = /^[a-z0-9][a-z0-9_-]{0,30}$/;
const PROVIDER_RE = /^[a-z0-9][a-z0-9-]{0,30}$/;
/** Built-in providers whose name is also their kind. */
const BUILTIN: Provider[] = ["anthropic", "openai", "google", "ollama"];
const DISCUSS_RE = /\b(discuss|debate)\b/i;
const STOP_RE = /^(stop|stop it|stop please|please stop)[.!]*$/i;

export const SETTING_DEFAULTS = {
  prompt: DEFAULT_PROMPT,
  access_mode: "everyone", // everyone | allowlist
  allowlist: "", // comma-separated Slack user ids
  bot_turn_cap: "6",
  history_depth: "30",
  max_steps: "16",
  tool_timeout_sec: "300",
  turn_cost_cap: "5",
  workspace: "",
};
export type SettingKey = keyof typeof SETTING_DEFAULTS;

interface ProviderRow {
  name: string;
  kind: Provider;
  base_url: string;
  api_key_enc: string | null;
  api_key_hint: string | null;
}

interface BotRow {
  slug: string;
  display_name: string;
  /** A provider's name (see the providers table). */
  provider: string;
  model: string;
  effort: Effort;
  base_url: string;
  api_key_enc: string | null;
  api_key_hint: string | null;
  token_enc: string | null;
  secret_enc: string | null;
  app_id: string | null;
  team_id: string | null;
  team_name: string | null;
  bot_user_id: string | null;
  bot_id: string | null;
  price_in: number;
  price_cached: number;
  price_write: number;
  price_out: number;
  monthly_cap: number;
  enabled: number;
  instructions: string;
  position: number;
  created_at: number;
}

/** Discuss state for one thread: who is in it, whose turn is next, how many turns remain. */
interface DiscussState {
  bots: string[];
  /** Bots whose round-1 answer hasn't arrived yet. */
  pending: string[];
  next: number;
  left: number;
}

export interface BotInput {
  slug: string;
  display_name?: string;
  provider?: string;
  model?: string;
  effort?: string;
  base_url?: string;
  api_key?: string;
  price_in?: number | string;
  price_cached?: number | string;
  price_write?: number | string;
  price_out?: number | string;
  monthly_cap?: number | string;
  enabled?: boolean;
  instructions?: string;
}

export class HubCore {
  private sql: Sql;
  private slack: SlackApi;
  private key: string;
  private turns: Turns;
  private now: () => number;

  constructor(deps: Deps) {
    this.sql = deps.sql;
    this.slack = deps.slack;
    this.key = deps.encryptionKey;
    this.turns = deps.turns;
    this.now = deps.now ?? (() => Date.now());
    for (const s of SCHEMA) this.sql.exec(s);
  }

  private rows<T = any>(q: string, ...b: unknown[]): T[] {
    return this.sql.exec(q, ...b).toArray() as T[];
  }
  private row<T = any>(q: string, ...b: unknown[]): T | undefined {
    return this.rows<T>(q, ...b)[0];
  }

  // ---------- settings ----------

  getSetting(k: SettingKey): string {
    return this.row<{ value: string }>(`SELECT value FROM settings WHERE key=?`, k)?.value ?? SETTING_DEFAULTS[k];
  }
  private num(k: SettingKey): number {
    const n = Number(this.getSetting(k));
    return Number.isFinite(n) ? n : Number(SETTING_DEFAULTS[k]);
  }
  setSettings(values: Partial<Record<string, string>>) {
    for (const [k, v] of Object.entries(values)) {
      if (!(k in SETTING_DEFAULTS) || v === undefined) continue;
      if (["bot_turn_cap", "history_depth", "max_steps", "tool_timeout_sec", "turn_cost_cap"].includes(k) && !Number.isFinite(Number(v)))
        throw new Error(`${k} must be a number`);
      if (k === "access_mode" && v !== "everyone" && v !== "allowlist") throw new Error("access_mode must be everyone or allowlist");
      if (k === "prompt" && v.trim() === "") {
        this.sql.exec(`DELETE FROM settings WHERE key='prompt'`); // empty = back to the default
        continue;
      }
      this.sql.exec(`INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value`, k, v);
    }
  }

  // ---------- bots ----------

  async saveBot(input: BotInput): Promise<void> {
    const slug = String(input.slug ?? "").trim().toLowerCase();
    if (!SLUG_RE.test(slug)) throw new Error("Bot name: lower-case letters, digits and dashes, up to 31 characters");
    const existing = this.row<BotRow>(`SELECT * FROM bots WHERE slug=?`, slug);
    const provider = String(input.provider ?? existing?.provider ?? "").trim().toLowerCase();
    const prov = this.row<ProviderRow>(`SELECT * FROM providers WHERE name=?`, provider);
    const kind: Provider | undefined = prov?.kind ?? (BUILTIN.includes(provider as Provider) ? (provider as Provider) : undefined);
    if (!kind) throw new Error(`Unknown provider "${provider}". Add it under Providers first.`);
    const model = String(input.model ?? existing?.model ?? "").trim();
    if (!model) throw new Error("Model is required");
    const effort = (input.effort || existing?.effort || "auto") as Effort;
    if (!EFFORTS.includes(effort)) throw new Error(`Effort must be one of ${EFFORTS.join(", ")}`);
    const base_url = "";
    const apiKey = (input.api_key ?? "").trim();
    if (!apiKey && !existing?.api_key_enc && !prov?.api_key_enc) throw new Error(`Add an API key for ${provider} under Providers, or give this bot its own key`);
    const defaults = defaultPrices(kind, model);
    const price = (v: unknown, fallback: number) => {
      if (v === undefined || v === "") return fallback;
      const n = Number(v);
      if (!Number.isFinite(n) || n < 0) throw new Error("Prices and caps must be numbers of 0 or more");
      return n;
    };
    const modelChanged = existing && existing.model !== model;
    const base = modelChanged || !existing ? defaults : { input: existing.price_in, cached: existing.price_cached, write: existing.price_write, output: existing.price_out };
    const p: Prices = {
      input: price(input.price_in, base.input),
      cached: price(input.price_cached, base.cached),
      write: price(input.price_write, base.write),
      output: price(input.price_out, base.output),
    };
    const cap = price(input.monthly_cap, existing?.monthly_cap ?? 0);
    const display = String(input.display_name ?? existing?.display_name ?? slug).trim() || slug;
    const enabled = input.enabled === undefined ? (existing?.enabled ?? 1) : input.enabled ? 1 : 0;
    const instructions = String(input.instructions ?? existing?.instructions ?? "");
    const keyEnc = apiKey ? await encrypt(this.key, apiKey) : (existing?.api_key_enc ?? null);
    const keyHint = apiKey ? apiKey.slice(-4) : (existing?.api_key_hint ?? null);
    if (existing) {
      this.sql.exec(
        `UPDATE bots SET display_name=?, provider=?, model=?, effort=?, base_url=?, api_key_enc=?, api_key_hint=?,
         price_in=?, price_cached=?, price_write=?, price_out=?, monthly_cap=?, enabled=?, instructions=? WHERE slug=?`,
        display, provider, model, effort, base_url, keyEnc, keyHint, p.input, p.cached, p.write, p.output, cap, enabled, instructions, slug,
      );
    } else {
      const pos = (this.row<{ n: number }>(`SELECT COALESCE(MAX(position), 0) + 1 AS n FROM bots`)?.n ?? 1);
      this.sql.exec(
        `INSERT INTO bots (slug, display_name, provider, model, effort, base_url, api_key_enc, api_key_hint,
         price_in, price_cached, price_write, price_out, monthly_cap, enabled, instructions, position, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        slug, display, provider, model, effort, base_url, keyEnc, keyHint, p.input, p.cached, p.write, p.output, cap, enabled, instructions, pos, this.now(),
      );
    }
  }

  deleteBot(slug: string) {
    this.sql.exec(`DELETE FROM bots WHERE slug=?`, slug);
  }

  /** Store the Slack app's bot token and signing secret, after checking the token works. */
  async connectSlack(slug: string, token: string, signingSecret: string): Promise<void> {
    const bot = this.row<BotRow>(`SELECT * FROM bots WHERE slug=?`, slug);
    if (!bot) throw new Error(`No bot called ${slug}`);
    token = token.trim();
    signingSecret = signingSecret.trim();
    if (!token.startsWith("xoxb-")) throw new Error("The bot token starts with xoxb-");
    if (!signingSecret) throw new Error("The signing secret is required");
    const auth = await this.slack.call(token, "auth.test", {});
    if (!auth.ok) throw new Error(`Slack rejected the token: ${auth.error}`);
    const info = await this.slack.call(token, "bots.info", { bot: auth.bot_id });
    const other = this.row<{ slug: string }>(`SELECT slug FROM bots WHERE bot_user_id=? AND slug<>?`, auth.user_id, slug);
    if (other) throw new Error(`That token belongs to the Slack app already connected to ${other.slug}`);
    this.sql.exec(
      `UPDATE bots SET token_enc=?, secret_enc=?, app_id=?, team_id=?, team_name=?, bot_user_id=?, bot_id=? WHERE slug=?`,
      await encrypt(this.key, token), await encrypt(this.key, signingSecret), info.bot?.app_id ?? null,
      auth.team_id ?? null, auth.team ?? null, auth.user_id ?? null, auth.bot_id ?? null, slug,
    );
    this.cache.delete(slug);
  }

  private cache = new Map<string, BotConfig & { secret: string }>();

  /** Decrypted config of a bot that has a Slack app connected. */
  async getBot(slug: string): Promise<(BotConfig & { secret: string }) | undefined> {
    const hit = this.cache.get(slug);
    if (hit) return hit;
    const r = this.row<BotRow>(`SELECT * FROM bots WHERE slug=?`, slug);
    if (!r || !r.token_enc || !r.secret_enc) return undefined;
    const access = await this.resolveAccess(r);
    if (!access) return undefined;
    const cfg = {
      slug: r.slug,
      display_name: r.display_name,
      provider: access.kind,
      provider_name: r.provider,
      model: r.model,
      effort: r.effort,
      base_url: access.base_url,
      api_key: access.api_key,
      token: await decrypt(this.key, r.token_enc),
      secret: await decrypt(this.key, r.secret_enc),
      bot_user_id: r.bot_user_id ?? "",
      bot_id: r.bot_id ?? "",
      prices: { input: r.price_in, cached: r.price_cached, write: r.price_write, output: r.price_out },
      instructions: r.instructions,
    };
    this.cache.set(slug, cfg);
    return cfg;
  }

  /** Called after any bot change so the next lookup re-reads the row. */
  invalidate(slug?: string) {
    if (slug) this.cache.delete(slug);
    else this.cache.clear();
  }

  botExists(slug: string): boolean {
    return Boolean(this.row(`SELECT 1 FROM bots WHERE slug=?`, slug));
  }

  /** The kind, base URL and key a bot calls its model with: its own key, else its provider's. */
  private async resolveAccess(r: BotRow): Promise<{ kind: Provider; base_url: string; api_key: string } | undefined> {
    const prov = this.row<ProviderRow>(`SELECT * FROM providers WHERE name=?`, r.provider);
    const kind = prov?.kind ?? (BUILTIN.includes(r.provider as Provider) ? (r.provider as Provider) : undefined);
    const enc = r.api_key_enc ?? prov?.api_key_enc;
    if (!kind || !enc) return undefined;
    return { kind, base_url: prov?.base_url ?? "", api_key: await decrypt(this.key, enc) };
  }

  async botApiKey(slug: string): Promise<{ provider: Provider; base_url: string; api_key: string } | undefined> {
    const r = this.row<BotRow>(`SELECT * FROM bots WHERE slug=?`, slug);
    if (!r) return undefined;
    const a = await this.resolveAccess(r);
    return a && { provider: a.kind, base_url: a.base_url, api_key: a.api_key };
  }

  // ---------- providers ----------

  async saveProvider(input: { name: string; kind?: string; base_url?: string; api_key?: string }): Promise<void> {
    const name = String(input.name ?? "").trim().toLowerCase();
    if (!PROVIDER_RE.test(name)) throw new Error("Provider name: lower-case letters, digits and dashes");
    const existing = this.row<ProviderRow>(`SELECT * FROM providers WHERE name=?`, name);
    const kind = (BUILTIN.includes(name as Provider) ? name : (input.kind ?? existing?.kind ?? "openai-compatible")) as Provider;
    if (!PROVIDERS.includes(kind)) throw new Error(`Type must be one of ${PROVIDERS.join(", ")}`);
    const base_url = kind === "openai-compatible" ? String(input.base_url ?? existing?.base_url ?? "").trim().replace(/\/+$/, "") : "";
    if (kind === "openai-compatible" && !/^https:\/\//.test(base_url)) throw new Error("An OpenAI-compatible provider needs an https base URL, such as https://openrouter.ai/api/v1");
    const apiKey = (input.api_key ?? "").trim();
    if (!apiKey && !existing?.api_key_enc) throw new Error("API key is required");
    const enc = apiKey ? await encrypt(this.key, apiKey) : existing!.api_key_enc;
    const hint = apiKey ? apiKey.slice(-4) : existing!.api_key_hint;
    this.sql.exec(
      `INSERT INTO providers (name, kind, base_url, api_key_enc, api_key_hint, created_at) VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(name) DO UPDATE SET kind=excluded.kind, base_url=excluded.base_url, api_key_enc=excluded.api_key_enc, api_key_hint=excluded.api_key_hint`,
      name, kind, base_url, enc, hint, this.now(),
    );
    this.invalidate();
  }

  /** A provider's kind, base URL and key (for listing its models). */
  async providerAccess(name: string): Promise<{ kind: Provider; base_url: string; api_key: string } | undefined> {
    const p = this.row<ProviderRow>(`SELECT * FROM providers WHERE name=?`, name);
    if (!p?.api_key_enc) return undefined;
    return { kind: p.kind, base_url: p.base_url, api_key: await decrypt(this.key, p.api_key_enc) };
  }

  deleteProvider(name: string) {
    const users = this.rows<{ slug: string }>(`SELECT slug FROM bots WHERE provider=? AND api_key_enc IS NULL`, name);
    if (users.length) throw new Error(`These bots use ${name}'s key: ${users.map((u) => u.slug).join(", ")}. Move or delete them first.`);
    this.sql.exec(`DELETE FROM providers WHERE name=?`, name);
    this.invalidate();
  }

  private enabledBots(): BotRow[] {
    return this.rows<BotRow>(`SELECT * FROM bots WHERE enabled=1 AND bot_user_id IS NOT NULL ORDER BY position, slug`);
  }

  // ---------- MCP servers ----------

  async saveServer(input: { name: string; url?: string; token?: string; enabled?: boolean; bots?: string }) {
    const name = String(input.name ?? "").trim().toLowerCase();
    if (!SERVER_RE.test(name)) throw new Error("Server name: lower-case letters, digits, dashes and underscores");
    const existing = this.row<any>(`SELECT * FROM mcp_servers WHERE name=?`, name);
    const url = String(input.url ?? existing?.url ?? "").trim();
    if (!/^https?:\/\//.test(url)) throw new Error("The MCP server URL must start with https://");
    const token = (input.token ?? "").trim();
    const tokenEnc = token ? await encrypt(this.key, token) : (existing?.token_enc ?? null);
    const hint = token ? token.slice(-4) : (existing?.token_hint ?? null);
    const enabled = input.enabled === undefined ? (existing?.enabled ?? 1) : input.enabled ? 1 : 0;
    const bots = normaliseBotList(input.bots ?? existing?.bots ?? "*");
    this.sql.exec(
      `INSERT INTO mcp_servers (name, url, token_enc, token_hint, enabled, bots, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(name) DO UPDATE SET url=excluded.url, token_enc=excluded.token_enc, token_hint=excluded.token_hint,
       enabled=excluded.enabled, bots=excluded.bots`,
      name, url, tokenEnc, hint, enabled, bots, this.now(),
    );
  }

  deleteServer(name: string) {
    this.sql.exec(`DELETE FROM mcp_servers WHERE name=?`, name);
  }

  async serverConfig(name: string): Promise<McpServerConfig | undefined> {
    const r = this.row<any>(`SELECT * FROM mcp_servers WHERE name=?`, name);
    if (!r) return undefined;
    return { name: r.name, url: r.url, token: r.token_enc ? await decrypt(this.key, r.token_enc) : "" };
  }

  private async serversFor(slug: string): Promise<McpServerConfig[]> {
    const out: McpServerConfig[] = [];
    for (const r of this.rows<any>(`SELECT * FROM mcp_servers WHERE enabled=1 ORDER BY name`)) {
      const list = String(r.bots);
      if (list !== "*" && !list.split(",").includes(slug)) continue;
      out.push({ name: r.name, url: r.url, token: r.token_enc ? await decrypt(this.key, r.token_enc) : "" });
    }
    return out;
  }

  // ---------- usage and spend ----------

  monthStart(): number {
    const d = new Date(this.now());
    return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1);
  }

  spentThisMonth(slug: string): number {
    return this.row<{ c: number }>(`SELECT COALESCE(SUM(cost), 0) AS c FROM usage WHERE bot=? AND ts>=?`, slug, this.monthStart())?.c ?? 0;
  }

  recordUsage(r: TurnReport, model: string) {
    this.sql.exec(
      `INSERT INTO usage (ts, bot, user, channel, root, model, tokens_in, tokens_cached, tokens_write, tokens_out, cost, tools, ok, detail)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      this.now(), r.job.slug, r.job.user, r.job.channel, r.job.root, model, r.usage.input, r.usage.cached, r.usage.write,
      r.usage.output, r.cost, r.tools.join(","), r.ok ? 1 : 0,
      JSON.stringify({ ms: r.durationMs, error: r.error, cancelled: r.cancelled || undefined }),
    );
    // Keep a year of usage.
    this.sql.exec(`DELETE FROM usage WHERE ts < ?`, this.now() - 366 * 24 * 3600 * 1000);
  }

  costsText(): string {
    const month = this.monthStart();
    const day = this.now() - ((this.now() - month) % (24 * 3600 * 1000));
    const bots = this.rows<BotRow>(`SELECT * FROM bots ORDER BY position, slug`);
    if (!bots.length) return "No bots are set up yet.";
    const lines = bots.map((b) => {
      const m = this.row<{ c: number; n: number }>(`SELECT COALESCE(SUM(cost),0) AS c, COUNT(*) AS n FROM usage WHERE bot=? AND ts>=?`, b.slug, month)!;
      const t = this.row<{ c: number }>(`SELECT COALESCE(SUM(cost),0) AS c FROM usage WHERE bot=? AND ts>=?`, b.slug, day)!;
      const cap = b.monthly_cap > 0 ? ` of ${usd(b.monthly_cap)} cap` : "";
      return `• *${b.slug}* (${b.model}): ${usd(m.c)} this month${cap}, ${usd(t.c)} today, ${m.n} replies`;
    });
    const total = this.row<{ c: number }>(`SELECT COALESCE(SUM(cost),0) AS c FROM usage WHERE ts>=?`, month)!.c;
    const label = new Date(month).toLocaleString("en-GB", { month: "long", year: "numeric", timeZone: "UTC" });
    return `*Model spend, ${label}* (UTC)\n${lines.join("\n")}\n*Total: ${usd(total)}*`;
  }

  // ---------- admin state ----------

  state() {
    const month = this.monthStart();
    const bots = this.rows<BotRow>(`SELECT * FROM bots ORDER BY position, slug`).map((b) => ({
      slug: b.slug,
      display_name: b.display_name,
      provider: b.provider,
      model: b.model,
      effort: b.effort,
      own_key_hint: b.api_key_hint,
      connected: Boolean(b.token_enc && b.bot_user_id),
      app_id: b.app_id,
      team_name: b.team_name,
      bot_user_id: b.bot_user_id,
      prices: { input: b.price_in, cached: b.price_cached, write: b.price_write, output: b.price_out },
      monthly_cap: b.monthly_cap,
      spent: this.row<{ c: number }>(`SELECT COALESCE(SUM(cost),0) AS c FROM usage WHERE bot=? AND ts>=?`, b.slug, month)!.c,
      enabled: Boolean(b.enabled),
      instructions: b.instructions,
    }));
    const servers = this.rows<any>(`SELECT name, url, token_hint, enabled, bots FROM mcp_servers ORDER BY name`).map((s) => ({
      ...s,
      enabled: Boolean(s.enabled),
    }));
    const settings = Object.fromEntries((Object.keys(SETTING_DEFAULTS) as SettingKey[]).map((k) => [k, this.getSetting(k)]));
    const usage = this.rows(
      `SELECT ts, bot, user, channel, model, tokens_in, tokens_cached, tokens_out, cost, tools, ok, detail FROM usage ORDER BY id DESC LIMIT 50`,
    );
    const months = this.rows(
      `SELECT strftime('%Y-%m', ts/1000, 'unixepoch') AS month, bot, COUNT(*) AS replies, SUM(cost) AS cost,
       SUM(tokens_in) AS tokens_in, SUM(tokens_out) AS tokens_out FROM usage GROUP BY month, bot ORDER BY month DESC, bot LIMIT 120`,
    );
    const providers = this.rows<ProviderRow>(`SELECT name, kind, base_url, api_key_hint FROM providers ORDER BY name`).map((p) => ({
      ...p,
      bots: this.rows<{ slug: string }>(`SELECT slug FROM bots WHERE provider=? ORDER BY position`, p.name).map((b) => b.slug),
    }));
    return { providers, bots, servers, settings, defaultPrompt: DEFAULT_PROMPT, usage, months };
  }

  // ---------- turn setup and reports (called by ThreadAgent) ----------

  async turnSetup(slug: string): Promise<TurnSetup | undefined> {
    const bot = await this.getBot(slug);
    if (!bot) return undefined;
    const { secret: _s, ...cfg } = bot;
    return {
      bot: cfg,
      roster: this.enabledBots().map((b) => ({
        slug: b.slug,
        display_name: b.display_name,
        provider: b.provider,
        model: b.model,
        bot_user_id: b.bot_user_id ?? "",
        bot_id: b.bot_id ?? "",
      })),
      mcp: await this.serversFor(slug),
      prompt: this.getSetting("prompt"),
      historyDepth: Math.max(5, Math.min(200, this.num("history_depth"))),
      maxSteps: Math.max(1, Math.min(50, this.num("max_steps"))),
      toolTimeoutSec: Math.max(10, Math.min(900, this.num("tool_timeout_sec"))),
      turnCostCap: Math.max(0, this.num("turn_cost_cap")),
      workspace: this.getSetting("workspace") || bot.display_name,
    };
  }

  /** A bot finished a turn: log it, then decide whether another bot should answer. */
  async onTurnDone(r: TurnReport, model: string) {
    this.recordUsage(r, model);
    const { channel, root } = r.job;
    const t = this.thread(channel, root);
    if (!r.ok || r.cancelled || !r.replyTs) {
      if (r.job.discuss) this.clearDiscuss(channel, root);
      return;
    }
    const streak = t.bot_streak + 1;
    this.sql.exec(
      `UPDATE threads SET bot_streak=?, last_bot=?, updated_at=? WHERE channel=? AND root=?`,
      streak, r.job.slug, this.now(), channel, root,
    );
    if (t.paused) return;
    const cap = this.num("bot_turn_cap");
    const replyThreadTs = r.job.replyThreadTs;

    const discuss = t.discuss ? (JSON.parse(t.discuss) as DiscussState) : undefined;
    if (discuss && r.job.discuss) {
      if (r.endDiscussion) {
        this.clearDiscuss(channel, root);
        return;
      }
      discuss.pending = discuss.pending.filter((s) => s !== r.job.slug);
      if (discuss.pending.length) {
        this.saveDiscuss(channel, root, discuss); // still waiting for round-1 answers
        return;
      }
      if (discuss.left <= 0) {
        this.clearDiscuss(channel, root);
        await this.notice(r.job.slug, channel, replyThreadTs, `_The discussion has reached its limit of ${cap} turns. Reply here to continue it._`);
        return;
      }
      // Next speaker in tagged order, skipping whoever just spoke.
      let i = discuss.next % discuss.bots.length;
      if (discuss.bots[i] === r.job.slug) i = (i + 1) % discuss.bots.length;
      const nextSlug = discuss.bots[i];
      discuss.next = i + 1;
      discuss.left -= 1;
      this.saveDiscuss(channel, root, discuss);
      await this.start({ slug: nextSlug, channel, root, replyThreadTs, cutoffTs: r.replyTs, user: r.job.slug, discuss: true });
      return;
    }

    // Outside a discussion: a reply that tags another bot gets that bot's answer, up to the cap.
    // Not in DMs: the other bot isn't a member of this bot's DM.
    const tagged = channel.startsWith("D") ? [] : this.mentionedBots(r.text).filter((s) => s !== r.job.slug);
    if (!tagged.length) return;
    if (streak >= cap) {
      this.sql.exec(`UPDATE threads SET paused=1 WHERE channel=? AND root=?`, channel, root);
      await this.notice(r.job.slug, channel, replyThreadTs, `_Paused after ${cap} bot replies in a row. A message from a person carries on._`);
      return;
    }
    for (const slug of tagged) {
      await this.start({ slug, channel, root, replyThreadTs, cutoffTs: r.replyTs, user: r.job.slug, discuss: false });
    }
  }

  // ---------- ingress ----------

  /** Bots tagged in a message, in the order they were tagged. */
  private mentionedBots(text: string | undefined): string[] {
    const ids = mentions(text);
    const bots = this.enabledBots();
    const out: string[] = [];
    for (const id of ids) {
      const b = bots.find((x) => x.bot_user_id === id);
      if (b && !out.includes(b.slug)) out.push(b.slug);
    }
    return out;
  }

  private thread(channel: string, root: string): { bot_streak: number; paused: number; last_bot: string | null; discuss: string | null } {
    const t = this.row(`SELECT * FROM threads WHERE channel=? AND root=?`, channel, root);
    if (t) return t;
    this.sql.exec(`INSERT INTO threads (channel, root, updated_at) VALUES (?, ?, ?)`, channel, root, this.now());
    return { bot_streak: 0, paused: 0, last_bot: null, discuss: null };
  }
  private saveDiscuss(channel: string, root: string, d: DiscussState) {
    this.sql.exec(`UPDATE threads SET discuss=? WHERE channel=? AND root=?`, JSON.stringify(d), channel, root);
  }
  private clearDiscuss(channel: string, root: string) {
    this.sql.exec(`UPDATE threads SET discuss=NULL WHERE channel=? AND root=?`, channel, root);
  }

  private markSeen(key: string): boolean {
    if (this.row(`SELECT 1 FROM seen WHERE key=?`, key)) return false;
    this.sql.exec(`INSERT INTO seen (key, at) VALUES (?, ?)`, key, this.now());
    this.sql.exec(`DELETE FROM seen WHERE at < ?`, this.now() - SEEN_TTL_MS);
    return true;
  }

  private async notice(slug: string, channel: string, threadTs: string | undefined, text: string) {
    const bot = await this.getBot(slug);
    if (!bot) return;
    await this.slack.call(bot.token, "chat.postMessage", { channel, text, ...(threadTs ? { thread_ts: threadTs } : {}), unfurl_links: false });
  }

  private allowed(user: string, fromBot: boolean): boolean {
    if (fromBot) return true;
    if (this.getSetting("access_mode") !== "allowlist") return true;
    return this.getSetting("allowlist").split(",").map((s) => s.trim()).filter(Boolean).includes(user);
  }

  /** Check a bot can take a turn (enabled, under its cap), then queue it. */
  private async start(j: Omit<TurnJob, "id" | "created">): Promise<boolean> {
    const r = this.row<BotRow>(`SELECT * FROM bots WHERE slug=?`, j.slug);
    if (!r || !r.enabled || !r.token_enc) return false;
    if (r.monthly_cap > 0 && this.spentThisMonth(j.slug) >= r.monthly_cap) {
      await this.notice(j.slug, j.channel, j.replyThreadTs, `_${j.slug} has reached its monthly spending cap (${usd(r.monthly_cap)}). An admin can raise it on the admin page._`);
      return false;
    }
    await this.turns.enqueue({ ...j, id: crypto.randomUUID(), created: this.now() });
    return true;
  }

  /**
   * One Slack event, delivered by the app `slug`. Every app in a channel receives a copy of
   * each message, so messages are processed once, keyed on channel and ts.
   */
  async handleEvent(slug: string, env: SlackEnvelope): Promise<void> {
    const e = env.event;
    if (!e || !isRoutableMessage(e)) return;
    const receiver = this.row<BotRow>(`SELECT * FROM bots WHERE slug=?`, slug);
    if (!receiver) return;
    // Our own bots' replies are handled directly in onTurnDone, not from Slack's echo.
    const ours = this.rows<BotRow>(`SELECT * FROM bots WHERE bot_id IS NOT NULL`);
    if (e.bot_id && ours.some((b) => b.bot_id === e.bot_id)) return;
    if (e.user && ours.some((b) => b.bot_user_id === e.user)) return;
    if (!this.markSeen(`${e.channel}:${e.ts}`)) return;

    const isDm = e.channel_type === "im";
    const fromBot = Boolean(e.bot_id);
    const author = e.user ?? e.bot_id ?? "unknown";
    const root = e.thread_ts ?? (isDm ? "" : e.ts);
    const replyThreadTs = e.thread_ts ?? (isDm ? undefined : e.ts);
    const t = this.thread(e.channel, root);
    const text = withoutMentions(e.text);

    if (!fromBot) {
      // A person speaking resets the bot-to-bot streak.
      this.sql.exec(`UPDATE threads SET bot_streak=0, paused=0, updated_at=? WHERE channel=? AND root=?`, this.now(), e.channel, root);
    }

    // "stop": halt everything in this conversation.
    if (!fromBot && STOP_RE.test(text) && (isDm || e.thread_ts)) {
      this.sql.exec(`UPDATE threads SET paused=1, discuss=NULL WHERE channel=? AND root=?`, e.channel, root);
      for (const b of this.rows<BotRow>(`SELECT slug FROM bots`)) await this.turns.cancel(b.slug, e.channel, root);
      const token = (await this.getBot(slug))?.token;
      if (token) await this.slack.call(token, "reactions.add", { channel: e.channel, timestamp: e.ts, name: "octagonal_sign" });
      return;
    }

    // "costs" in a DM: spend so far.
    if (isDm && !fromBot && /^costs?\??$/i.test(text)) {
      await this.notice(slug, e.channel, e.thread_ts, this.costsText());
      return;
    }

    let targets: string[];
    const tagged = this.mentionedBots(e.text);
    if (isDm) {
      targets = [slug];
    } else if (tagged.length) {
      targets = tagged;
    } else if (e.thread_ts && !fromBot && mentions(e.text).length === 0 && t.last_bot) {
      // An untagged follow-up from a person goes to the bot that spoke last.
      targets = [t.last_bot];
    } else {
      targets = [];
    }
    if (!targets.length) return;

    if (fromBot) {
      // Another app's bot (not one of ours) counts towards the loop guard.
      const streak = t.bot_streak + 1;
      const cap = this.num("bot_turn_cap");
      this.sql.exec(`UPDATE threads SET bot_streak=? WHERE channel=? AND root=?`, streak, e.channel, root);
      if (t.paused || streak > cap) return;
    }

    if (!this.allowed(author, fromBot)) {
      await this.notice(targets[0], e.channel, replyThreadTs, "_Sorry, only people on this workspace's allowlist can use the AI bots._");
      return;
    }

    const discuss = !isDm && targets.length >= 2 && DISCUSS_RE.test(text);
    if (discuss) {
      const cap = this.num("bot_turn_cap");
      this.saveDiscuss(e.channel, root, { bots: targets, pending: [...targets], next: 0, left: cap });
    } else if (t.discuss) {
      this.clearDiscuss(e.channel, root); // a new human message ends any running discussion
    }

    for (const target of targets) {
      await this.start({ slug: target, channel: e.channel, root, replyThreadTs, cutoffTs: e.ts, user: author, discuss });
    }
  }

  /** Signing secret for `slug`, or null when the bot has none yet (only url_verification is allowed then). */
  async signingSecret(slug: string): Promise<string | null> {
    const r = this.row<BotRow>(`SELECT secret_enc FROM bots WHERE slug=?`, slug);
    if (!r?.secret_enc) return null;
    return decrypt(this.key, r.secret_enc);
  }
}

function normaliseBotList(v: string): string {
  const s = String(v).trim();
  if (!s || s === "*") return "*";
  return s.split(",").map((x) => x.trim().toLowerCase()).filter(Boolean).join(",") || "*";
}

export function usd(n: number): string {
  return n < 0.01 && n > 0 ? `$${n.toFixed(4)}` : `$${n.toFixed(2)}`;
}
