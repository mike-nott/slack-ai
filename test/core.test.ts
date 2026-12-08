import { describe, it, expect } from "vitest";
import { envelope, report, setup } from "./helpers";

describe("bots", () => {
  it("fills in known prices and keeps keys encrypted out of state", async () => {
    const { core } = await setup();
    const st = core.state();
    const opus = st.bots.find((b) => b.slug === "opus")!;
    expect(opus.prices).toEqual({ input: 4, cached: 0.2, write: 5, output: 20 });
    expect(opus.connected).toBe(true);
    expect(opus.own_key_hint).toBeNull();
    expect(st.providers.find((p) => p.name === "anthropic")).toMatchObject({ kind: "anthropic", api_key_hint: "opic", bots: ["opus"] });
    expect(JSON.stringify(st)).not.toContain("key-anthropic");
    expect(JSON.stringify(st)).not.toContain("xoxb-opus");
  });

  it("rejects bad names, unknown providers and a missing key", async () => {
    const { core } = await setup();
    await expect(core.saveBot({ slug: "Bad Name", provider: "openai", model: "x" })).rejects.toThrow(/Bot name/);
    await expect(core.saveBot({ slug: "x", provider: "nope", model: "x" })).rejects.toThrow(/Unknown provider/);
    await expect(core.saveBot({ slug: "x", provider: "ollama", model: "x" })).rejects.toThrow(/under Providers/);
    await expect(core.saveProvider({ name: "openrouter", kind: "openai-compatible", base_url: "http://insecure", api_key: "k" })).rejects.toThrow(/https/);
    await expect(core.saveProvider({ name: "fireworks", kind: "openai-compatible", base_url: "https://api.fireworks.ai/inference/v1" })).rejects.toThrow(/API key/);
  });

  it("bots use their provider's key unless they have their own", async () => {
    const { core } = await setup();
    expect((await core.botApiKey("opus"))!.api_key).toBe("key-anthropic");
    await core.saveBot({ slug: "opus", api_key: "own-key" });
    expect((await core.botApiKey("opus"))!.api_key).toBe("own-key");
    // A key change on the provider reaches every bot without its own key.
    await core.saveProvider({ name: "google", api_key: "new-google" });
    expect((await core.turnSetup("neon"))!.bot.api_key).toBe("new-google");
  });

  it("OpenAI-compatible providers carry their base URL and name through to the bot", async () => {
    const { core } = await setup();
    await core.saveProvider({ name: "openrouter", kind: "openai-compatible", base_url: "https://openrouter.ai/api/v1/", api_key: "or-key" });
    await core.saveBot({ slug: "sol", provider: "openrouter", model: "openai/gpt-6.2-sol" });
    const s = (await core.turnSetup("sol"))!;
    expect(s.bot).toMatchObject({ provider: "openai-compatible", provider_name: "openrouter", base_url: "https://openrouter.ai/api/v1", api_key: "or-key" });
    expect(s.roster.find((r) => r.slug === "sol")!.provider).toBe("openrouter");
  });

  it("won't delete a provider whose key bots rely on", async () => {
    const { core } = await setup();
    expect(() => core.deleteProvider("openai")).toThrow(/sol/);
    await core.saveBot({ slug: "sol", api_key: "own" });
    core.deleteProvider("openai");
    expect(core.state().providers.map((p) => p.name)).toEqual(["anthropic", "google"]);
  });

  it("keeps the saved key when editing without one, and resets prices when the model changes", async () => {
    const { core } = await setup();
    await core.saveBot({ slug: "sol", api_key: "own-sol" });
    await core.saveBot({ slug: "sol", model: "gpt-6.2-astra" });
    const sol = core.state().bots.find((b) => b.slug === "sol")!;
    expect(sol.model).toBe("gpt-6.2-astra");
    expect(sol.prices.output).toBe(40);
    expect((await core.botApiKey("sol"))!.api_key).toBe("own-sol");
  });

  it("refuses a token already used by another bot", async () => {
    const { core } = await setup();
    await core.saveProvider({ name: "ollama", api_key: "k" });
    await core.saveBot({ slug: "kimi", provider: "ollama", model: "kimi-k3.1-pro" });
    await expect(core.connectSlack("kimi", "xoxb-opus", "s")).rejects.toThrow(/already connected to opus/);
  });
});

describe("routing", () => {
  it("queues a turn for a tagged bot, replying in a thread under the message", async () => {
    const { core, turns } = await setup();
    const env = envelope({ text: "<@UOPUS> what's new?" });
    await core.handleEvent("opus", env);
    expect(turns.jobs).toHaveLength(1);
    const j = turns.jobs[0];
    expect(j).toMatchObject({ slug: "opus", channel: "C1", root: env.event!.ts, replyThreadTs: env.event!.ts, cutoffTs: env.event!.ts, user: "UALEX", discuss: false });
  });

  it("handles a message once even though every app in the channel receives it", async () => {
    const { core, turns } = await setup();
    const env = envelope({ text: "<@UOPUS> hi" });
    await core.handleEvent("opus", env);
    await core.handleEvent("neon", env);
    await core.handleEvent("sol", { ...env, event: { ...env.event!, type: "app_mention" } });
    expect(turns.jobs).toHaveLength(1);
  });

  it("answers several tagged bots in parallel with the same cutoff", async () => {
    const { core, turns } = await setup();
    const env = envelope({ text: "<@UOPUS> <@UNEON> which is better, A or B?" });
    await core.handleEvent("opus", env);
    expect(turns.jobs.map((j) => j.slug)).toEqual(["opus", "neon"]);
    expect(new Set(turns.jobs.map((j) => j.cutoffTs)).size).toBe(1);
    expect(turns.jobs.every((j) => !j.discuss)).toBe(true);
  });

  it("ignores Slack's echo of our own bots' messages", async () => {
    const { core, turns } = await setup();
    await core.handleEvent("neon", envelope({ user: "UOPUS", bot_id: "BOPUS", subtype: "bot_message", text: "<@UNEON> over to you" }));
    expect(turns.jobs).toHaveLength(0);
  });

  it("ignores channel messages that tag no bot", async () => {
    const { core, turns } = await setup();
    await core.handleEvent("opus", envelope({ text: "just chatting" }));
    expect(turns.jobs).toHaveLength(0);
  });

  it("answers every DM, at the top level", async () => {
    const { core, turns } = await setup();
    await core.handleEvent("sol", envelope({ channel: "D1", channel_type: "im", text: "hello" }));
    expect(turns.jobs[0]).toMatchObject({ slug: "sol", root: "", replyThreadTs: undefined });
  });

  it("sends an untagged thread reply to the bot that spoke last", async () => {
    const { core, turns } = await setup();
    const first = envelope({ text: "<@UNEON> start" });
    await core.handleEvent("opus", first);
    await core.onTurnDone(report(turns.jobs[0]), "gemini-4-neon");
    await core.handleEvent("opus", envelope({ thread_ts: first.event!.ts, text: "and then?" }));
    expect(turns.jobs.map((j) => j.slug)).toEqual(["neon", "neon"]);
    // A reply that tags a person (not a bot) is left alone.
    await core.handleEvent("opus", envelope({ thread_ts: first.event!.ts, text: "<@UBOB> what do you think?" }));
    expect(turns.jobs).toHaveLength(2);
  });

  it("refuses people outside the allowlist", async () => {
    const { core, turns, slack } = await setup();
    core.setSettings({ access_mode: "allowlist", allowlist: "UFRIEND" });
    await core.handleEvent("opus", envelope({ text: "<@UOPUS> hi" }));
    expect(turns.jobs).toHaveLength(0);
    expect(slack.named("chat.postMessage")[0].args.text).toMatch(/allowlist/);
    await core.handleEvent("opus", envelope({ user: "UFRIEND", text: "<@UOPUS> hi" }));
    expect(turns.jobs).toHaveLength(1);
  });

  it("blocks a bot over its monthly cap", async () => {
    const { core, turns, slack } = await setup();
    await core.saveBot({ slug: "opus", monthly_cap: 1 });
    const env = envelope({ text: "<@UOPUS> hi" });
    await core.handleEvent("opus", env);
    await core.onTurnDone(report(turns.jobs[0], { cost: 1.5 }), "claude-opus-5-5");
    await core.handleEvent("opus", envelope({ text: "<@UOPUS> again" }));
    expect(turns.jobs).toHaveLength(1);
    expect(slack.named("chat.postMessage").at(-1)!.args.text).toMatch(/monthly spending cap/);
  });

  it("answers 'costs' in a DM with this month's spend", async () => {
    const { core, turns, slack } = await setup();
    await core.handleEvent("opus", envelope({ text: "<@UOPUS> hi" }));
    await core.onTurnDone(report(turns.jobs[0], { cost: 0.25 }), "claude-opus-5-5");
    await core.handleEvent("sol", envelope({ channel: "D9", channel_type: "im", text: "costs" }));
    const text = slack.named("chat.postMessage").at(-1)!.args.text as string;
    expect(text).toMatch(/\*opus\* \(claude-opus-5-5\): \$0\.25 this month/);
    expect(text).toMatch(/Total: \$0\.25/);
    expect(turns.jobs).toHaveLength(1);
  });
});

describe("bot to bot", () => {
  it("a reply that tags another bot gets that bot's answer, with the reply as cutoff", async () => {
    const { core, turns } = await setup();
    await core.handleEvent("opus", envelope({ text: "<@UOPUS> ask neon too" }));
    const r = report(turns.jobs[0], { text: "<@UNEON> what do you think?" });
    await core.onTurnDone(r, "claude-opus-5-5");
    expect(turns.jobs[1]).toMatchObject({ slug: "neon", cutoffTs: r.replyTs, user: "opus" });
  });

  it("pauses after the bot-turn cap and resumes when a person speaks", async () => {
    const { core, turns, slack } = await setup();
    core.setSettings({ bot_turn_cap: "2" });
    const first = envelope({ text: "<@UOPUS> go" });
    await core.handleEvent("opus", first);
    await core.onTurnDone(report(turns.jobs[0], { text: "<@UNEON> you" }), "m"); // streak 1 → neon
    await core.onTurnDone(report(turns.jobs[1], { text: "<@UOPUS> you" }), "m"); // streak 2 → paused
    expect(turns.jobs).toHaveLength(2);
    expect(slack.named("chat.postMessage").at(-1)!.args.text).toMatch(/Paused after 2/);
    await core.handleEvent("opus", envelope({ thread_ts: first.event!.ts, text: "<@UOPUS> carry on" }));
    expect(turns.jobs).toHaveLength(3);
  });

  it("never routes bot tags inside a DM", async () => {
    const { core, turns } = await setup();
    await core.handleEvent("opus", envelope({ channel: "D1", channel_type: "im", text: "hi" }));
    await core.onTurnDone(report(turns.jobs[0], { text: "<@UNEON> thoughts?" }), "m");
    expect(turns.jobs).toHaveLength(1);
  });

  it("another app's bot posting untagged in a thread doesn't trigger our last bot", async () => {
    const { core, turns } = await setup();
    const first = envelope({ text: "<@UOPUS> hi" });
    await core.handleEvent("opus", first);
    await core.onTurnDone(report(turns.jobs[0]), "m");
    await core.handleEvent("opus", envelope({ thread_ts: first.event!.ts, user: "UOTHER", bot_id: "BOTHER", subtype: "bot_message", text: "status update" }));
    expect(turns.jobs).toHaveLength(1);
    // ...but it can tag one of ours, counted towards the loop guard.
    await core.handleEvent("opus", envelope({ thread_ts: first.event!.ts, user: "UOTHER", bot_id: "BOTHER", subtype: "bot_message", text: "<@UNEON> over to you" }));
    expect(turns.jobs.map((j) => j.slug)).toEqual(["opus", "neon"]);
  });

  it("a bot's own tag of itself does nothing", async () => {
    const { core, turns } = await setup();
    await core.handleEvent("opus", envelope({ text: "<@UOPUS> hi" }));
    await core.onTurnDone(report(turns.jobs[0], { text: "<@UOPUS> me" }), "m");
    expect(turns.jobs).toHaveLength(1);
  });
});

describe("discuss mode", () => {
  it("runs round 1 in parallel, then alternates until the cap", async () => {
    const { core, turns, slack } = await setup();
    core.setSettings({ bot_turn_cap: "3" });
    await core.handleEvent("opus", envelope({ text: "<@UOPUS> <@UNEON> discuss tabs vs spaces" }));
    expect(turns.jobs.map((j) => [j.slug, j.discuss])).toEqual([["opus", true], ["neon", true]]);
    // Round 1: nothing new starts until both have answered.
    await core.onTurnDone(report(turns.jobs[0]), "m");
    expect(turns.jobs).toHaveLength(2);
    const r2 = report(turns.jobs[1]);
    await core.onTurnDone(r2, "m");
    // Then alternate in tagged order, each seeing the latest reply.
    expect(turns.jobs[2]).toMatchObject({ slug: "opus", discuss: true, cutoffTs: r2.replyTs });
    await core.onTurnDone(report(turns.jobs[2]), "m");
    expect(turns.jobs[3].slug).toBe("neon");
    await core.onTurnDone(report(turns.jobs[3]), "m");
    expect(turns.jobs[4].slug).toBe("opus");
    await core.onTurnDone(report(turns.jobs[4]), "m");
    expect(turns.jobs).toHaveLength(5);
    expect(slack.named("chat.postMessage").at(-1)!.args.text).toMatch(/limit of 3 turns/);
  });

  it("ends early when a bot calls end_discussion", async () => {
    const { core, turns } = await setup();
    await core.handleEvent("opus", envelope({ text: "<@UOPUS> <@UNEON> debate this" }));
    await core.onTurnDone(report(turns.jobs[0]), "m");
    await core.onTurnDone(report(turns.jobs[1]), "m");
    await core.onTurnDone(report(turns.jobs[2], { endDiscussion: true }), "m");
    expect(turns.jobs).toHaveLength(3);
  });

  it("'stop' cancels every bot in the thread and stops the discussion", async () => {
    const { core, turns, slack } = await setup();
    const first = envelope({ text: "<@UOPUS> <@UNEON> discuss X" });
    await core.handleEvent("opus", first);
    await core.handleEvent("opus", envelope({ thread_ts: first.event!.ts, text: "stop" }));
    expect(turns.cancelled).toEqual(expect.arrayContaining([`opus:C1:${first.event!.ts}`, `neon:C1:${first.event!.ts}`]));
    expect(slack.named("reactions.add")).toHaveLength(1);
    await core.onTurnDone(report(turns.jobs[0]), "m");
    await core.onTurnDone(report(turns.jobs[1]), "m");
    expect(turns.jobs).toHaveLength(2);
  });

  it("'discuss' with one bot is just a normal question", async () => {
    const { core, turns } = await setup();
    await core.handleEvent("opus", envelope({ text: "<@UOPUS> discuss this with me" }));
    expect(turns.jobs[0].discuss).toBe(false);
  });
});

describe("settings", () => {
  it("validates numbers and restores the default prompt when saved empty", async () => {
    const { core } = await setup();
    expect(() => core.setSettings({ bot_turn_cap: "lots" })).toThrow(/number/);
    core.setSettings({ prompt: "custom {{bot}}" });
    expect(core.getSetting("prompt")).toBe("custom {{bot}}");
    core.setSettings({ prompt: "  " });
    expect(core.getSetting("prompt")).toMatch(/You are @\{\{bot\}\}/);
  });

  it("turn setup decrypts the bot and lists its MCP servers", async () => {
    const { core } = await setup();
    await core.saveServer({ name: "web", url: "https://web.example/mcp", token: "tok", bots: "*" });
    await core.saveServer({ name: "seo", url: "https://seo.example/mcp", token: "t2", bots: "neon" });
    const s = (await core.turnSetup("opus"))!;
    expect(s.bot.api_key).toBe("key-anthropic");
    expect(s.bot.token).toBe("xoxb-opus");
    expect(s.mcp.map((m) => m.name)).toEqual(["web"]);
    expect(s.roster.map((r) => r.slug)).toEqual(["opus", "neon", "sol"]);
    expect((await core.turnSetup("neon"))!.mcp.map((m) => m.name)).toEqual(["seo", "web"]);
  });
});
