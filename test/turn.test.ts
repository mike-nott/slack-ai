import { describe, it, expect } from "vitest";
import { executeTurn, linkBotMentions, toolLabel } from "../src/turn";
import { toModelMessages, readableText } from "../src/agent/context";
import { buildInstructions } from "../src/agent/prompt";
import { DEFAULT_PROMPT } from "../src/agent/prompt";
import { FakeSlack } from "./helpers";
import type { TurnJob, TurnSetup } from "../src/types";
import type { TurnOutcome } from "../src/agent/loop";

const roster: TurnSetup["roster"] = [
  { slug: "opus", display_name: "Opus", provider: "anthropic", model: "claude-opus-5-5", bot_user_id: "UOPUS", bot_id: "BOPUS" },
  { slug: "neon", display_name: "Neon", provider: "google", model: "gemini-4-neon", bot_user_id: "UNEON", bot_id: "BNEON" },
];

function makeSetup(): TurnSetup {
  return {
    bot: {
      slug: "opus",
      display_name: "Opus",
      provider: "anthropic",
      provider_name: "anthropic",
      model: "claude-opus-5-5",
      effort: "auto",
      base_url: "",
      api_key: "k",
      token: "xoxb-opus",
      bot_user_id: "UOPUS",
      bot_id: "BOPUS",
      prices: { input: 4, cached: 0.2, write: 5, output: 20 },
      instructions: "",
    },
    roster,
    mcp: [],
    prompt: DEFAULT_PROMPT,
    historyDepth: 30,
    maxSteps: 8,
    toolTimeoutSec: 60,
    turnCostCap: 5,
    workspace: "Acme",
  };
}

const job: TurnJob = { id: "j1", slug: "opus", channel: "C1", root: "10.0", replyThreadTs: "10.0", cutoffTs: "12.0", user: "UALEX", discuss: false, created: 0 };

const okOutcome = (text: string): TurnOutcome => ({
  ok: true,
  text,
  steps: 1,
  finishReason: "stop",
  stoppedByRepeat: false,
  stoppedByCost: false,
  usedGraceCall: false,
  usage: { input: 100, cached: 0, write: 0, output: 20 },
  cost: 0.0008,
  tools: [],
  durationMs: 10,
});

const noMcp = async () => ({ tools: {}, failed: [], close: async () => {} });

describe("context", () => {
  it("labels authors, makes our own replies assistant turns, stops at the cutoff", async () => {
    const slack = new FakeSlack();
    slack.history.C1 = [
      { ts: "10.0", user: "UALEX", text: "<@UOPUS> <@UNEON> compare A and B" },
      { ts: "11.0", bot_id: "BOPUS", user: "UOPUS", text: "A is better." },
      { ts: "11.5", bot_id: "BNEON", user: "UNEON", text: "_thinking…_" },
      { ts: "12.0", user: "UALEX", text: "why?" },
      { ts: "13.0", bot_id: "BNEON", user: "UNEON", text: "B, because…" },
    ];
    let seen: any;
    await executeTurn(job, makeSetup(), {
      slack,
      connectMcp: noMcp,
      runModel: async (a) => {
        seen = a;
        return okOutcome("Because it's faster.");
      },
    });
    expect(seen.messages).toEqual([
      { role: "user", content: "[Alex]: @opus @neon compare A and B" },
      { role: "assistant", content: "A is better." },
      { role: "user", content: "[Alex]: why?" },
    ]);
    expect(seen.instructions).toContain("You are @opus");
    expect(seen.instructions).toContain("- @neon: gemini-4-neon (Google)");
    expect(seen.instructions).toContain("no web or research tools");
  });

  it("merges consecutive same-role messages and starts with a user turn", async () => {
    const label = { selfBotId: "BOPUS", nameOf: async (m: any) => (m.bot_id === "BNEON" ? "neon" : "Alex"), mentionName: async (id: string) => id };
    const msgs = await toModelMessages(
      [
        { ts: "1", bot_id: "BOPUS", text: "earlier answer" },
        { ts: "2", user: "UALEX", text: "q1" },
        { ts: "3", bot_id: "BNEON", text: "neon says" },
      ],
      label,
    );
    expect(msgs.map((m) => m.role)).toEqual(["user", "assistant", "user"]);
    expect(msgs[2].content).toBe("[Alex]: q1\n\n[neon]: neon says");
  });

  it("unwraps Slack markup", async () => {
    expect(await readableText("<@U1> see <https://a.com|the site> &amp; <#C1|general>", async () => "alex")).toBe("@alex see the site (https://a.com) & #general");
  });
});

describe("executeTurn", () => {
  it("edits the placeholder with the reply, links bot mentions and posts blocks", async () => {
    const slack = new FakeSlack();
    slack.history.C1 = [{ ts: "12.0", user: "UALEX", text: "<@UOPUS> chart please" }];
    const r = await executeTurn(job, makeSetup(), {
      slack,
      connectMcp: noMcp,
      runModel: async (a) => {
        await (a.tools.present_data as any).execute({ kind: "bar", title: "Sales", categories: ["Q1", "Q2"], series: [{ name: "2026", values: [1, 2] }] }, {});
        return okOutcome("Here it is. **Bold** point. @neon, do you agree?");
      },
    });
    const posts = slack.named("chat.postMessage");
    expect(posts[0].args).toMatchObject({ channel: "C1", thread_ts: "10.0", text: "_thinking…_" });
    const update = slack.named("chat.update").at(-1)!.args;
    expect(update.text).toContain("*Bold*");
    expect(update.text).toContain("<@UNEON>");
    expect(posts.at(-1)!.args.blocks[0].type).toBe("data_visualization");
    expect(r).toMatchObject({ ok: true, replyTs: posts[0].args ? r.replyTs : undefined, cost: 0.0008 });
    expect(r.text).toContain("<@UNEON>");
  });

  it("shows a plain message when the model fails", async () => {
    const slack = new FakeSlack();
    slack.history.C1 = [{ ts: "12.0", user: "UALEX", text: "hi" }];
    const r = await executeTurn(job, makeSetup(), {
      slack,
      connectMcp: noMcp,
      runModel: async () => ({ ...okOutcome(""), ok: false, errorCode: "model_outage" }),
    });
    expect(r.ok).toBe(false);
    expect(slack.named("chat.update").at(-1)!.args.text).toMatch(/Anthropic is overloaded/);
  });

  it("reuses the placeholder of an interrupted attempt", async () => {
    const slack = new FakeSlack();
    slack.history.C1 = [{ ts: "12.0", user: "UALEX", text: "hi" }];
    await executeTurn(job, makeSetup(), { slack, connectMcp: noMcp, placeholderTs: "99.0", runModel: async () => okOutcome("hello") });
    expect(slack.named("chat.postMessage")).toHaveLength(0);
    expect(slack.named("chat.update")[0].args.ts).toBe("99.0");
  });

  it("offers end_discussion only in discuss turns and reports it", async () => {
    const slack = new FakeSlack();
    slack.history.C1 = [{ ts: "12.0", user: "UALEX", text: "discuss" }];
    let names: string[] = [];
    const r = await executeTurn({ ...job, discuss: true }, makeSetup(), {
      slack,
      connectMcp: noMcp,
      runModel: async (a) => {
        names = Object.keys(a.tools);
        expect(a.instructions).toContain("You are in a discussion");
        await (a.tools.end_discussion as any).execute({}, {});
        return okOutcome("We agree.");
      },
    });
    expect(names).toContain("end_discussion");
    expect(r.endDiscussion).toBe(true);
  });

  it("attaches files on the trigger message, and extracts PDF text for models that can't read PDFs", async () => {
    const slack = new FakeSlack();
    slack.history.C1 = [
      {
        ts: "12.0",
        user: "UALEX",
        text: "what's in these?",
        files: [
          { id: "F1", name: "a.png", mimetype: "image/png", size: 10, url_private_download: "https://f/a" },
          { id: "F2", name: "b.pdf", mimetype: "application/pdf", size: 10, url_private_download: "https://f/b" },
          { id: "F3", name: "c.zip", mimetype: "application/zip", size: 10, url_private_download: "https://f/c" },
        ],
      },
    ];
    const setup = makeSetup();
    setup.bot.provider = "ollama";
    setup.bot.provider_name = "ollama";
    let content: any;
    await executeTurn(job, setup, {
      slack,
      connectMcp: noMcp,
      downloadFile: async () => new Uint8Array([1, 2, 3]),
      extractPdfText: async () => "PDF TEXT",
      runModel: async (a) => {
        content = (a.messages.at(-1) as any).content;
        return okOutcome("ok");
      },
    });
    expect(content[0]).toEqual({ type: "text", text: "[Alex]: what's in these?" });
    expect(content[1].type).toBe("image");
    expect(content[2].text).toContain("PDF TEXT");
    expect(content[3].text).toMatch(/c\.zip: not read/);
  });
});

describe("helpers", () => {
  it("links @slug mentions of other bots only", () => {
    expect(linkBotMentions("@neon and @opus and email@neon.com", roster, "opus")).toBe("<@UNEON> and @opus and email@neon.com");
  });

  it("labels tools for the progress message", () => {
    expect(toolLabel("web__web_search")).toBe("🔍 using web web search…");
    expect(toolLabel("present_data")).toMatch(/table or chart/);
  });

  it("builds the discussion prompt with the other bots named", () => {
    const s = makeSetup();
    const text = buildInstructions(s, { servers: ["web"], failed: ["seo"], discuss: true, now: new Date(Date.UTC(2026, 11, 8)) });
    expect(text).toContain("You were asked to discuss this with: @neon");
    expect(text).toContain("MCP servers: web");
    expect(text).toContain("unavailable right now: seo");
    expect(text).toContain("Tuesday, 8 December 2026");
  });
});
