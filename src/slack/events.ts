/** Slack Events API types and small routing helpers. */

export interface SlackFileRef {
  id: string;
  name?: string;
  mimetype?: string;
  size?: number;
  url_private_download?: string;
}

export interface SlackEvent {
  type: string;
  subtype?: string;
  bot_id?: string;
  app_id?: string;
  user?: string;
  username?: string;
  text?: string;
  ts: string;
  thread_ts?: string;
  channel: string;
  channel_type?: string;
  files?: SlackFileRef[];
}

export interface SlackEnvelope {
  type: string; // event_callback | url_verification
  team_id?: string;
  api_app_id?: string;
  event_id?: string;
  challenge?: string;
  event?: SlackEvent;
}

/** Subtypes that still carry a real message. Everything else (edits, joins, deletes) is ignored. */
const MESSAGE_SUBTYPES = new Set([undefined, "bot_message", "file_share", "thread_broadcast"]);

export function isRoutableMessage(e: SlackEvent): boolean {
  if (e.type !== "message" && e.type !== "app_mention") return false;
  if (!MESSAGE_SUBTYPES.has(e.subtype)) return false;
  if (e.user === "USLACKBOT") return false;
  return Boolean((e.text ?? "").trim() || e.files?.length);
}

export function mentions(text: string | undefined): string[] {
  return [...(text ?? "").matchAll(/<@([A-Z0-9]+)(?:\|[^>]*)?>/g)].map((m) => m[1]);
}

/** Slack's text with every <@U…> mention removed, for keyword checks. */
export function withoutMentions(text: string | undefined): string {
  return (text ?? "").replace(/<@[A-Z0-9]+(?:\|[^>]*)?>/g, " ").replace(/\s+/g, " ").trim();
}
