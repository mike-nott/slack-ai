import type { Hub } from "./hub";
import type { ThreadAgent } from "./thread";

export interface Env {
  HUB: DurableObjectNamespace<Hub>;
  THREADS: DurableObjectNamespace<ThreadAgent>;
  /** 32 random bytes, base64. Encrypts every stored key and token. */
  ENCRYPTION_KEY: string;
  /** Path prefix for every route, e.g. "/ai". Empty = served at the root. */
  BASE_PATH?: string;
  ACCESS_TEAM_DOMAIN: string;
  ACCESS_AUD: string;
  /** Optional tab bar: "Name=https://url,Other=https://url". */
  SIBLING_ADMINS?: string;
  /** "1" opens the admin page without Access, on localhost only. */
  DEV_ADMIN_OPEN?: string;
}

export type Provider = "anthropic" | "openai" | "google" | "ollama" | "openai-compatible";
export const PROVIDERS: Provider[] = ["anthropic", "openai", "google", "ollama", "openai-compatible"];

export type Effort = "auto" | "low" | "medium" | "high" | "xhigh" | "max";
export const EFFORTS: Effort[] = ["auto", "low", "medium", "high", "xhigh", "max"];

export interface Prices {
  /** USD per million tokens. */
  input: number;
  cached: number;
  /** Cache writes (Anthropic). 0 = billed as input. */
  write: number;
  output: number;
}

/** A bot as the turn runner needs it: secrets decrypted. Never sent to the admin page. */
export interface BotConfig {
  slug: string;
  display_name: string;
  /** The provider's kind, which picks the SDK. */
  provider: Provider;
  /** The provider's name as configured (e.g. "openrouter"), for display. */
  provider_name: string;
  model: string;
  effort: Effort;
  base_url: string;
  api_key: string;
  token: string;
  bot_user_id: string;
  bot_id: string;
  prices: Prices;
  instructions: string;
}

export interface McpServerConfig {
  name: string;
  url: string;
  token: string;
}

/** One queued model turn for one bot in one conversation. */
export interface TurnJob {
  id: string;
  slug: string;
  channel: string;
  /** Thread root, or "" for a top-level DM conversation. */
  root: string;
  /** Where the reply goes: a thread ts, or undefined to post top-level (DMs). */
  replyThreadTs?: string;
  /** The message being answered. Context stops at (and includes) this ts. */
  cutoffTs: string;
  /** Slack user (or bot) id of whoever wrote the trigger message. */
  user: string;
  /** True when this turn is part of a "discuss" exchange. */
  discuss: boolean;
  created: number;
}

export interface TurnSetup {
  bot: BotConfig;
  /** Every enabled bot, for the roster and for @mention rewriting. */
  roster: Array<{ slug: string; display_name: string; provider: string; model: string; bot_user_id: string; bot_id: string }>;
  mcp: McpServerConfig[];
  prompt: string;
  historyDepth: number;
  maxSteps: number;
  toolTimeoutSec: number;
  turnCostCap: number;
  workspace: string;
}

export interface TurnReport {
  job: TurnJob;
  ok: boolean;
  /** ts of the reply message (the edited placeholder). */
  replyTs?: string;
  /** Reply text after @mention rewriting (Slack form). */
  text: string;
  endDiscussion: boolean;
  cancelled: boolean;
  usage: { input: number; cached: number; write: number; output: number };
  cost: number;
  tools: string[];
  durationMs: number;
  error?: string;
}
