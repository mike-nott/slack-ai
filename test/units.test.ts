import { describe, it, expect } from "vitest";
import { costOf, defaultPrices } from "../src/agent/pricing";
import { accumulate, repeatDetected } from "../src/agent/loop";
import { getModel } from "../src/agent/model";
import { normaliseBase, parseSiblings, relativePath } from "../src/routing";
import { buildManifest, createAppLink } from "../src/slack/manifest";
import { flattenResult, toolName } from "../src/tools/mcp";
import { buildChartBlock, fitsNativeChart } from "../src/slack/blocks";
import { chunkMrkdwn, toMrkdwn } from "../src/slack/format";
import { adminPage } from "../src/admin/page";

describe("pricing", () => {
  it("bills cached and cache-written input at their own rates", () => {
    const p = defaultPrices("anthropic", "claude-opus-5-5");
    // 1M input of which 200k cached and 100k written; 100k output.
    expect(costOf(p, { input: 1_000_000, cached: 200_000, write: 100_000, output: 100_000 })).toBeCloseTo(0.7 * 4 + 0.2 * 0.2 + 0.1 * 5 + 0.1 * 20, 6);
  });
  it("unknown models cost nothing until prices are set", () => {
    expect(defaultPrices("ollama", "kimi-k3.1-pro")).toEqual({ input: 0, cached: 0, write: 0, output: 0 });
  });
});

describe("loop helpers", () => {
  it("spots three identical tool calls regardless of key order", () => {
    const s = (input: unknown) => ({ toolCalls: [{ toolName: "web__web_search", input }] });
    expect(repeatDetected([s({ a: 1, b: 2 }), s({ b: 2, a: 1 }), s({ a: 1, b: 2 })])).toBe(true);
    expect(repeatDetected([s({ a: 1 }), s({ a: 2 }), s({ a: 1 })])).toBe(false);
  });
  it("counts Gemini thinking as output and never double-counts reasoning elsewhere", () => {
    const t = { input: 0, cached: 0, write: 0, output: 0 };
    accumulate(t, undefined, { google: { usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 10, thoughtsTokenCount: 50, cachedContentTokenCount: 20 } } });
    accumulate(t, { inputTokens: 200, outputTokens: 30, inputTokenDetails: { cacheReadTokens: 5, cacheWriteTokens: 7 } });
    expect(t).toEqual({ input: 300, cached: 25, write: 7, output: 90 });
  });
});

describe("models", () => {
  const bot = (provider: any, effort: any) => ({ provider, model: "m", effort, api_key: "k", base_url: "https://x.example/v1" });
  it("maps effort to each provider's own setting", () => {
    expect(getModel(bot("anthropic", "high")).providerOptions).toEqual({ anthropic: { cacheControl: { type: "ephemeral" }, effort: "high" } });
    expect(getModel(bot("anthropic", "auto")).providerOptions).toEqual({ anthropic: { cacheControl: { type: "ephemeral" } } });
    expect(getModel(bot("openai", "xhigh")).providerOptions).toEqual({ openai: { reasoningEffort: "xhigh" } });
    expect(getModel(bot("google", "max")).providerOptions).toEqual({ google: { thinkingConfig: { thinkingLevel: "xhigh" } } });
    expect(getModel(bot("google", "auto")).providerOptions).toEqual({});
    expect(getModel(bot("ollama", "high")).providerOptions).toEqual({});
  });
});

describe("routing helpers", () => {
  it("normalises the base path and strips it", () => {
    expect(normaliseBase("/ai/")).toBe("/ai");
    expect(normaliseBase("ai")).toBe("/ai");
    expect(normaliseBase("")).toBe("");
    expect(relativePath("/ai/slack/opus", "/ai")).toBe("/slack/opus");
    expect(relativePath("/ai", "/ai")).toBe("/");
    expect(relativePath("/aix/slack", "/ai")).toBeNull();
    expect(relativePath("/slack/opus", "")).toBe("/slack/opus");
  });
  it("parses sibling admin links", () => {
    expect(parseSiblings("ClaudeCode=https://hub.example.com/, Slack AI=https://hub.example.com/ai/,bad,x=ftp://no")).toEqual([
      { name: "ClaudeCode", url: "https://hub.example.com/" },
      { name: "Slack AI", url: "https://hub.example.com/ai/" },
    ]);
  });
  it("renders the tab bar only when siblings are set, highlighting this page", () => {
    const self = "https://hub.example.com/ai/";
    expect(adminPage({ base: "/ai", origin: "https://hub.example.com", siblings: [], self })).not.toContain('class="tabs"');
    const html = adminPage({ base: "/ai", origin: "https://hub.example.com", siblings: parseSiblings("ClaudeCode=https://hub.example.com/,Slack AI=https://hub.example.com/ai/"), self });
    expect(html).toContain('<a href="https://hub.example.com/">ClaudeCode</a>');
    expect(html).toContain('<a href="https://hub.example.com/ai/" class="on">Slack AI</a>');
    expect(html).toContain('const BASE = "/ai"');
  });
});

describe("manifest", () => {
  it("points events at the bot's own URL and opens Slack's create page", () => {
    const m = buildManifest({ slug: "opus", display_name: "Opus", model: "claude-opus-5-5" }, "https://hub.example.com/ai/slack/opus");
    expect(m.settings.event_subscriptions.request_url).toBe("https://hub.example.com/ai/slack/opus");
    expect(m.features.bot_user.display_name).toBe("opus");
    expect(m.oauth_config.scopes.bot).toContain("im:history");
    expect(createAppLink(m)).toMatch(/^https:\/\/api\.slack\.com\/apps\?new_app=1&manifest_json=%7B/);
  });
});

describe("mcp helpers", () => {
  it("names tools by server and flattens results", () => {
    expect(toolName("web", "web_search")).toBe("web__web_search");
    expect(toolName("seo", "ai.analyse")).toBe("seo__ai_analyse");
    expect(flattenResult({ content: [{ type: "text", text: "a" }, { type: "text", text: "b" }] })).toEqual({ result: "a\n\nb" });
    expect(flattenResult({ isError: true, content: [{ type: "text", text: "nope" }] })).toEqual({ error: "nope" });
  });
});

describe("slack output", () => {
  it("builds a native chart block within Slack's limits", () => {
    const c = { kind: "line" as const, title: "Visits", categories: ["Jan", "Feb"], series: [{ name: "2026", values: [3, 4] }] };
    expect(fitsNativeChart(c)).toBe(true);
    expect(buildChartBlock(c)).toMatchObject({ type: "data_visualization", chart: { type: "line" } });
  });
  it("converts Markdown and chunks long replies", () => {
    expect(toMrkdwn("**bold** and [link](https://a.com)")).toBe("*bold* and <https://a.com|link>");
    const chunks = chunkMrkdwn("para\n\n".repeat(2000), 3900);
    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks.every((c) => c.length <= 3900)).toBe(true);
  });
});
