# Setting up Slack AI

Slack AI is a Cloudflare Worker with two Durable Objects. One deployment serves any number of bots in one Slack workspace.

## What you need

- **A Cloudflare account** with a domain on it. The admin page needs Cloudflare Access, which is simplest on your own domain.
- **A Slack workspace** where you can create and install apps. Each bot is its own app; free workspaces allow 10 apps in total.
- **API keys** for the model providers you want: Anthropic, OpenAI, Google AI Studio (paid tier), Ollama Cloud, or any OpenAI-compatible service such as OpenRouter or Fireworks.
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

The key isn't stored anywhere else. If you lose or change it, re-enter the provider keys, MCP tokens and Slack details on the admin page.

## 2. Protect the admin page with Cloudflare Access

The admin page refuses every visitor until Access is set up. The Slack events path must stay outside Access, because Slack calls it; each of those requests is checked with that bot's signing secret instead.

In the Cloudflare dashboard, go to **Zero Trust → Access controls → Applications**:

1. **Add the admin app.** Select **Create new application → Self-hosted and private → Add public hostname**. Choose your domain, and the path if you use one (for example `ai`). Add a policy with the action **Allow** that includes your email address. Select **Create**.
2. **Add the bypass for Slack.** Create a second application the same way, with the path `slack` (or `ai/slack` under a base path). Give it a policy with the action **Bypass** that includes **Everyone**.
3. **Copy the audience tag.** Open the admin app and copy its **Application Audience (AUD) Tag** into `ACCESS_AUD`. Check that `ACCESS_TEAM_DOMAIN` is your team domain, for example `yourteam.cloudflareaccess.com`.

Deploy again, then open the admin page. You should see the Access login first.

If another Worker already shares the hostname and has its own Access app, give Slack AI its own app for its path, as above. A more specific path takes precedence, and keeps each admin page's access separate. `ACCESS_AUD` accepts several tags separated by commas.

## 3. Add providers and bots

On the admin page:

1. **Add each provider's key** under **Providers**. Use the name `anthropic`, `openai`, `google` or `ollama` for those services. For OpenRouter, Fireworks and other OpenAI-compatible services, choose any name, set the type to **OpenAI-compatible** and enter its base URL (for example `https://openrouter.ai/api/v1`). One key serves every bot on that provider.
2. **Add a bot** under **Bots**. Give it a name (its @tag, such as `opus`), choose the provider, click **Load models**, and pick the model. Prices fill in for known models; set them yourself for others, or leave them at 0. Optionally, set a monthly cap, an effort level or the bot's own API key.
3. **Save it.** A panel opens with a **Create the Slack app** button. It opens Slack with the app's name, permissions, events and request URL filled in. Pick your workspace and create it.
4. **Install the app** to your workspace from the app's settings in Slack. To give the bot a picture, upload one under **Basic Information → Display Information → App icon**.
5. **Connect it.** Copy the **Bot User OAuth Token** (it starts with `xoxb-`) and the **Signing Secret** (under **Basic Information**) into the panel, then select **Connect**.
6. **Test it.** **Test** checks the Slack token and makes a one-word call to the model.

In Slack, invite the bots to a channel (`/invite @opus @sol`), or DM one.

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
- **Rotating a provider key:** edit the provider and paste the new key. Every bot on it uses the new key straight away.
