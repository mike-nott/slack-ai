/** Worker entry: Slack events, the admin page and its API, all under BASE_PATH. */

import { Hub } from "./hub";
import { ThreadAgent, hubStub } from "./thread";
import { verifyAccess } from "./access";
import { adminPage } from "./admin/page";
import { normaliseBase, parseSiblings, relativePath } from "./routing";
import type { Env } from "./types";

export { Hub, ThreadAgent };

export default {
  async fetch(req: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(req.url);
    const base = normaliseBase(env.BASE_PATH);
    const path = relativePath(url.pathname, base);
    if (path === null) return new Response("not found", { status: 404 });

    // Slack Events API: one URL per bot, <base>/slack/<slug>. Signature checked in the Hub.
    const slack = path.match(/^\/slack\/([a-z0-9-]+)$/);
    if (slack && req.method === "POST") {
      const raw = await req.text();
      const v = await hubStub(env).verifySlack(slack[1], req.headers.get("X-Slack-Request-Timestamp") ?? "", req.headers.get("X-Slack-Signature") ?? "", raw);
      if (v.kind === "reject") return new Response("bad request", { status: 401 });
      if (v.kind === "challenge") return Response.json({ challenge: v.challenge });
      // Answer Slack at once; the event is handled after the response.
      ctx.waitUntil(hubStub(env).handleSlackEvent(slack[1], v.envelope));
      return new Response("ok");
    }

    // Everything else is the admin page and its API, behind Cloudflare Access.
    const open = env.DEV_ADMIN_OPEN === "1" && url.hostname === "localhost";
    const who = open ? "local-dev" : await verifyAccess(req, { teamDomain: env.ACCESS_TEAM_DOMAIN, aud: env.ACCESS_AUD });
    if (!who) return new Response("forbidden: Cloudflare Access required", { status: 403 });

    if (path === "/" || path === "") {
      if (url.pathname === base && base) return Response.redirect(`${url.origin}${base}/`, 302);
      const html = adminPage({ base, origin: url.origin, siblings: parseSiblings(env.SIBLING_ADMINS), self: `${url.origin}${base}/` });
      return new Response(html, { headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" } });
    }
    if (path.startsWith("/api/")) {
      let body: unknown = undefined;
      if (req.method === "POST") {
        try {
          body = await req.json();
        } catch {
          return Response.json({ error: "invalid JSON" }, { status: 400 });
        }
      }
      const r = await hubStub(env).api(req.method, path, url.search, body, url.origin, base);
      return new Response(r.json, { status: r.status, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } });
    }
    return new Response("not found", { status: 404 });
  },
} satisfies ExportedHandler<Env>;
