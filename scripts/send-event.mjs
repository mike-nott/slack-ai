// Send a signed Slack event to a bot's events URL, the way Slack does. For local testing.
//   SIGNING_SECRET=... node scripts/send-event.mjs http://localhost:8787/slack/opus '{"type":"message","channel":"C1","user":"U1","text":"<@UOPUS> hi","ts":"1700000000.000100"}'
import { createHmac } from "node:crypto";

const [url, eventJson] = process.argv.slice(2);
const secret = process.env.SIGNING_SECRET;
if (!url || !eventJson || !secret) {
  console.error("usage: SIGNING_SECRET=... node scripts/send-event.mjs <events-url> '<event json>'");
  process.exit(1);
}
const body = JSON.stringify({ type: "event_callback", event_id: `EvTEST${Date.now()}`, event: JSON.parse(eventJson) });
const ts = Math.floor(Date.now() / 1000);
const sig = "v0=" + createHmac("sha256", secret).update(`v0:${ts}:${body}`).digest("hex");
const res = await fetch(url, {
  method: "POST",
  headers: { "Content-Type": "application/json", "X-Slack-Request-Timestamp": String(ts), "X-Slack-Signature": sig },
  body,
});
console.log(res.status, await res.text());
