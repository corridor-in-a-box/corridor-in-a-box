/**
 * Redacts sensitive credentials (Stellar Ed25519 secret seeds, Bearer/JWT
 * tokens, API keys, and signer secret env assignments) from log and error
 * strings before they reach any sink or HTTP error body.
 */
export function redactSecrets(input: string): string {
  return input
    .replace(/\bS[A-Z2-7]{55}\b/g, "[REDACTED_STELLAR_SEED]")
    .replace(/\bBearer\s+[A-Za-z0-9\-._~+/]+=*/gi, "Bearer [REDACTED]")
    .replace(
      /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}\b/g,
      "[REDACTED_JWT]",
    )
    .replace(/\bapi-key-[A-Za-z0-9._-]+\b/gi, "[REDACTED_API_KEY]")
    .replace(/(CORRIDOR_SIGNER_SECRET\s*[=:]\s*)[^\s"']+/gi, "$1[REDACTED]");
}
