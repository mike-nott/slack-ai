/**
 * Conversation context, read live from Slack: the thread (or recent channel / DM history)
 * up to and including the message being answered, labelled by author. Nothing is stored.
 */

import type { ModelMessage, UserContent } from "ai";
import type { SlackApi } from "../slack/client";
import type { SlackFileRef } from "../slack/events";

export interface SlackMessage {
  ts: string;
  user?: string;
  bot_id?: string;
  username?: string;
  text?: string;
  subtype?: string;
  thread_ts?: string;
  files?: SlackFileRef[];
  bot_profile?: { name?: string };
}

/** Placeholder our bots post while thinking; never part of the context. */
export const THINKING_TEXT = "_thinking…_";
const PROGRESS_RE = /^_(thinking…|[^\n]{0,80}…)_$/;

/** ts strings compare numerically ("1700000000.000100"). */
export function tsLte(a: string, b: string): boolean {
  return Number(a) <= Number(b);
}

export async function fetchMessages(
  slack: SlackApi,
  token: string,
  channel: string,
  root: string,
  cutoffTs: string,
  depth: number,
): Promise<SlackMessage[]> {
  let msgs: SlackMessage[] = [];
  if (root) {
    let cursor: string | undefined;
    for (let page = 0; page < 5; page++) {
      const r = await slack.call(token, "conversations.replies", { channel, ts: root, limit: 200, cursor });
      if (!r.ok) throw new Error(`conversations.replies: ${r.error}`);
      msgs.push(...(r.messages ?? []));
      cursor = r.response_metadata?.next_cursor || undefined;
      if (!cursor) break;
    }
    msgs = msgs.filter((m) => tsLte(m.ts, cutoffTs));
    // Very long threads: keep the opening message plus the most recent ones.
    if (msgs.length > depth * 3) msgs = [msgs[0], ...msgs.slice(-(depth * 3 - 1))];
  } else {
    const r = await slack.call(token, "conversations.history", { channel, latest: cutoffTs, inclusive: true, limit: depth });
    if (!r.ok) throw new Error(`conversations.history: ${r.error}`);
    msgs = ((r.messages ?? []) as SlackMessage[]).reverse();
  }
  return msgs.filter((m) => !m.subtype || ["bot_message", "file_share", "thread_broadcast"].includes(m.subtype));
}

export interface Labeller {
  /** This bot's bot_id: its messages become assistant turns. */
  selfBotId: string;
  /** Name for an author (user id or bot id). */
  nameOf(m: SlackMessage): Promise<string>;
  /** Display name for a user id inside <@U…> mentions. */
  mentionName(id: string): Promise<string>;
}

/** Slack text to plain text the model reads: mentions to @names, links unwrapped, entities decoded. */
export async function readableText(text: string, mentionName: (id: string) => Promise<string>): Promise<string> {
  let out = text;
  for (const m of [...text.matchAll(/<@([A-Z0-9]+)(?:\|[^>]*)?>/g)]) {
    out = out.replace(m[0], `@${await mentionName(m[1])}`);
  }
  return out
    .replace(/<!(here|channel|everyone)>/g, "@$1")
    .replace(/<#[A-Z0-9]+\|([^>]+)>/g, "#$1")
    .replace(/<(https?:[^|>]+)\|([^>]+)>/g, "$2 ($1)")
    .replace(/<(https?:[^>]+)>/g, "$1")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
}

/**
 * Model messages from Slack messages. The trigger (last message) keeps room for file
 * parts; earlier files are named, not attached.
 */
export async function toModelMessages(
  msgs: SlackMessage[],
  label: Labeller,
  triggerParts: UserContent = [],
): Promise<ModelMessage[]> {
  const out: Array<{ role: "user" | "assistant"; parts: string[] }> = [];
  for (const [i, m] of msgs.entries()) {
    const raw = (m.text ?? "").trim();
    if (m.bot_id && PROGRESS_RE.test(raw)) continue;
    let text = await readableText(raw, label.mentionName);
    const isLast = i === msgs.length - 1;
    if (m.files?.length && !isLast) text += `\n[shared file(s): ${m.files.map((f) => f.name ?? "file").join(", ")}]`;
    if (!text.trim() && !(isLast && triggerParts.length)) continue;
    const mine = Boolean(m.bot_id) && m.bot_id === label.selfBotId;
    const role = mine ? "assistant" : "user";
    const body = mine ? text : `[${await label.nameOf(m)}]: ${text}`;
    const prev = out.at(-1);
    if (prev && prev.role === role) prev.parts.push(body);
    else out.push({ role, parts: [body] });
  }
  if (!out.length || out[0].role !== "user") out.unshift({ role: "user", parts: ["[conversation starts]"] });
  if (out.at(-1)!.role !== "user") out.push({ role: "user", parts: ["[continue]"] });
  return out.map((m, i) => {
    const text = m.parts.join("\n\n");
    if (m.role === "assistant") return { role: "assistant", content: text };
    const isLast = i === out.length - 1;
    if (isLast && triggerParts.length) return { role: "user", content: [{ type: "text", text }, ...(triggerParts as any[])] };
    return { role: "user", content: text };
  });
}
