/** The Slack app manifest for one bot, and the link that opens Slack's "create app" page pre-filled. */

export const BOT_SCOPES = [
  "app_mentions:read",
  "channels:history",
  "groups:history",
  "im:history",
  "mpim:history",
  "chat:write",
  "files:read",
  "files:write",
  "reactions:write",
  "users:read",
];

export const BOT_EVENTS = ["app_mention", "message.channels", "message.groups", "message.im", "message.mpim"];

export function buildManifest(bot: { slug: string; display_name: string; model: string }, eventsUrl: string) {
  return {
    display_information: {
      name: bot.display_name.slice(0, 35),
      description: `${bot.model}, in Slack`.slice(0, 140),
      background_color: "#1f1e1c",
    },
    features: {
      app_home: { home_tab_enabled: false, messages_tab_enabled: true, messages_tab_read_only_enabled: false },
      bot_user: { display_name: bot.slug, always_online: true },
    },
    oauth_config: { scopes: { bot: BOT_SCOPES } },
    settings: {
      event_subscriptions: { request_url: eventsUrl, bot_events: BOT_EVENTS },
      org_deploy_enabled: false,
      socket_mode_enabled: false,
      token_rotation_enabled: false,
    },
  };
}

export function createAppLink(manifest: object): string {
  return `https://api.slack.com/apps?new_app=1&manifest_json=${encodeURIComponent(JSON.stringify(manifest))}`;
}
