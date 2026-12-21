import { StrKey } from "@stellar/stellar-sdk";
import { err, ok, type Outcome } from "@corridor/types";
import {
  isCanonicalDomain,
  isSafeUrl,
  PROBE_USER_AGENT,
  tomlValue,
  validateToml,
} from "@corridor/probe";

export type AnchorKeyErrorCode =
  | "BAD_DOMAIN"
  | "UNSAFE_URL"
  | "FETCH_FAILED"
  | "BAD_TOML"
  | "NO_SIGNING_KEY"
  | "BAD_SIGNING_KEY";

export interface AnchorKeyError {
  readonly code: AnchorKeyErrorCode;
  readonly message: string;
}

/** The keys a receipt from one anchor may verify against right now. */
export interface AnchorSigningKeys {
  /** The `SIGNING_KEY` in the anchor's `stellar.toml` as of the last fetch (G... form). */
  readonly current: string;
  /**
   * The key the toml published before it last changed. Present only while its
   * rotation window is open, so a callback signed just before a rotation still
   * verifies. There is only ever one previous key: a second rotation inside the
   * window replaces it.
   */
  readonly previous?: string;
}

export interface AnchorKeyResolverOptions {
  readonly fetchImpl?: typeof fetch;
  /** Per-request timeout for the `stellar.toml` fetch. Default 15 seconds. */
  readonly timeoutMs?: number;
  /**
   * How long a fetched key is served from memory before the toml is read again.
   * It bounds both how often an anchor is fetched and how long a rotation goes
   * unnoticed. Default 15 minutes.
   */
  readonly ttlMs?: number;
  /**
   * How long the previous key stays valid after a change is seen, counted from
   * the fetch that saw it. `0` keeps no previous key. Default 24 hours. This is
   * provisional: the signed-receipts SEP draft (#838) is where the rotation
   * rules will be fixed.
   */
  readonly rotationWindowMs?: number;
  /** Clock in milliseconds, for tests. Default `Date.now`. */
  readonly now?: () => number;
}

export const DEFAULT_KEY_TTL_MS = 15 * 60_000;
export const DEFAULT_ROTATION_WINDOW_MS = 24 * 60 * 60_000;
const DEFAULT_TIMEOUT_MS = 15_000;

interface CacheEntry {
  readonly current: string;
  readonly fetchedAt: number;
  readonly previous?: string;
  readonly previousUntil?: number;
}

const failure = (
  code: AnchorKeyErrorCode,
  message: string,
): Outcome<AnchorSigningKeys, AnchorKeyError> => err({ code, message });

const describe = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/**
 * Finds the key an anchor signs its receipts with: the `SIGNING_KEY` in the
 * `stellar.toml` at `https://<domain>/.well-known/stellar.toml`.
 *
 * A receipt callback must not cost a fetch, so a key is kept for `ttlMs` and
 * concurrent lookups for one domain share a single request. When a refresh sees
 * a different key, the old one is kept as `previous` for `rotationWindowMs`.
 *
 * Failures fail closed and are not remembered: a lookup that cannot read the
 * toml reports why, even when an expired key is cached, and the next call
 * tries again. The cache lives in memory, so a restart forgets any previous key.
 */
export class AnchorKeyResolver {
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;
  private readonly ttlMs: number;
  private readonly rotationWindowMs: number;
  private readonly now: () => number;
  private readonly cache = new Map<string, CacheEntry>();
  private readonly inflight = new Map<
    string,
    Promise<Outcome<AnchorSigningKeys, AnchorKeyError>>
  >();

  constructor(options: AnchorKeyResolverOptions = {}) {
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.ttlMs = options.ttlMs ?? DEFAULT_KEY_TTL_MS;
    this.rotationWindowMs = options.rotationWindowMs ?? DEFAULT_ROTATION_WINDOW_MS;
    this.now = options.now ?? Date.now;
  }

  async resolve(domain: string): Promise<Outcome<AnchorSigningKeys, AnchorKeyError>> {
    if (!isCanonicalDomain(domain)) {
      return failure("BAD_DOMAIN", `not a canonical domain: ${domain}`);
    }

    const cached = this.cache.get(domain);
    if (cached && this.now() - cached.fetchedAt < this.ttlMs) {
      return ok(this.view(cached));
    }

    let pending = this.inflight.get(domain);
    if (!pending) {
      pending = this.refresh(domain, cached).finally(() => this.inflight.delete(domain));
      this.inflight.set(domain, pending);
    }
    return pending;
  }

  private view(entry: CacheEntry): AnchorSigningKeys {
    const previousOpen =
      entry.previous !== undefined &&
      entry.previousUntil !== undefined &&
      this.now() < entry.previousUntil;
    return previousOpen
      ? { current: entry.current, previous: entry.previous }
      : { current: entry.current };
  }

  private async refresh(
    domain: string,
    stale: CacheEntry | undefined,
  ): Promise<Outcome<AnchorSigningKeys, AnchorKeyError>> {
    const url = `https://${domain}/.well-known/stellar.toml`;
    if (!isSafeUrl(url)) {
      return failure("UNSAFE_URL", "stellar.toml URL rejected by safety policy");
    }

    let toml: string;
    try {
      const res = await this.fetchImpl(url, {
        headers: {
          accept: "text/plain, application/toml, */*",
          "user-agent": PROBE_USER_AGENT,
        },
        signal: AbortSignal.timeout(this.timeoutMs),
      });
      if (!res.ok) return failure("FETCH_FAILED", `stellar.toml returned HTTP ${res.status}`);
      toml = await res.text();
    } catch (e) {
      return failure("FETCH_FAILED", `stellar.toml could not be read: ${describe(e)}`);
    }

    try {
      validateToml(toml);
    } catch (e) {
      return failure("BAD_TOML", `stellar.toml is not valid: ${describe(e)}`);
    }

    const signingKey = tomlValue(toml, "SIGNING_KEY");
    if (signingKey === undefined) {
      return failure("NO_SIGNING_KEY", "stellar.toml has no SIGNING_KEY");
    }
    if (!StrKey.isValidEd25519PublicKey(signingKey)) {
      return failure(
        "BAD_SIGNING_KEY",
        "SIGNING_KEY is not a valid Stellar ed25519 public key",
      );
    }

    const entry = this.next(stale, signingKey, this.now());
    this.cache.set(domain, entry);
    return ok(this.view(entry));
  }

  /** The entry after a successful fetch: a changed key retires the old one into `previous`. */
  private next(stale: CacheEntry | undefined, key: string, fetchedAt: number): CacheEntry {
    if (stale === undefined) return { current: key, fetchedAt };
    if (stale.current === key) return { ...stale, fetchedAt };
    return {
      current: key,
      fetchedAt,
      previous: stale.current,
      previousUntil: fetchedAt + this.rotationWindowMs,
    };
  }
}
