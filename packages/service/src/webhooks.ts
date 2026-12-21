// Outbound payment-status webhooks (#1031). A wallet backend that started a
// payment through POST /payments can be told when it settles, completes, is
// held or fails, instead of polling GET /payments/:key.
//
// Each delivery is a JSON POST signed with HMAC-SHA256 over
// `<timestamp>.<body>`, sent in `X-Corridor-Signature: v1=<hex>` alongside
// `X-Corridor-Timestamp` (Unix seconds). A receiver recomputes the HMAC with
// the shared secret, compares in constant time and rejects stale timestamps;
// `verifyWebhookSignature()` does exactly that.
//
// Delivery is at-least-once and best-effort: a failed attempt is retried with
// bounded exponential backoff, and the same event always carries the same
// `eventId`, so a receiver that dedupes on it is safe against retries. Events
// are queued in memory, so a restart drops what was still pending; GET
// /payments/:key stays the source of truth.

import * as crypto from "node:crypto";
import { isSafeUrl } from "@corridor/probe";
import {
  silentLogger,
  type Logger,
  type PaymentStatusEvent,
  type PaymentStatusEventType,
  type PaymentStatusSink,
} from "@corridor/engine";
import { redactSecrets } from "@corridor/types";

export const WEBHOOK_SIGNATURE_HEADER = "x-corridor-signature";
export const WEBHOOK_TIMESTAMP_HEADER = "x-corridor-timestamp";
export const WEBHOOK_EVENT_ID_HEADER = "x-corridor-event-id";
/** How old a signed timestamp `verifyWebhookSignature` accepts by default. */
export const DEFAULT_WEBHOOK_TOLERANCE_SECONDS = 300;

const DEFAULTS = {
  maxAttempts: 6,
  baseDelayMs: 1_000,
  maxDelayMs: 60_000,
  timeoutMs: 10_000,
  maxPending: 1_000,
} as const;

/** Shortest secret accepted: `openssl rand -hex 32` gives 64 characters. */
const MIN_SECRET_LENGTH = 16;

export interface WebhookOptions {
  /** Where events are POSTed. Must be a public `https://` URL (see `isSafeUrl`). */
  url: string;
  /** Shared HMAC-SHA256 key. At least 16 characters; generate with `openssl rand -hex 32`. */
  secret: string;
  /** Attempts per event, the first included. Default 6. */
  maxAttempts?: number;
  /** Delay before the first retry; doubles on each retry. Default 1000 ms. */
  baseDelayMs?: number;
  /** Cap on any single retry delay, `Retry-After` included. Default 60000 ms. */
  maxDelayMs?: number;
  /** Per-attempt request timeout. Default 10000 ms. */
  timeoutMs?: number;
  /** Events allowed in flight at once; past this, new events are dropped and logged. Default 1000. */
  maxPending?: number;
  /** Injectable for tests. */
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  logger?: Logger;
}

/** The JSON body of every delivery. */
export interface WebhookPayload {
  /** Stable per transition: the same event always has the same id. Dedupe on it. */
  readonly eventId: string;
  readonly type: PaymentStatusEventType;
  /** ISO-8601 time of the state change. */
  readonly createdAt: string;
  readonly data: {
    readonly idempotencyKey: string;
    readonly corridorId: string;
    readonly state: string;
    readonly version: number;
    readonly owner?: string;
    readonly stellarTxHash?: string;
    readonly error?: string;
    readonly fallbackTo?: string;
  };
}

export type WebhookDeliveryResult =
  | { readonly delivered: true; readonly attempts: number; readonly status: number }
  | { readonly delivered: false; readonly attempts: number; readonly reason: string };

/** Why `options` cannot be used, or undefined when they can. */
export function webhookOptionsProblem(options: WebhookOptions): string | undefined {
  if (!isSafeUrl(options.url)) {
    return "webhook url must be a public https:// URL (no localhost, private or link-local hosts)";
  }
  if (options.secret.trim().length < MIN_SECRET_LENGTH) {
    return `webhook secret must be at least ${MIN_SECRET_LENGTH} characters (openssl rand -hex 32)`;
  }
  const counts: Array<[string, number | undefined, number]> = [
    ["maxAttempts", options.maxAttempts, 1],
    ["baseDelayMs", options.baseDelayMs, 0],
    ["maxDelayMs", options.maxDelayMs, 0],
    ["timeoutMs", options.timeoutMs, 1],
    ["maxPending", options.maxPending, 1],
  ];
  for (const [name, value, min] of counts) {
    if (value !== undefined && (!Number.isInteger(value) || value < min)) {
      return `webhook ${name} must be an integer of at least ${min}`;
    }
  }
  return undefined;
}

/** The id of the event a transition produces: the same for every retry and every re-emit. */
export function webhookEventId(event: PaymentStatusEvent): string {
  const digest = crypto
    .createHash("sha256")
    .update(`${event.idempotencyKey}\n${event.version}\n${event.type}`)
    .digest("hex");
  return `evt_${digest.slice(0, 32)}`;
}

export function webhookPayload(event: PaymentStatusEvent): WebhookPayload {
  return {
    eventId: webhookEventId(event),
    type: event.type,
    createdAt: new Date(event.at).toISOString(),
    data: {
      idempotencyKey: event.idempotencyKey,
      corridorId: event.corridorId,
      state: event.state,
      version: event.version,
      ...(event.owner !== undefined && { owner: event.owner }),
      ...(event.stellarTxHash && { stellarTxHash: event.stellarTxHash }),
      ...(event.error && { error: event.error }),
      ...(event.fallbackTo && { fallbackTo: event.fallbackTo }),
    },
  };
}

/** `v1=<hex HMAC-SHA256 of "<timestamp>.<body>">`, the `X-Corridor-Signature` value. */
export function signWebhookPayload(secret: string, timestamp: number, body: string): string {
  const mac = crypto.createHmac("sha256", secret).update(`${timestamp}.${body}`).digest("hex");
  return `v1=${mac}`;
}

export interface VerifyWebhookInput {
  secret: string;
  /** The raw request body, exactly as received. */
  body: string;
  /** `X-Corridor-Timestamp`. */
  timestamp: string | undefined;
  /** `X-Corridor-Signature`. May list several `v1=` values, comma-separated. */
  signature: string | undefined;
  toleranceSeconds?: number;
  now?: () => number;
}

/**
 * For receivers: true only when `signature` is a valid HMAC of `body` under
 * `secret` and `timestamp` is within `toleranceSeconds` of now.
 */
export function verifyWebhookSignature(input: VerifyWebhookInput): boolean {
  const { secret, body, timestamp, signature } = input;
  if (!timestamp || !signature || !/^\d{1,12}$/.test(timestamp)) return false;
  const ts = Number(timestamp);
  const nowSec = Math.floor((input.now ?? Date.now)() / 1000);
  const tolerance = input.toleranceSeconds ?? DEFAULT_WEBHOOK_TOLERANCE_SECONDS;
  if (Math.abs(nowSec - ts) > tolerance) return false;
  const expected = Buffer.from(signWebhookPayload(secret, ts, body));
  return signature
    .split(",")
    .map((s) => Buffer.from(s.trim()))
    .some((got) => got.length === expected.length && crypto.timingSafeEqual(got, expected));
}

/** Delay before retry number `retry` (1-based): base × 2^(retry-1), capped. */
export function webhookBackoffMs(
  retry: number,
  baseDelayMs: number = DEFAULTS.baseDelayMs,
  maxDelayMs: number = DEFAULTS.maxDelayMs,
): number {
  return Math.min(maxDelayMs, baseDelayMs * 2 ** Math.max(0, retry - 1));
}

/** 408, 425, 429 and 5xx may pass; any other non-2xx answer will not, so it is not retried. */
function isRetryableStatus(status: number): boolean {
  return status === 408 || status === 425 || status === 429 || status >= 500;
}

/** `Retry-After` in ms when it is a number of seconds, else undefined. */
function retryAfterMs(res: Response): number | undefined {
  const raw = res.headers.get("retry-after");
  if (!raw || !/^\d+$/.test(raw.trim())) return undefined;
  return Number(raw.trim()) * 1000;
}

/** The host a log line may name: never the path or query, which can carry a token. */
function safeHost(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return "invalid-url";
  }
}

/**
 * Sends each `PaymentStatusEvent` to one URL as a signed POST, retrying with
 * bounded exponential backoff. `notify` only queues, so the engine never waits
 * on a receiver.
 */
export class WebhookDispatcher implements PaymentStatusSink {
  private readonly url: string;
  private readonly secret: string;
  private readonly maxAttempts: number;
  private readonly baseDelayMs: number;
  private readonly maxDelayMs: number;
  private readonly timeoutMs: number;
  private readonly maxPending: number;
  private readonly fetchImpl: typeof fetch;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly now: () => number;
  private readonly logger: Logger;
  private readonly pending = new Set<Promise<WebhookDeliveryResult>>();

  /** Throws when `options` fail `webhookOptionsProblem`: a misconfigured sink is a startup error. */
  constructor(options: WebhookOptions) {
    const problem = webhookOptionsProblem(options);
    if (problem) throw new Error(problem);
    this.url = options.url;
    this.secret = options.secret.trim();
    this.maxAttempts = options.maxAttempts ?? DEFAULTS.maxAttempts;
    this.baseDelayMs = options.baseDelayMs ?? DEFAULTS.baseDelayMs;
    this.maxDelayMs = options.maxDelayMs ?? DEFAULTS.maxDelayMs;
    this.timeoutMs = options.timeoutMs ?? DEFAULTS.timeoutMs;
    this.maxPending = options.maxPending ?? DEFAULTS.maxPending;
    this.fetchImpl = options.fetch ?? fetch;
    this.sleep =
      options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms).unref?.()));
    this.now = options.now ?? Date.now;
    this.logger = options.logger ?? silentLogger;
  }

  notify(event: PaymentStatusEvent): void {
    if (this.pending.size >= this.maxPending) {
      this.logger.log("error", "corridor.webhook.dropped", {
        eventId: webhookEventId(event),
        type: event.type,
        idempotencyKey: event.idempotencyKey,
        pending: this.pending.size,
      });
      return;
    }
    const p = this.deliver(event);
    this.pending.add(p);
    void p.finally(() => this.pending.delete(p));
  }

  /** Events queued or being retried right now. */
  pendingCount(): number {
    return this.pending.size;
  }

  /** Resolves once every queued event has been delivered or given up on. */
  async drain(): Promise<void> {
    while (this.pending.size > 0) await Promise.all([...this.pending]);
  }

  /** Deliver one event now, retrying as configured. Never rejects. */
  async deliver(event: PaymentStatusEvent): Promise<WebhookDeliveryResult> {
    const payload = webhookPayload(event);
    const body = JSON.stringify(payload);
    const base = { eventId: payload.eventId, type: payload.type, host: safeHost(this.url) };
    let reason = "not attempted";
    for (let attempt = 1; attempt <= this.maxAttempts; attempt++) {
      const outcome = await this.attempt(payload.eventId, body);
      if (outcome.status !== undefined && outcome.status >= 200 && outcome.status < 300) {
        this.logger.log("info", "corridor.webhook.delivered", {
          ...base,
          attempt,
          status: outcome.status,
        });
        return { delivered: true, attempts: attempt, status: outcome.status };
      }
      reason = outcome.reason;
      if (!outcome.retryable || attempt === this.maxAttempts) {
        this.logger.log("error", "corridor.webhook.failed", { ...base, attempt, reason });
        return { delivered: false, attempts: attempt, reason };
      }
      const delayMs = Math.min(
        this.maxDelayMs,
        Math.max(
          webhookBackoffMs(attempt, this.baseDelayMs, this.maxDelayMs),
          outcome.retryAfterMs ?? 0,
        ),
      );
      this.logger.log("warn", "corridor.webhook.retry", { ...base, attempt, reason, delayMs });
      await this.sleep(delayMs);
    }
    return { delivered: false, attempts: this.maxAttempts, reason };
  }

  private async attempt(
    eventId: string,
    body: string,
  ): Promise<{
    status?: number;
    retryable: boolean;
    reason: string;
    retryAfterMs?: number;
  }> {
    // Signed per attempt, so a retry hours later still passes a receiver's freshness check.
    const timestamp = Math.floor(this.now() / 1000);
    try {
      const res = await this.fetchImpl(this.url, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "user-agent": "corridor-in-a-box-webhook/1",
          [WEBHOOK_EVENT_ID_HEADER]: eventId,
          [WEBHOOK_TIMESTAMP_HEADER]: String(timestamp),
          [WEBHOOK_SIGNATURE_HEADER]: signWebhookPayload(this.secret, timestamp, body),
        },
        body,
        // A redirect could point anywhere, an internal host included: never follow one.
        redirect: "manual",
        signal: AbortSignal.timeout(this.timeoutMs),
      });
      // The body is never read: free the connection.
      await res.body?.cancel().catch(() => {});
      if (res.status >= 200 && res.status < 300) {
        return { status: res.status, retryable: false, reason: "" };
      }
      const retryAfter = retryAfterMs(res);
      return {
        status: res.status,
        retryable: isRetryableStatus(res.status),
        reason: `HTTP ${res.status}`,
        ...(retryAfter !== undefined && { retryAfterMs: retryAfter }),
      };
    } catch (e) {
      const err = e as { name?: string; message?: string; cause?: { code?: string } };
      const reason =
        err.name === "TimeoutError"
          ? `timed out after ${this.timeoutMs}ms`
          : (err.cause?.code ?? err.message ?? String(e));
      return { retryable: true, reason: redactSecrets(reason) };
    }
  }
}
