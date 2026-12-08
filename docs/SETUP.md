# Setting up Slack AI

Slack AI is a Cloudflare Worker with two Durable Objects. One deployment serves any number of bots in one Slack workspace.

## What you need

- **A Cloudflare account** with a domain on it. The admin page needs Cloudflare Access, which is simplest on your own domain.
- **A Slack workspace** where you can create and install apps. Each bot is its own app; free workspaces allow 10 apps in total.
- **An API key for each model provider** you want to use: Anthropic, OpenAI, Google AI Studio, Ollama Cloud, or an OpenAI-compatible service.
- **On your own machine:** Node.js 22 or later, and git.

The Workers Free plan works for light use. Durable Objects with SQLite storage are included. A long model turn with many tool calls can exceed the free plan's CPU limits; the paid plan removes that worry.

## 1. Deploy the Worker

```sh
git clone https://github.com/mike-nott/slack-ai.git
cd slack-ai
npm ci
cp wrangler.jsonc wrangler.local.jsonc
```

Edit `wrangler.local.jsonc`, which git ignores. Pick one of the two ways to serve it:

**On its own hostname**, for example `ai.example.com`:

```jsonc
"workers_dev": false,
"routes": [{ "pattern": "ai.example.com", "custom_domain": true }],
"vars": {
  "BASE_PATH": "",
  "ACCESS_TEAM_DOMAIN": "yourteam.cloudflareaccess.com",
  "ACCESS_AUD": "",            // filled in at step 2
  "SIBLING_ADMINS": ""
}
```

**Under a path on a hostname another Worker already serves**, for example `hub.example.com/ai`. A path route takes priority over the other Worker's custom domain, so neither needs changing:

```jsonc
"workers_dev": false,
"routes": [{ "pattern": "hub.example.com/ai*", "zone_name": "example.com" }],
"vars": {
  "BASE_PATH": "/ai",
  "ACCESS_TEAM_DOMAIN": "yourteam.cloudflareaccess.com",
  "ACCESS_AUD": "",            // the existing Access app's AUD tag, if it covers the hostname
  // Optional: a tab bar linking the admin pages.
  "SIBLING_ADMINS": "Hub=https://hub.example.com/,Slack AI=https://hub.example.com/ai/"
}
```

Then deploy and set the key that encrypts every stored API key and Slack token:

```sh
npx wrangler login
npx wrangler deploy -c wrangler.local.jsonc
openssl rand -base64 32 | npx wrangler secret put ENCRYPTION_KEY -c wrangler.local.jsonc
```

The key isn't stored anywhere else. If you lose or change it, re-enter every bot's API key and Slack details on the admin page.

## 2. Protect the admin page with Cloudflare Access

The admin page refuses every visitor until Access is set up. The Slack events path must stay outside Access, because Slack calls it (each request is checked with that bot's signing secret).

In the Cloudflare dashboard, under **Zero Trust → Access → Applications**:

1. **The main app.** Add a self-hosted application for your hostname, with an **Allow** policy for the people who run the bots. If your hostname already has one (the path setup above), it covers the admin page too.
2. **A bypass for Slack.** Add a second self-hosted application for the same hostname with the path `slack` (or `ai/slack` under a base path). Give it a **Bypass** policy for **Everyone**.
3. **The audience tag.** Copy the main app's **Application Audience (AUD) Tag** into `ACCESS_AUD`, and check `ACCESS_TEAM_DOMAIN` matches **Zero Trust → Settings**.

Deploy again, then open the admin page. You should get the Access login first.

## 3. Add a bot

On the admin page, under **Bots**:

1. **Fill in the bot.** Give it a name (its @tag, such as `opus`), choose the provider, paste the API key, and click **Load models** to pick the model. Prices fill in for known models; set them yourself for others, or leave them at 0. Optionally set a monthly cap and an effort level.
2. **Save it.** A panel opens with a **Create the Slack app** button. It opens Slack with the app's name, scopes, events and request URL filled in. Pick your workspace and create it.
3. **Install the app** to your workspace (**Install App** in Slack). Optionally upload the bot's picture under **Basic Information**.
4. **Connect it.** Copy the **Bot User OAuth Token** and the **Signing Secret** into the panel and click **Connect**.
5. **Test it.** **Test** checks the Slack token and makes a one-word model call.

In Slack, invite the bot to the channels where you want it (`/invite @opus`), or just DM it.

## 4. Add tools (optional)

Under **Tools**, add each remote MCP server with a name, its URL and a bearer token. **Test** connects and lists its tools. The **Bots** column is `*` for every bot, or a comma-separated list of bot names.

## 5. Adjust the prompt and limits (optional)

- **Prompt.** All bots share one system prompt. **Preview** shows it as a given bot sees it. Each bot can also have extra instructions of its own.
- **Access and limits.** Choose whether everyone in the workspace can use the bots or only an allowlist of Slack user ids. Set the bot-to-bot turn limit, how many messages of history a bot reads, steps per turn, tool timeout and the maximum spend per turn.

## Using the bots

- **Ask one:** `@sol what changed in the latest Node release?`
- **Ask several:** `@opus @neon @sol which of these approaches is better, and why?` Each answers independently.
- **Discussion:** `@opus @neon discuss whether we should rewrite this in Rust`. They answer, then take turns until they conclude or reach the turn limit.
- **Follow up:** reply in the thread without a tag, and the bot that spoke last answers.
- **Stop:** reply `stop` in the thread.
- **Spend:** DM any bot `costs`.

## Operating it

- **Logs:** `npx wrangler tail -c wrangler.local.jsonc`.
- **Updating:** `git pull && npm ci && npx wrangler deploy -c wrangler.local.jsonc`. Turns in progress resume after a deploy.
- **Changing a model:** edit the bot and choose the new model. No redeploy is needed.
