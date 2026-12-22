/**
 * Token prices and cost maths. Each bot stores its own prices (editable on the admin
 * page); this table only pre-fills them for models we know. USD per million tokens.
 * Checked 8 December 2026 against each provider's published pricing (Claude: 22 December 2026).
 */

import type { Prices, Provider } from "../types";

export const KNOWN_PRICES: Record<string, Prices> = {
  // Anthropic: cache reads $0.20; 5-minute cache writes at 1.25x input.
  "claude-opus-5-6": { input: 4, cached: 0.2, write: 5, output: 20 },
  "claude-opus-5-5": { input: 4, cached: 0.2, write: 5, output: 20 },
  "claude-fable-5-2": { input: 8, cached: 0.2, write: 10, output: 40 },
  "claude-sonnet-5-6": { input: 2, cached: 0.1, write: 2.5, output: 10 },
  "claude-sonnet-5-5": { input: 2, cached: 0.1, write: 2.5, output: 10 },
  // OpenAI GPT-6.2 (launched 17 November 2026).
  "gpt-6.2-astra": { input: 8, cached: 0.4, write: 0, output: 40 },
  "gpt-6.2-sol": { input: 2, cached: 0.1, write: 0, output: 10 },
  // Google Gemini 4 (thinking is billed as output).
  "gemini-4-neon": { input: 3, cached: 0.15, write: 0, output: 15 },
  "gemini-4-hydrogen": { input: 1.5, cached: 0.075, write: 0, output: 7.5 },
};

const ZERO: Prices = { input: 0, cached: 0, write: 0, output: 0 };

/** Ollama Cloud bills by plan, not per token, so its models default to zero. */
export function defaultPrices(_provider: Provider, model: string): Prices {
  return KNOWN_PRICES[model] ?? ZERO;
}

export interface TokenUsage {
  /** All input tokens, cached and cache-written ones included. */
  input: number;
  cached: number;
  write: number;
  /** All output tokens, reasoning included. */
  output: number;
}

export function costOf(p: Prices, u: TokenUsage): number {
  const uncached = Math.max(0, u.input - u.cached - u.write);
  return (uncached * p.input + u.cached * p.cached + u.write * (p.write || p.input) + u.output * p.output) / 1_000_000;
}
