/**
 * One model turn: context in, finished answer out. Guards adapted from an earlier Slack agent.
 * Guards:
 * - a hard step budget
 * - a repeat detector (3 identical tool calls in a row stops the turn)
 * - a per-turn cost cap
 * - a grace call (budget used up with no answer: one last call without tools)
 * - provider outages are waited out inside the step, up to a deadline
 */

import { generateText, isStepCount, wrapLanguageModel, type ModelMessage, type ToolSet } from "ai";
import { getModel } from "./model";
import { costOf, type TokenUsage } from "./pricing";
import { createOutageGuard, isModelOutage, outageWaitLabel } from "./outage";
import type { BotConfig } from "../types";

export interface TurnOutcome {
  ok: boolean;
  text: string;
  errorCode?: "blank_length" | "model_error" | "model_outage" | "empty" | "refused" | "cancelled";
  errorDetail?: string;
  steps: number;
  finishReason: string;
  stoppedByRepeat: boolean;
  stoppedByCost: boolean;
  usedGraceCall: boolean;
  usage: TokenUsage;
  cost: number;
  tools: string[];
  durationMs: number;
}

interface StepLike {
  toolCalls?: Array<{ toolName: string; input?: unknown }>;
  providerMetadata?: Record<string, Record<string, unknown>>;
  usage?: UsageLike;
}

interface UsageLike {
  inputTokens?: number;
  outputTokens?: number;
  inputTokenDetails?: { cacheReadTokens?: number; cacheWriteTokens?: number };
}

export function sortKeys(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(sortKeys);
  if (v && typeof v === "object") {
    return Object.fromEntries(Object.keys(v as object).sort().map((k) => [k, sortKeys((v as any)[k])]));
  }
  return v;
}

/** True when the last three tool calls are identical (name and canonical args). */
export function repeatDetected(steps: StepLike[]): boolean {
  const calls = steps.flatMap((s) => (s.toolCalls ?? []).map((c) => `${c.toolName}:${JSON.stringify(sortKeys(c.input ?? null))}`));
  if (calls.length < 3) return false;
  const [a, b, c] = calls.slice(-3);
  return a === b && b === c;
}

/**
 * Add one step's usage. Gemini's raw usageMetadata splits out thinking tokens, which it
 * bills as output, so it is preferred when present. Elsewhere the SDK's outputTokens is
 * already the total (reasoning is a subset of it), so reasoning is never added on top.
 */
export function accumulate(total: TokenUsage, u: UsageLike | undefined, meta?: Record<string, Record<string, unknown>>) {
  const g = meta?.google?.usageMetadata as
    | { promptTokenCount?: number; candidatesTokenCount?: number; thoughtsTokenCount?: number; cachedContentTokenCount?: number }
    | undefined;
  if (g && (g.promptTokenCount ?? g.candidatesTokenCount) !== undefined) {
    total.input += g.promptTokenCount ?? 0;
    total.output += (g.candidatesTokenCount ?? 0) + (g.thoughtsTokenCount ?? 0);
    total.cached += g.cachedContentTokenCount ?? 0;
    return;
  }
  if (!u) return;
  total.input += u.inputTokens ?? 0;
  total.output += u.outputTokens ?? 0;
  total.cached += u.inputTokenDetails?.cacheReadTokens ?? 0;
  total.write += u.inputTokenDetails?.cacheWriteTokens ?? 0;
}

const GRACE = `[system] Your tool budget for this turn is used up, so the work is incomplete. Using what your tool calls returned so far, give the best answer you can, and say plainly what you couldn't finish.`;

export async function runTurn(args: {
  bot: BotConfig;
  instructions: string;
  messages: ModelMessage[];
  tools: ToolSet;
  maxSteps: number;
  costCap: number;
  abortSignal?: AbortSignal;
  outageMinutes?: number;
  onToolStart?: (name: string) => void;
  onWait?: (label: string) => void;
}): Promise<TurnOutcome> {
  const { bot, instructions, messages, tools } = args;
  const started = Date.now();
  const { model: baseModel, providerOptions } = getModel(bot);
  const guard = createOutageGuard({
    deadlineAt: started + (args.outageMinutes ?? 5) * 60_000,
    onWait: (ms) => args.onWait?.(outageWaitLabel(ms)),
  });
  const model = typeof baseModel === "string" ? baseModel : wrapLanguageModel({ model: baseModel, middleware: guard.middleware });

  const usage: TokenUsage = { input: 0, cached: 0, write: 0, output: 0 };
  const toolsUsed: string[] = [];
  let steps = 0;
  let stoppedByRepeat = false;
  let stoppedByCost = false;
  let usedGraceCall = false;
  const base = () => ({
    steps,
    stoppedByRepeat,
    stoppedByCost,
    usedGraceCall,
    usage,
    cost: costOf(bot.prices, usage),
    tools: toolsUsed,
    durationMs: Date.now() - started,
  });

  try {
    const result = await generateText({
      model,
      instructions,
      messages,
      tools,
      providerOptions,
      maxRetries: 3,
      abortSignal: args.abortSignal,
      stopWhen: [
        isStepCount(args.maxSteps),
        ({ steps: s }: { steps: StepLike[] }) => {
          if (repeatDetected(s)) return (stoppedByRepeat = true);
          if (args.costCap > 0 && costOf(bot.prices, usage) >= args.costCap) return (stoppedByCost = true);
          return false;
        },
      ],
      onStepEnd: (step: StepLike) => {
        steps++;
        accumulate(usage, step.usage, step.providerMetadata);
        for (const c of step.toolCalls ?? []) toolsUsed.push(c.toolName);
      },
      experimental_onToolCallStart: ({ toolCall }: { toolCall: { toolName: string } }) => args.onToolStart?.(toolCall.toolName),
    } as Parameters<typeof generateText>[0]);

    if (steps === 0) accumulate(usage, result.usage as UsageLike, result.providerMetadata as any);
    let text = (result.text ?? "").trim();
    const finishReason = String(result.finishReason ?? "unknown");
    if (!text && finishReason === "content-filter") {
      return { ...base(), ok: false, text: "", errorCode: "refused", finishReason };
    }
    if (!text && finishReason === "length") {
      return { ...base(), ok: false, text: "", errorCode: "blank_length", finishReason };
    }
    if (!text && toolsUsed.length) {
      usedGraceCall = true;
      const grace = await generateText({
        model,
        instructions,
        messages: [...messages, ...(result.response?.messages ?? []), { role: "user", content: GRACE }],
        // Claude rejects replayed thinking if the tool list changes, so keep it and forbid calls.
        ...(bot.provider === "anthropic" ? { tools, toolChoice: "none" as const } : {}),
        providerOptions,
        maxRetries: 2,
        abortSignal: args.abortSignal,
      });
      accumulate(usage, grace.usage as UsageLike, grace.providerMetadata as any);
      text = (grace.text ?? "").trim();
    }
    if (!text) return { ...base(), ok: false, text: "", errorCode: "empty", finishReason };
    return { ...base(), ok: true, text, finishReason };
  } catch (err) {
    const aborted = args.abortSignal?.aborted;
    if (!aborted) console.error("model turn failed", err);
    return {
      ...base(),
      ok: false,
      text: "",
      errorCode: aborted ? "cancelled" : isModelOutage(err) ? "model_outage" : "model_error",
      errorDetail: (err instanceof Error ? err.message : String(err)).slice(0, 300),
      finishReason: "error",
    };
  }
}
