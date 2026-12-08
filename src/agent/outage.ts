/**
 * Model-outage resilience: a language-model middleware that waits through a provider
 * capacity outage (429/503, "overloaded") instead of letting the turn die. The SDK calls
 * doGenerate once per step, so a wait here keeps every finished step. Bounded by a
 * per-turn deadline; after it the error propagates and the turn ends honestly.
 */

import { APICallError, RetryError, type LanguageModelMiddleware } from "ai";

/** Waits between attempts: the SDK's own ladder first, then real patience. */
export const OUTAGE_BACKOFF_MS = [2_000, 4_000, 8_000, 30_000, 60_000, 120_000, 240_000];

const OUTAGE_TEXT = /high demand|overloaded|unavailable|resource_exhausted|\b503\b|\b429\b|\b502\b|\b504\b/i;

/** True for provider-side capacity/transient failures worth waiting out. */
export function isModelOutage(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const e = err as { name?: string; message?: string };
  if (e.name === "AbortError") return false;
  if (RetryError.isInstance(err)) {
    if (err.reason === "abort") return false;
    return isModelOutage(err.lastError) || err.errors.some((x) => isModelOutage(x));
  }
  if (APICallError.isInstance(err)) return err.isRetryable === true;
  return OUTAGE_TEXT.test(String(e.message ?? ""));
}

export interface OutageStats {
  waits: number;
  waitedMs: number;
  /** The last outage error's message (for the turn log). */
  lastError?: string;
}

export interface OutageGuardOptions {
  /** Absolute time (ms) after which outages are no longer waited out. */
  deadlineAt: number;
  /** Called before each wait — the session edits the progress label. */
  onWait?: (waitMs: number, attempt: number, err: unknown) => void;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** The middleware plus a live stats object the caller can log after the turn. */
export function createOutageGuard(opts: OutageGuardOptions): {
  middleware: LanguageModelMiddleware;
  stats: OutageStats;
} {
  const stats: OutageStats = { waits: 0, waitedMs: 0 };
  const sleep = opts.sleep ?? defaultSleep;
  const now = opts.now ?? (() => Date.now());
  let attempt = 0;
  const middleware: LanguageModelMiddleware = {
    specificationVersion: "v4",
    wrapGenerate: async ({ doGenerate }) => {
      for (;;) {
        try {
          return await doGenerate();
        } catch (err) {
          if (!isModelOutage(err)) throw err;
          const remaining = opts.deadlineAt - now();
          const ladder = OUTAGE_BACKOFF_MS[Math.min(attempt, OUTAGE_BACKOFF_MS.length - 1)];
          const wait = Math.min(ladder, remaining);
          if (wait <= 0) throw err;
          attempt++;
          stats.waits++;
          stats.waitedMs += wait;
          stats.lastError = (err instanceof Error ? err.message : String(err)).slice(0, 200);
          try {
            opts.onWait?.(wait, attempt, err);
          } catch {
            /* progress must never break the wait */
          }
          await sleep(wait);
        }
      }
    }
  };
  return { middleware, stats };
}

/** Human wording for the progress label while waiting. */
export function outageWaitLabel(waitMs: number): string {
  const s = Math.round(waitMs / 1000);
  const when = s >= 60 ? `${Math.round(s / 60)} min` : `${s}s`;
  return `⏳ the model is overloaded right now — retrying in ${when} (work so far is safe)…`;
}
