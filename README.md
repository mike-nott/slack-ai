# Slack AI

Several AI models in one Slack workspace, each as its own bot. Tag `@opus` for Claude Opus, `@sol` for GPT, `@neon` for Gemini, or `@kimi` for Kimi on Ollama Cloud. Name the bots whatever you like and back each one with any model you have an API key for.

- **One Slack app per model.** Each bot has its own name, picture and @tag, so it's always clear which model is answering.
- **Independent answers.** Tag several bots in one message and they answer in parallel, each without seeing the others' replies, so you get genuinely separate views.
- **Discussions.** Tag two or more bots and include "discuss" or "debate" in the message. They answer independently first, then take turns responding to each other until they reach a conclusion or the turn limit. Say "stop" in the thread to end it.
- **No stored memory.** Each bot reads the Slack thread (or the recent channel or DM) it was tagged in, live, every time.
- **Tools from MCP servers.** Add any remote MCP server (a URL and a bearer token) and choose which bots get it: web search, your own APIs, anything.
- **Native Slack output.** Replies use Slack formatting, and tables and charts are Slack's own table and chart blocks.
- **Files.** Bots read the images, PDFs, CSVs and text files you share.
- **Spending caps.** Every reply is logged with its tokens and cost. Each bot can have a monthly cap, and DMing any bot `costs` shows the month so far.
- **Self-hosted.** One Cloudflare Worker with two Durable Objects on your own account. An admin page behind Cloudflare Access manages the bots, keys, tools, prompt and limits without redeploying.

Providers: Anthropic, OpenAI, Google (Gemini), Ollama Cloud, and any OpenAI-compatible API (OpenRouter and others).

## How it works

```
Slack ──events──▶ Worker ──▶ Hub (Durable Object: bots, settings, usage, routing)
                                 │
                                 ▼ one per bot per conversation
                            ThreadAgent (Durable Object) ──▶ model API + MCP tools
                                 │
                                 └──replies──▶ Slack
```

- Every bot's Slack app sends its events to `<your host>/slack/<bot>`. The Hub checks the signature, works out which bots the message is for, and queues a turn for each.
- Each turn runs in its own ThreadAgent, so bots answer in parallel and a turn survives deploys. The turn reads the conversation from Slack, runs the model with its tools, and posts the reply.
- When a bot's reply tags another bot, or a discussion passes the turn on, the Hub starts the next turn itself. Bot-to-bot turns are capped (6 by default) until a person speaks again.

## Setting up

See [docs/SETUP.md](docs/SETUP.md). In short: deploy the Worker, protect the admin page with Cloudflare Access, add your providers' API keys, then add each bot on the admin page. It generates each bot's Slack app for you.

## Development

```sh
npm ci
npm test            # unit tests (Node)
npm run typecheck
echo "ENCRYPTION_KEY=$(openssl rand -base64 32)" > .dev.vars
npx wrangler dev --var DEV_ADMIN_OPEN:1   # admin page at http://localhost:8787/
```

## Licence

MIT
