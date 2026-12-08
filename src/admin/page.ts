/**
 * The admin page: one self-contained HTML document talking to <base>/api/*.
 * Same look as the ClaudeCode Slack hub's admin page, so the two read as one product.
 */

export interface AdminPageOptions {
  base: string;
  origin: string;
  /** Optional tab bar linking sibling admin pages. */
  siblings: Array<{ name: string; url: string }>;
  /** This page's own URL, to highlight its tab. */
  self: string;
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

function tabs(o: AdminPageOptions): string {
  if (!o.siblings.length) return "";
  const norm = (u: string) => u.replace(/\/+$/, "");
  const list = o.siblings.some((s) => norm(s.url) === norm(o.self)) ? o.siblings : [...o.siblings, { name: "Slack AI", url: o.self }];
  return `<nav class="tabs">${list
    .map((s) => `<a href="${esc(s.url)}"${norm(s.url) === norm(o.self) ? ' class="on"' : ""}>${esc(s.name)}</a>`)
    .join("")}</nav>`;
}

export function adminPage(o: AdminPageOptions): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Slack AI</title>
<style>
  :root {
    color-scheme: light dark;
    --bg: #f6f5f1; --card: #ffffff; --text: #1f1e1c; --muted: #7a766e; --line: #e8e5de; --soft: #f3f1ec;
    --accent: #d97757; --accent-hover: #c4663f; --ok: #2f9e5b; --ok-bg: #e2f3e8; --off-bg: #efede8;
    --danger: #c2412d; --input: #ffffff; --shadow: 0 1px 2px rgba(0,0,0,.04), 0 6px 20px rgba(0,0,0,.04);
  }
  @media (prefers-color-scheme: dark) {
    :root { --bg: #151413; --card: #1e1d1b; --text: #ecebe6; --muted: #9b978f; --line: #2e2c29; --soft: #252321;
      --ok: #4cc27c; --ok-bg: #1b3124; --off-bg: #2a2826; --input: #232220; --shadow: none; }
  }
  * { box-sizing: border-box; }
  body { margin: 0; background: var(--bg); color: var(--text); font: 14px/1.5 ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif; }
  header { background: var(--card); border-bottom: 1px solid var(--line); }
  .bar { max-width: 1120px; margin: 0 auto; padding: 18px 28px; display: flex; align-items: center; gap: 14px; }
  .logo { width: 34px; height: 34px; border-radius: 9px; background: var(--accent); color: #fff; display: grid; place-items: center; font-weight: 700; font-size: 15px; letter-spacing: -.5px; }
  h1 { font-size: 18px; margin: 0; font-weight: 650; letter-spacing: -.2px; }
  .sub { color: var(--muted); font-size: 13px; }
  .live-count { margin-left: auto; }
  .tabs { max-width: 1120px; margin: 0 auto; padding: 0 28px; display: flex; gap: 4px; }
  .tabs a { padding: 8px 14px; color: var(--muted); text-decoration: none; font-weight: 600; border-bottom: 2px solid transparent; }
  .tabs a:hover { color: var(--text); }
  .tabs a.on { color: var(--text); border-bottom-color: var(--accent); }
  main { max-width: 1120px; margin: 0 auto; padding: 24px 28px 60px; display: grid; gap: 20px; }
  .card { background: var(--card); border: 1px solid var(--line); border-radius: 12px; box-shadow: var(--shadow); overflow: hidden; }
  .card-head { padding: 16px 20px 12px; }
  h2 { font-size: 15px; margin: 0; font-weight: 650; }
  h3 { font-size: 13.5px; margin: 0 0 8px; font-weight: 650; }
  .hint { color: var(--muted); font-size: 13px; margin-top: 2px; }
  .card-foot { padding: 14px 20px; background: var(--soft); border-top: 1px solid var(--line); }
  .card-body { padding: 0 20px 16px; }
  table { width: 100%; border-collapse: collapse; }
  th { text-align: left; font-size: 11.5px; font-weight: 600; text-transform: uppercase; letter-spacing: .04em; color: var(--muted); padding: 8px 20px; border-top: 1px solid var(--line); border-bottom: 1px solid var(--line); background: var(--soft); }
  td { padding: 12px 20px; border-bottom: 1px solid var(--line); vertical-align: middle; }
  tbody tr:last-child td { border-bottom: 0; }
  tbody tr:hover td { background: color-mix(in srgb, var(--soft) 60%, transparent); }
  td.empty { color: var(--muted); text-align: center; padding: 28px 20px; }
  td.num, th.num { text-align: right; font-variant-numeric: tabular-nums; }
  .muted { color: var(--muted); } .small { font-size: 12.5px; }
  code { font: 12px/1.4 ui-monospace, "SF Mono", Menlo, monospace; background: var(--soft); border: 1px solid var(--line); padding: 1px 6px; border-radius: 5px; }
  .pill { display: inline-flex; align-items: center; gap: 6px; font-size: 12px; font-weight: 600; padding: 2px 10px 2px 8px; border-radius: 999px; background: var(--off-bg); color: var(--muted); white-space: nowrap; }
  .pill::before { content: ""; width: 7px; height: 7px; border-radius: 50%; background: currentColor; opacity: .7; }
  .pill.live { background: var(--ok-bg); color: var(--ok); }
  .pill.live::before { opacity: 1; box-shadow: 0 0 0 3px color-mix(in srgb, var(--ok) 25%, transparent); }
  .badge { font-size: 12px; font-weight: 600; color: var(--accent); }
  input, select, textarea { font: inherit; color: var(--text); background: var(--input); border: 1px solid var(--line); border-radius: 8px; padding: 7px 10px; min-width: 0; }
  textarea { width: 100%; font: 12.5px/1.5 ui-monospace, "SF Mono", Menlo, monospace; }
  input:focus, select:focus, textarea:focus { outline: none; border-color: var(--accent); box-shadow: 0 0 0 3px color-mix(in srgb, var(--accent) 20%, transparent); }
  .btn { font: inherit; font-weight: 600; border-radius: 8px; padding: 7px 14px; cursor: pointer; border: 1px solid transparent; background: var(--accent); color: #fff; white-space: nowrap; text-decoration: none; display: inline-block; }
  .btn:hover { background: var(--accent-hover); }
  .btn.ghost { background: transparent; color: var(--muted); border-color: var(--line); padding: 5px 11px; font-size: 13px; }
  .btn.ghost:hover { color: var(--text); background: var(--soft); }
  .btn.danger:hover { color: var(--danger); border-color: color-mix(in srgb, var(--danger) 40%, transparent); }
  .btn[disabled] { opacity: .5; cursor: default; }
  form { margin: 0; }
  .row { display: flex; gap: 10px; flex-wrap: wrap; align-items: center; }
  .row + .row { margin-top: 10px; }
  .row input { flex: 1 1 160px; } .row select { flex: 0 1 200px; }
  .row input.sm { flex: 0 1 110px; }
  label.f { display: flex; flex-direction: column; gap: 4px; font-size: 12px; color: var(--muted); font-weight: 600; flex: 1 1 160px; }
  label.f.sm { flex: 0 1 120px; }
  /* Inside a stacked label the row's flex sizes would apply to height, so reset them. */
  label.f input, label.f select, label.f textarea { flex: none; width: 100%; }
  .actions { display: flex; gap: 6px; flex-wrap: wrap; }
  .panel { margin-top: 12px; padding: 14px 16px; border: 1px solid var(--accent); background: color-mix(in srgb, var(--accent) 6%, var(--card)); border-radius: 10px; }
  .panel ol { margin: 6px 0 12px; padding-left: 20px; }
  .panel li { margin: 4px 0; }
  pre.preview { white-space: pre-wrap; background: var(--soft); border: 1px solid var(--line); border-radius: 8px; padding: 12px; font: 12px/1.5 ui-monospace, "SF Mono", Menlo, monospace; max-height: 420px; overflow: auto; margin: 10px 0 0; }
  .result { margin-top: 8px; font-size: 13px; }
  #err { display: none; background: color-mix(in srgb, var(--danger) 10%, var(--card)); color: var(--danger); border: 1px solid color-mix(in srgb, var(--danger) 35%, transparent); border-radius: 10px; padding: 12px 16px; white-space: pre-wrap; }
  #err:not(:empty) { display: block; }
  #flash { position: fixed; bottom: 20px; right: 20px; background: var(--text); color: var(--bg); padding: 10px 16px; border-radius: 10px; font-weight: 600; opacity: 0; transition: opacity .2s; pointer-events: none; }
  #flash.show { opacity: 1; }
  @media (max-width: 760px) { .bar, main, .tabs { padding-left: 16px; padding-right: 16px; } td, th { padding-left: 12px; padding-right: 12px; } }
</style>
</head>
<body>
<header>
  <div class="bar">
    <div class="logo">AI</div>
    <div><h1>Slack AI</h1><div class="sub">AI models as Slack bots, one Slack app per model</div></div>
    <div class="live-count" id="count"></div>
  </div>
  ${tabs(o)}
</header>

<main>
<div id="err"></div>

<section class="card">
  <div class="card-head"><h2>Providers</h2><div class="hint">One API key per provider, shared by its bots. OpenRouter, Fireworks and similar services are "OpenAI-compatible" with their own base URL.</div></div>
  <table id="providers"><thead><tr><th>Provider</th><th>Type</th><th>Key</th><th>Bots</th><th></th></tr></thead><tbody></tbody></table>
  <div class="card-foot">
    <form id="providerForm" class="row">
      <input name="name" placeholder="Name, e.g. anthropic or openrouter" required pattern="[a-z0-9][a-z0-9-]*">
      <select name="kind"><option value="anthropic">Anthropic</option><option value="openai">OpenAI</option><option value="google">Google</option><option value="ollama">Ollama Cloud</option><option value="openai-compatible">OpenAI-compatible</option></select>
      <input name="base_url" placeholder="Base URL (OpenAI-compatible only)" hidden>
      <input name="api_key" type="password" autocomplete="off" placeholder="API key (empty keeps the saved one)">
      <button class="btn">Save provider</button>
    </form>
  </div>
</section>

<section class="card">
  <div class="card-head"><h2>Bots</h2><div class="hint">Each bot is its own Slack app backed by one model. Tag it in a channel or DM it.</div></div>
  <table id="bots"><thead><tr><th>Bot</th><th>Model</th><th>Slack</th><th class="num">This month</th><th></th></tr></thead><tbody></tbody></table>
  <div class="card-foot">
    <div id="connect"></div>
    <form id="botForm">
      <h3 id="botFormTitle">Add a bot</h3>
      <div class="row">
        <label class="f">Name (the @tag)<input name="slug" placeholder="e.g. opus" required pattern="[a-z0-9][a-z0-9-]*"></label>
        <label class="f">Shown as<input name="display_name" placeholder="e.g. Opus"></label>
        <label class="f">Provider<select name="provider" required></select></label>
      </div>
      <div class="row">
        <label class="f">Model<input name="model" list="modelList" placeholder="e.g. claude-opus-5-5" required></label>
        <datalist id="modelList"></datalist>
        <label class="f sm">Effort<select name="effort"><option value="auto">Model default</option><option>low</option><option>medium</option><option>high</option><option>xhigh</option><option>max</option></select></label>
        <button type="button" class="btn ghost" id="loadModels" style="align-self:flex-end">Load models</button>
      </div>
      <div class="row">
        <label class="f">Own API key (optional: overrides the provider's key for this bot)<input name="api_key" type="password" autocomplete="off" placeholder="Leave empty to use the provider's key"></label>
      </div>
      <div class="row">
        <label class="f sm">Input $/M<input name="price_in" inputmode="decimal" placeholder="auto"></label>
        <label class="f sm">Cached $/M<input name="price_cached" inputmode="decimal" placeholder="auto"></label>
        <label class="f sm">Cache write $/M<input name="price_write" inputmode="decimal" placeholder="auto"></label>
        <label class="f sm">Output $/M<input name="price_out" inputmode="decimal" placeholder="auto"></label>
        <label class="f sm">Monthly cap $<input name="monthly_cap" inputmode="decimal" placeholder="0 = none"></label>
      </div>
      <div class="row">
        <label class="f">Extra instructions for this bot (optional)<textarea name="instructions" rows="2"></textarea></label>
      </div>
      <div class="row">
        <button class="btn">Save bot</button>
        <button type="button" class="btn ghost" id="botReset">Clear</button>
        <span class="muted small">Prices fill in automatically for known models.</span>
      </div>
    </form>
  </div>
</section>

<section class="card">
  <div class="card-head"><h2>Tools</h2><div class="hint">Remote MCP servers the bots can use. Tick which bots get each server; "*" means all of them.</div></div>
  <table id="servers"><thead><tr><th>Server</th><th>URL</th><th>Token</th><th>Bots</th><th>Status</th><th></th></tr></thead><tbody></tbody></table>
  <div class="card-foot">
    <form id="serverForm" class="row">
      <input name="name" placeholder="Name, e.g. web" required pattern="[a-z0-9][a-z0-9_-]*">
      <input name="url" placeholder="https://example.com/mcp" required>
      <input name="token" type="password" autocomplete="off" placeholder="Bearer token (empty keeps the saved one)">
      <input name="bots" class="sm" placeholder="* or opus,sol">
      <button class="btn">Save server</button>
    </form>
    <div id="serverResult" class="result"></div>
  </div>
</section>

<section class="card">
  <div class="card-head"><h2>Prompt</h2><div class="hint">The system prompt every bot shares. Placeholders: {{bot}}, {{model}}, {{provider}}, {{workspace}}, {{roster}}, {{tools}}, {{date}}, {{discussion}}. Save it empty to go back to the default.</div></div>
  <div class="card-body">
    <textarea id="prompt" rows="18"></textarea>
    <div class="row" style="margin-top:10px">
      <button class="btn" id="savePrompt">Save prompt</button>
      <button class="btn ghost" id="defaultPrompt">Load the default</button>
      <span style="flex:1"></span>
      <select id="previewBot"></select><button class="btn ghost" id="preview">Preview for this bot</button>
    </div>
    <pre class="preview" id="previewOut" hidden></pre>
  </div>
</section>

<section class="card">
  <div class="card-head"><h2>Access and limits</h2><div class="hint">Who can use the bots, and the guard rails on each turn.</div></div>
  <div class="card-foot" style="border-top:0">
    <form id="settingsForm">
      <div class="row">
        <label class="f">Who can use the bots<select name="access_mode"><option value="everyone">Everyone in the workspace</option><option value="allowlist">Only the allowlist</option></select></label>
        <label class="f">Allowlist (Slack user ids, comma-separated)<input name="allowlist" placeholder="U0123ABC,U0456DEF"></label>
        <label class="f">Workspace name (used in the prompt)<input name="workspace" placeholder="e.g. Acme"></label>
      </div>
      <div class="row">
        <label class="f sm">Bot-to-bot turns<input name="bot_turn_cap" inputmode="numeric"></label>
        <label class="f sm">Messages of history<input name="history_depth" inputmode="numeric"></label>
        <label class="f sm">Steps per turn<input name="max_steps" inputmode="numeric"></label>
        <label class="f sm">Tool timeout (s)<input name="tool_timeout_sec" inputmode="numeric"></label>
        <label class="f sm">Max $ per turn<input name="turn_cost_cap" inputmode="decimal"></label>
        <button class="btn" style="align-self:flex-end">Save</button>
      </div>
    </form>
  </div>
</section>

<section class="card">
  <div class="card-head"><h2>Usage</h2><div class="hint">Every reply is logged with its tokens and cost. DM any bot "costs" for the same totals in Slack.</div></div>
  <table id="months"><thead><tr><th>Month</th><th>Bot</th><th class="num">Replies</th><th class="num">Tokens in</th><th class="num">Tokens out</th><th class="num">Cost</th></tr></thead><tbody></tbody></table>
  <div class="card-head" style="padding-top:20px"><h3>Recent replies</h3></div>
  <table id="usage"><thead><tr><th>When</th><th>Bot</th><th>User</th><th class="num">In / cached / out</th><th>Tools</th><th class="num">Cost</th><th></th></tr></thead><tbody></tbody></table>
</section>
</main>
<div id="flash"></div>

<script>
const BASE = ${JSON.stringify(o.base)};
const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const money = (n) => "$" + (Number(n) || 0).toFixed(Number(n) > 0 && Number(n) < 0.01 ? 4 : 2);
const num = (n) => (Number(n) || 0).toLocaleString("en-GB");
const ago = (t) => { if (!t) return ""; const s = Math.round((Date.now() - t) / 1000); return s < 90 ? s + "s ago" : s < 5400 ? Math.round(s / 60) + "m ago" : s < 129600 ? Math.round(s / 3600) + "h ago" : Math.round(s / 86400) + "d ago"; };
const PROVIDERS = { anthropic: "Anthropic", openai: "OpenAI", google: "Google", ollama: "Ollama Cloud", "openai-compatible": "OpenAI-compatible" };
let state = null;

async function api(path, body) {
  const res = await fetch(BASE + path, body ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : {});
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || res.statusText);
  return data;
}
function showError(e) { $("#err").textContent = e ? String(e.message || e) : ""; if (e) window.scrollTo({ top: 0, behavior: "smooth" }); }
function flash(text) { const f = $("#flash"); f.textContent = text; f.classList.add("show"); setTimeout(() => f.classList.remove("show"), 1800); }

async function load() {
  try {
    state = await api("/api/state");
    showError();
    renderProviders(); renderBots(); renderServers(); renderSettings(); renderUsage();
  } catch (e) { showError(e); }
}

function renderProviders() {
  $("#providers tbody").innerHTML = state.providers.map((p) =>
    "<tr><td><b>" + esc(p.name) + "</b>" + (p.base_url ? '<div class="muted small">' + esc(p.base_url) + "</div>" : "") + "</td><td>" + esc(PROVIDERS[p.kind] || p.kind) +
    "</td><td><code>…" + esc(p.api_key_hint || "") + "</code></td><td>" + (p.bots.length ? p.bots.map((b) => "@" + esc(b)).join(", ") : '<span class="muted">none</span>') +
    '</td><td><div class="actions"><button class="btn ghost" data-pedit="' + esc(p.name) + '">Edit</button><button class="btn ghost danger" data-pdelete="' + esc(p.name) + '">Delete</button></div></td></tr>'
  ).join("") || '<tr><td colspan="5" class="empty">No providers yet. Add one below, then add bots that use it.</td></tr>';
  const sel = botForm.provider, cur = sel.value;
  sel.innerHTML = state.providers.map((p) => '<option value="' + esc(p.name) + '">' + esc(p.name) + "</option>").join("") || '<option value="">Add a provider first</option>';
  if (cur && state.providers.some((p) => p.name === cur)) sel.value = cur;
}

function renderBots() {
  const s = state;
  $("#bots tbody").innerHTML = s.bots.map((b) => {
    const slack = b.connected ? '<span class="pill live">connected</span><div class="muted small">' + esc(b.team_name || "") + "</div>" : '<span class="pill">not connected</span>';
    const cap = b.monthly_cap > 0 ? ' <span class="muted">of ' + money(b.monthly_cap) + "</span>" : "";
    return "<tr><td><b>@" + esc(b.slug) + "</b>" + (b.enabled ? "" : ' <span class="badge">off</span>') + '<div class="muted small">' + esc(b.display_name) + "</div></td>" +
      "<td>" + esc(b.model) + '<div class="muted small">' + esc(b.provider) + " · effort " + esc(b.effort) + (b.own_key_hint ? " · own key …" + esc(b.own_key_hint) : "") + "</div></td>" +
      "<td>" + slack + '</td><td class="num">' + money(b.spent) + cap + "</td>" +
      '<td><div class="actions"><button class="btn ghost" data-edit="' + esc(b.slug) + '">Edit</button><button class="btn ghost" data-connect="' + esc(b.slug) + '">' + (b.connected ? "Slack app" : "Connect Slack") + "</button>" +
      '<button class="btn ghost" data-test="' + esc(b.slug) + '">Test</button><button class="btn ghost" data-toggle="' + esc(b.slug) + '">' + (b.enabled ? "Turn off" : "Turn on") + "</button>" +
      '<button class="btn ghost danger" data-delete="' + esc(b.slug) + '">Delete</button></div><div class="result" id="test-' + esc(b.slug) + '"></div></td></tr>';
  }).join("") || '<tr><td colspan="5" class="empty">No bots yet. Add one below.</td></tr>';
  const n = s.bots.filter((b) => b.connected && b.enabled).length;
  $("#count").innerHTML = '<span class="pill' + (n ? " live" : "") + '">' + n + " bot" + (n === 1 ? "" : "s") + " live</span>";
  const sel = $("#previewBot"), cur = sel.value;
  sel.innerHTML = s.bots.map((b) => '<option value="' + esc(b.slug) + '">@' + esc(b.slug) + "</option>").join("");
  if (cur) sel.value = cur;
}

function renderServers() {
  $("#servers tbody").innerHTML = state.servers.map((x) =>
    "<tr><td><b>" + esc(x.name) + "</b></td><td><code>" + esc(x.url) + "</code></td><td>" + (x.token_hint ? "<code>…" + esc(x.token_hint) + "</code>" : '<span class="muted">none</span>') +
    "</td><td>" + esc(x.bots) + '</td><td><span class="pill' + (x.enabled ? ' live">on' : '">off') + "</span></td>" +
    '<td><div class="actions"><button class="btn ghost" data-stest="' + esc(x.name) + '">Test</button><button class="btn ghost" data-sedit="' + esc(x.name) + '">Edit</button>' +
    '<button class="btn ghost" data-stoggle="' + esc(x.name) + '">' + (x.enabled ? "Turn off" : "Turn on") + '</button><button class="btn ghost danger" data-sdelete="' + esc(x.name) + '">Delete</button></div></td></tr>'
  ).join("") || '<tr><td colspan="6" class="empty">No tools yet. Add an MCP server below.</td></tr>';
}

function renderSettings() {
  const f = $("#settingsForm");
  for (const [k, v] of Object.entries(state.settings)) { const el = f.elements.namedItem(k); if (el && document.activeElement !== el) el.value = v; }
  const p = $("#prompt");
  if (document.activeElement !== p && !p.dataset.dirty) p.value = state.settings.prompt;
}

function renderUsage() {
  $("#months tbody").innerHTML = state.months.map((m) =>
    "<tr><td>" + esc(m.month) + "</td><td>@" + esc(m.bot) + '</td><td class="num">' + num(m.replies) + '</td><td class="num">' + num(m.tokens_in) + '</td><td class="num">' + num(m.tokens_out) + '</td><td class="num">' + money(m.cost) + "</td></tr>"
  ).join("") || '<tr><td colspan="6" class="empty">Nothing yet.</td></tr>';
  $("#usage tbody").innerHTML = state.usage.map((u) => {
    let d = {}; try { d = JSON.parse(u.detail || "{}"); } catch {}
    const status = u.ok ? "" : '<span class="badge" title="' + esc(d.error || "") + '">' + (d.cancelled ? "stopped" : "failed") + "</span>";
    return "<tr><td>" + ago(u.ts) + "</td><td>@" + esc(u.bot) + '</td><td><code>' + esc(u.user || "") + '</code></td><td class="num">' + num(u.tokens_in) + " / " + num(u.tokens_cached) + " / " + num(u.tokens_out) +
      '</td><td class="small">' + esc((u.tools || "").split(",").filter(Boolean).length ? [...new Set((u.tools || "").split(","))].join(", ") : "") + '</td><td class="num">' + money(u.cost) + "</td><td>" + status + "</td></tr>";
  }).join("") || '<tr><td colspan="7" class="empty">No replies yet.</td></tr>';
}

// ---- bot form ----
const botForm = $("#botForm");
function resetBotForm() {
  const prov = botForm.provider.value;
  botForm.reset(); botForm.slug.readOnly = false; $("#botFormTitle").textContent = "Add a bot"; $("#modelList").innerHTML = "";
  if (prov) botForm.provider.value = prov;
  botForm.api_key.placeholder = "Leave empty to use the provider's key";
}
$("#botReset").addEventListener("click", resetBotForm);
function editBot(slug) {
  const b = state.bots.find((x) => x.slug === slug); if (!b) return;
  resetBotForm();
  $("#botFormTitle").textContent = "Edit @" + b.slug;
  botForm.slug.value = b.slug; botForm.slug.readOnly = true;
  botForm.display_name.value = b.display_name; botForm.provider.value = b.provider;
  botForm.model.value = b.model; botForm.effort.value = b.effort;
  botForm.price_in.value = b.prices.input; botForm.price_cached.value = b.prices.cached; botForm.price_write.value = b.prices.write; botForm.price_out.value = b.prices.output;
  botForm.monthly_cap.value = b.monthly_cap || ""; botForm.instructions.value = b.instructions || "";
  botForm.api_key.placeholder = b.own_key_hint ? "Own key …" + b.own_key_hint + " (leave empty to keep)" : "Leave empty to use the provider's key";
  botForm.scrollIntoView({ behavior: "smooth", block: "center" });
}
botForm.model.addEventListener("change", () => {
  // A new model: clear the price fields so the server fills in that model's prices.
  if (botForm.slug.readOnly) { const b = state.bots.find((x) => x.slug === botForm.slug.value); if (b && b.model !== botForm.model.value) for (const k of ["price_in", "price_cached", "price_write", "price_out"]) botForm[k].value = ""; }
});
$("#loadModels").addEventListener("click", async (ev) => {
  const btn = ev.target; btn.disabled = true; btn.textContent = "Loading…";
  try {
    const r = await api("/api/models", { provider: botForm.provider.value, api_key: botForm.api_key.value, slug: botForm.slug.readOnly ? botForm.slug.value : "" });
    $("#modelList").innerHTML = r.models.map((m) => '<option value="' + esc(m) + '">').join("");
    flash(r.models.length + " models loaded. Click the Model field to pick one.");
    showError();
  } catch (e) { showError(e); } finally { btn.disabled = false; btn.textContent = "Load models"; }
});
botForm.addEventListener("submit", async (ev) => {
  ev.preventDefault();
  try {
    const body = Object.fromEntries(new FormData(botForm));
    await api("/api/bots", body);
    const isNew = !botForm.slug.readOnly; const slug = body.slug;
    resetBotForm(); await load(); flash("Saved @" + slug);
    if (isNew) showConnect(slug);
  } catch (e) { showError(e); }
});

// ---- Slack connection ----
async function showConnect(slug) {
  try {
    const b = state.bots.find((x) => x.slug === slug);
    const m = await api("/api/manifest?slug=" + encodeURIComponent(slug));
    $("#connect").innerHTML = '<div class="panel"><h3>Connect @' + esc(slug) + ' to Slack</h3><ol>' +
      '<li><a class="btn" href="' + esc(m.link) + '" target="_blank" rel="noopener">Create the Slack app</a> <span class="muted small">Opens Slack with this bot\\'s settings filled in. Pick your workspace and click Create.</span></li>' +
      '<li>In the new app, open <b>Install App</b> and install it to your workspace. Upload the bot\\'s picture under <b>Basic Information</b> if you like.</li>' +
      '<li>Copy the <b>Bot User OAuth Token</b> (Install App) and the <b>Signing Secret</b> (Basic Information) into the boxes below.</li></ol>' +
      '<form id="connectForm" class="row"><input name="token" placeholder="xoxb-…" required autocomplete="off"><input name="signing_secret" type="password" placeholder="Signing secret" required autocomplete="off">' +
      '<button class="btn">' + (b && b.connected ? "Replace" : "Connect") + '</button><button type="button" class="btn ghost" id="closeConnect">Close</button></form>' +
      '<div class="muted small" style="margin-top:8px">Events URL: <code>' + esc(state.eventsBase + slug) + "</code></div></div>";
    $("#closeConnect").onclick = () => ($("#connect").innerHTML = "");
    $("#connectForm").onsubmit = async (ev) => {
      ev.preventDefault();
      try { await api("/api/bots/connect", { slug, ...Object.fromEntries(new FormData(ev.target)) }); $("#connect").innerHTML = ""; await load(); flash("@" + slug + " is connected"); }
      catch (e) { showError(e); }
    };
    $("#connect").scrollIntoView({ behavior: "smooth", block: "center" });
  } catch (e) { showError(e); }
}

// ---- providers ----
const providerForm = $("#providerForm");
const pName = providerForm.elements.namedItem("name");
const BUILTIN = ["anthropic", "openai", "google", "ollama"];
function syncProviderForm() {
  const n = pName.value.trim().toLowerCase();
  if (BUILTIN.includes(n)) providerForm.kind.value = n;
  providerForm.kind.disabled = BUILTIN.includes(n);
  providerForm.base_url.hidden = providerForm.kind.value !== "openai-compatible";
}
pName.addEventListener("input", syncProviderForm);
providerForm.kind.addEventListener("change", syncProviderForm);
providerForm.addEventListener("submit", async (ev) => {
  ev.preventDefault();
  try {
    const body = { name: pName.value, kind: providerForm.kind.value, base_url: providerForm.base_url.value, api_key: providerForm.api_key.value };
    await api("/api/providers", body); providerForm.reset(); pName.readOnly = false; syncProviderForm(); await load(); flash("Saved " + body.name);
  } catch (e) { showError(e); }
});
syncProviderForm();

// ---- servers ----
$("#serverForm").addEventListener("submit", async (ev) => {
  ev.preventDefault();
  try { const body = Object.fromEntries(new FormData(ev.target)); await api("/api/servers", body); ev.target.reset(); ev.target.elements.namedItem("name").readOnly = false; await load(); flash("Saved " + body.name); }
  catch (e) { showError(e); }
});

// ---- prompt ----
$("#prompt").addEventListener("input", (ev) => (ev.target.dataset.dirty = "1"));
$("#savePrompt").addEventListener("click", async () => {
  try { await api("/api/settings", { prompt: $("#prompt").value }); delete $("#prompt").dataset.dirty; await load(); flash("Prompt saved"); } catch (e) { showError(e); }
});
$("#defaultPrompt").addEventListener("click", () => { $("#prompt").value = state.defaultPrompt; $("#prompt").dataset.dirty = "1"; });
$("#preview").addEventListener("click", async () => {
  try { const r = await api("/api/prompt-preview?slug=" + encodeURIComponent($("#previewBot").value)); const p = $("#previewOut"); p.hidden = false; p.textContent = r.prompt; } catch (e) { showError(e); }
});

// ---- settings ----
$("#settingsForm").addEventListener("submit", async (ev) => {
  ev.preventDefault();
  try { await api("/api/settings", Object.fromEntries(new FormData(ev.target))); await load(); flash("Settings saved"); } catch (e) { showError(e); }
});

// ---- table buttons ----
document.addEventListener("click", async (ev) => {
  const b = ev.target.closest("button[data-pedit],button[data-pdelete],button[data-edit],button[data-connect],button[data-test],button[data-toggle],button[data-delete],button[data-stest],button[data-sedit],button[data-stoggle],button[data-sdelete]");
  if (!b) return;
  const d = b.dataset;
  try {
    if (d.pedit) {
      const p = state.providers.find((x) => x.name === d.pedit);
      pName.value = p.name; pName.readOnly = true; providerForm.kind.value = p.kind; providerForm.base_url.value = p.base_url || "";
      providerForm.api_key.value = ""; syncProviderForm(); providerForm.scrollIntoView({ behavior: "smooth", block: "center" });
    }
    if (d.pdelete && confirm("Delete the " + d.pdelete + " provider and its key?")) { await api("/api/providers/delete", { name: d.pdelete }); await load(); }
    if (d.edit) editBot(d.edit);
    if (d.connect) showConnect(d.connect);
    if (d.test) {
      const out = $("#test-" + CSS.escape(d.test)); out.textContent = "Testing…";
      const r = await api("/api/bots/test", { slug: d.test });
      out.innerHTML = r.error ? esc(r.error) : "Slack: " + esc(r.slack) + "<br>Model: " + esc(r.model);
    }
    if (d.toggle) { const bot = state.bots.find((x) => x.slug === d.toggle); await api("/api/bots", { slug: d.toggle, enabled: !bot.enabled }); await load(); }
    if (d.delete && confirm("Delete @" + d.delete + "? Its Slack app stays in Slack until you delete it there.")) { await api("/api/bots/delete", { slug: d.delete }); await load(); }
    if (d.stest) {
      const out = $("#serverResult"); out.textContent = "Connecting to " + d.stest + "…";
      const r = await api("/api/servers/test", { name: d.stest });
      out.innerHTML = "<b>" + esc(d.stest) + "</b>: " + r.tools.length + " tools: " + esc(r.tools.join(", "));
    }
    if (d.sedit) {
      const x = state.servers.find((s) => s.name === d.sedit); const f = $("#serverForm");
      const n = f.elements.namedItem("name"); n.value = x.name; n.readOnly = true; f.url.value = x.url; f.bots.value = x.bots; f.token.value = ""; f.scrollIntoView({ behavior: "smooth", block: "center" });
    }
    if (d.stoggle) { const x = state.servers.find((s) => s.name === d.stoggle); await api("/api/servers", { name: x.name, enabled: !x.enabled }); await load(); }
    if (d.sdelete && confirm("Delete the " + d.sdelete + " server?")) { await api("/api/servers/delete", { name: d.sdelete }); await load(); }
  } catch (e) { showError(e); if (d.stest) $("#serverResult").textContent = ""; }
});

load();
setInterval(() => { const a = document.activeElement; if (!a || !["INPUT", "SELECT", "TEXTAREA"].includes(a.tagName)) load(); }, 20000);
</script>
</body>
</html>`;
}
