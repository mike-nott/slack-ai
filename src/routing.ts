/** Base-path and sibling-admin helpers for the Worker entry. */

/** "/ai/" → "/ai"; "" or "/" → "". */
export function normaliseBase(b: string | undefined): string {
  const s = (b ?? "").trim().replace(/\/+$/, "");
  return s && !s.startsWith("/") ? `/${s}` : s;
}

/** Path relative to the base, or null when the request is outside it. */
export function relativePath(pathname: string, base: string): string | null {
  if (!base) return pathname;
  if (pathname === base) return "/";
  return pathname.startsWith(`${base}/`) ? pathname.slice(base.length) : null;
}

export function parseSiblings(v: string | undefined): Array<{ name: string; url: string }> {
  return (v ?? "")
    .split(",")
    .map((p) => p.trim())
    .filter(Boolean)
    .map((p) => {
      const i = p.indexOf("=");
      return i > 0 ? { name: p.slice(0, i).trim(), url: p.slice(i + 1).trim() } : null;
    })
    .filter((x): x is { name: string; url: string } => Boolean(x?.name && /^https?:\/\//.test(x.url)));
}
