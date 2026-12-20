import { createHmac } from "node:crypto";
import { imageUrl, ogUrl } from "./index.js";

/**
 * The `s` of a signed URL: the HMAC-SHA256, in hex, of the query as sent without `s`, keyed with the
 * template's URL secret. Server-side only: the secret must never reach a browser.
 */
export function sign(query: string, secret: string): string {
  return createHmac("sha256", secret).update(query).digest("hex");
}

/** A signed image URL for a template whose URLs are set to "signed". */
export function signedImageUrl(template: string, layers: Record<string, string | number | boolean>, secret: string, options: { format?: "png" | "jpeg" | "webp" | "pdf" | "gif" | "mp4"; baseUrl?: string } = {}): string {
  const unsigned = new URL(imageUrl(template, layers, options));
  return imageUrl(template, layers, { ...options, signature: sign(unsigned.search.slice(1), secret) });
}

/** A signed `/api/og` address. */
export function signedOgUrl(template: string, pageUrl: string, secret: string, options: { baseUrl?: string } = {}): string {
  const unsigned = new URL(ogUrl(template, pageUrl, options));
  return ogUrl(template, pageUrl, { ...options, signature: sign(unsigned.search.slice(1), secret) });
}
