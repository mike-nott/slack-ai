/**
 * Shared-file classification: decide what each upload becomes
 * for the model — image part, PDF part, or text block — with caps and a
 * polite reject list. Text content passes the injection screen (untrusted).
 */

import type { SlackFileRef } from "./slack/events";

export const MAX_FILES = 3;
export const MAX_BINARY_BYTES = 10 * 1024 * 1024; // images (Gemini inline headroom)
/** PDFs are sent inline (or as extracted text), so they share the binary cap. */
export const MAX_PDF_BYTES = 20 * 1024 * 1024;
export const MAX_TEXT_CHARS = 200_000;

const IMAGE_MIMES = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);
const TEXT_MIMES = new Set(["text/csv", "text/plain", "text/tab-separated-values", "text/markdown"]);

export type Classified =
  | { kind: "image"; name: string; mediaType: string }
  | { kind: "pdf"; name: string }
  | { kind: "text"; name: string }
  | { kind: "reject"; name: string; reason: string };

/** Classify by mime type and size alone. */
export function classifyByMime(rawName: string, rawMime: string, size: number): Classified {
  const name = rawName;
  const mime = (rawMime ?? "").toLowerCase();
  if (IMAGE_MIMES.has(mime)) {
    if (size > MAX_BINARY_BYTES) return { kind: "reject", name, reason: "image over 10 MB" };
    return { kind: "image", name, mediaType: mime };
  }
  if (mime === "application/pdf") {
    if (size > MAX_PDF_BYTES) return { kind: "reject", name, reason: "PDF over 20 MB" };
    return { kind: "pdf", name };
  }
  if (TEXT_MIMES.has(mime)) {
    return { kind: "text", name };
  }
  return {
    kind: "reject",
    name,
    reason: `type "${mime || "unknown"}" isn't supported (I can read images, PDFs, CSV and plain text)`
  };
}

export function classifyFile(file: SlackFileRef): Classified {
  const name = file.name ?? file.id;
  if (!file.url_private_download) {
    return { kind: "reject", name, reason: "no downloadable content" };
  }
  return classifyByMime(name, file.mimetype ?? "", file.size ?? 0);
}

/** Decode + cap text file content; note truncation honestly. */
export function prepareTextContent(name: string, bytes: Uint8Array): string {
  let text = new TextDecoder("utf-8").decode(bytes);
  let note = "";
  if (text.length > MAX_TEXT_CHARS) {
    text = text.slice(0, MAX_TEXT_CHARS);
    note = `\n[…truncated — the file was longer than ${MAX_TEXT_CHARS} characters]`;
  }
  return `--- Attached file: ${name} ---\n${text}${note}\n--- end of ${name} ---`;
}
