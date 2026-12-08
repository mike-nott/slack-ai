/**
 * Model factory: one bot row in, an AI SDK model plus its provider options out.
 * Effort is one setting per bot, mapped to each provider's own knob.
 */

import { createAnthropic } from "@ai-sdk/anthropic";
import { createOpenAI } from "@ai-sdk/openai";
import { createGoogleGenerativeAI } from "@ai-sdk/google";
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import type { LanguageModel } from "ai";
import type { BotConfig, Effort, Provider } from "../types";

export const OLLAMA_BASE_URL = "https://ollama.com/v1";

export interface ResolvedModel {
  model: LanguageModel;
  providerOptions: Record<string, Record<string, any>>;
}

/** What each provider can read natively. PDFs go to the others as extracted text. */
export function capabilities(provider: Provider): { images: boolean; pdf: boolean } {
  switch (provider) {
    case "anthropic":
    case "openai":
    case "google":
      return { images: true, pdf: true };
    default:
      return { images: true, pdf: false };
  }
}

/** Gemini 4 takes low/medium/high/xhigh; max has no equivalent, so it maps to xhigh. */
function googleLevel(e: Effort): string | undefined {
  if (e === "auto") return undefined;
  return e === "max" ? "xhigh" : e;
}

export function getModel(bot: Pick<BotConfig, "provider" | "model" | "effort" | "api_key" | "base_url">): ResolvedModel {
  const { provider, model, effort, api_key } = bot;
  switch (provider) {
    case "anthropic": {
      const anthropic = createAnthropic({ apiKey: api_key });
      // Current Claude models always think; effort is the only control. Automatic prompt
      // caching keeps multi-step turns from re-billing the whole context at full price.
      const opts: Record<string, any> = { cacheControl: { type: "ephemeral" } };
      if (effort !== "auto") opts.effort = effort;
      return { model: anthropic(model), providerOptions: { anthropic: opts } };
    }
    case "openai": {
      const openai = createOpenAI({ apiKey: api_key });
      return { model: openai(model), providerOptions: effort === "auto" ? {} : { openai: { reasoningEffort: effort } } };
    }
    case "google": {
      const google = createGoogleGenerativeAI({ apiKey: api_key });
      const level = googleLevel(effort);
      return { model: google(model), providerOptions: level ? { google: { thinkingConfig: { thinkingLevel: level } } } : {} };
    }
    case "ollama":
    case "openai-compatible": {
      const baseURL = provider === "ollama" ? OLLAMA_BASE_URL : bot.base_url;
      const p = createOpenAICompatible({ name: provider, apiKey: api_key, baseURL, includeUsage: true });
      return { model: p.chatModel(model), providerOptions: {} };
    }
  }
}

/** Model ids the provider offers, for the admin page's dropdown. */
export async function listModels(provider: Provider, apiKey: string, baseUrl = ""): Promise<string[]> {
  let res: Response;
  switch (provider) {
    case "anthropic":
      res = await fetch("https://api.anthropic.com/v1/models?limit=1000", {
        headers: { "x-api-key": apiKey, "anthropic-version": "2023-06-01" },
      });
      break;
    case "openai":
      res = await fetch("https://api.openai.com/v1/models", { headers: { Authorization: `Bearer ${apiKey}` } });
      break;
    case "google":
      res = await fetch("https://generativelanguage.googleapis.com/v1beta/models?pageSize=1000", { headers: { "x-goog-api-key": apiKey } });
      break;
    case "ollama":
    case "openai-compatible":
      res = await fetch(`${provider === "ollama" ? OLLAMA_BASE_URL : baseUrl.replace(/\/$/, "")}/models`, {
        headers: { Authorization: `Bearer ${apiKey}` },
      });
      break;
  }
  if (!res.ok) throw new Error(`${provider} model list: HTTP ${res.status} ${(await res.text()).slice(0, 200)}`);
  const data = (await res.json()) as any;
  const ids: string[] =
    provider === "google"
      ? (data.models ?? [])
          .filter((m: any) => (m.supportedGenerationMethods ?? []).includes("generateContent"))
          .map((m: any) => String(m.name).replace(/^models\//, ""))
      : (data.data ?? data.models ?? []).map((m: any) => String(m.id ?? m.name));
  const chatLike = provider === "openai" ? ids.filter((id) => /^(gpt|o\d|chatgpt)/.test(id) && !/(audio|realtime|tts|transcribe|image|embedding|search)/.test(id)) : ids;
  return [...new Set(chatLike)].sort();
}
