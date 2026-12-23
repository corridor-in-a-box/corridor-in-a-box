// A sender's own record of the quote it accepted (#928). It is the sender's word,
// not the anchor's signature, and is labelled so.

import { createHash } from "node:crypto";

export interface QuoteCommitment {
  readonly provenance: "sender-recorded";
  readonly idempotencyKey: string;
  /** SHA-256 of the quote as JSON with sorted keys, hex. */
  readonly quoteHash: string;
}

export function quoteHash(quote: object): string {
  const sorted = JSON.stringify(quote, (_key, value: unknown) =>
    value && typeof value === "object" && !Array.isArray(value)
      ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)))
      : value,
  );
  return createHash("sha256").update(sorted).digest("hex");
}
