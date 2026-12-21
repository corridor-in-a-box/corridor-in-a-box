// A Redis-backed token bucket that enforces one rate limit across every replica
// of the service. The in-process `TokenBucket` in ./index counts per process, so
// N replicas multiply the limit by N; this keeps the bucket in Redis instead.
//
// Like `Queryable` in @corridor/engine's idempotency-pg, we depend on a tiny
// structural `RedisLike` rather than a client package, so neither ioredis nor
// node-redis is forced on consumers. Adapt yours in one line:
//
//   // ioredis
//   const redis: RedisLike = {
//     eval: (script, keys, args) => client.eval(script, keys.length, ...keys, ...args),
//   };
//   // node-redis v4+
//   const redis: RedisLike = {
//     eval: (script, keys, args) =>
//       client.eval(script, { keys, arguments: args.map(String) }),
//   };

import type { RateLimiter, RateLimitOptions } from "./index";

/** The one Redis command the limiter needs. */
export interface RedisLike {
  eval(script: string, keys: string[], args: (string | number)[]): Promise<unknown>;
}

/**
 * Atomic refill-and-take. Runs entirely inside Redis, so concurrent replicas
 * cannot interleave a read and a write, and it reads the clock from Redis
 * `TIME` so replicas with skewed clocks still agree. The key expires once an
 * idle bucket would have fully refilled — at that point it is indistinguishable
 * from a new one — which mirrors the eviction in the in-process `TokenBucket`
 * and bounds memory. With no refill a drained bucket never recovers, so it
 * never expires.
 *
 * KEYS[1] bucket key; ARGV[1] capacity; ARGV[2] refill tokens per second.
 * Returns 1 when a token was taken, 0 when the bucket is empty.
 */
export const TOKEN_BUCKET_LUA = `
local capacity = tonumber(ARGV[1])
local refill = tonumber(ARGV[2])
local t = redis.call('TIME')
local now = tonumber(t[1]) * 1000 + math.floor(tonumber(t[2]) / 1000)
local s = redis.call('HMGET', KEYS[1], 'tokens', 'last')
local tokens = tonumber(s[1])
local last = tonumber(s[2])
if tokens == nil or last == nil then
  tokens = capacity
  last = now
end
tokens = math.min(capacity, tokens + ((now - last) / 1000) * refill)
local allowed = 0
if tokens >= 1 then
  tokens = tokens - 1
  allowed = 1
end
redis.call('HSET', KEYS[1], 'tokens', tostring(tokens), 'last', tostring(now))
if refill > 0 then
  redis.call('PEXPIRE', KEYS[1], math.ceil(capacity / refill * 1000))
end
return allowed
`;

export interface RedisTokenBucketOptions {
  /**
   * What `take()` answers when Redis errors. `closed` (default) rejects the
   * request, so an outage costs availability but never lets traffic past the
   * limit; `open` admits it, trading the limit for availability.
   */
  onError?: "closed" | "open";
  /** Prefix for bucket keys. Default `corridor:rl:`. */
  keyPrefix?: string;
  /**
   * Called when Redis errors, with the failure. Default writes one line to
   * stderr. The key is never passed in, since it may be derived from an API key.
   */
  log?: (message: string, error: unknown) => void;
}

const defaultLog = (message: string, error: unknown): void => {
  console.error(message, error instanceof Error ? error.message : String(error));
};

export class RedisTokenBucket implements RateLimiter {
  private readonly onError: "closed" | "open";
  private readonly keyPrefix: string;
  private readonly log: (message: string, error: unknown) => void;

  constructor(
    private readonly redis: RedisLike,
    private readonly opts: RateLimitOptions,
    options: RedisTokenBucketOptions = {},
  ) {
    this.onError = options.onError ?? "closed";
    this.keyPrefix = options.keyPrefix ?? "corridor:rl:";
    this.log = options.log ?? defaultLog;
  }

  async take(key: string): Promise<boolean> {
    try {
      const reply = await this.redis.eval(
        TOKEN_BUCKET_LUA,
        [this.keyPrefix + key],
        [this.opts.capacity, this.opts.refillPerSec],
      );
      return reply === 1 || reply === "1" || reply === true;
    } catch (error) {
      this.log(
        `corridor.ratelimit.redis_error (failing ${this.onError}, returning ${
          this.onError === "open" ? "allow" : "429"
        })`,
        error,
      );
      return this.onError === "open";
    }
  }
}

/**
 * Atomic sliding-window log rate limiter in Redis Lua (#1029).
 *
 * KEYS[1] sorted-set key; ARGV[1] limit; ARGV[2] windowMs; ARGV[3] unique member id.
 * Returns { allowed (0|1), remaining, resetSeconds }.
 */
export const SLIDING_WINDOW_LUA = `
local limit = tonumber(ARGV[1])
local windowMs = tonumber(ARGV[2])
local member = ARGV[3]
local t = redis.call('TIME')
local now = tonumber(t[1]) * 1000 + math.floor(tonumber(t[2]) / 1000)
local cutoff = now - windowMs
redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', cutoff)
local count = redis.call('ZCARD', KEYS[1])
local allowed = 0
if count < limit then
  redis.call('ZADD', KEYS[1], now, member)
  count = count + 1
  allowed = 1
end
redis.call('PEXPIRE', KEYS[1], windowMs)
local remaining = math.max(0, limit - count)
local resetSeconds = math.ceil(windowMs / 1000)
return { allowed, remaining, resetSeconds }
`;

export interface SlidingWindowOptions {
  /** Maximum requests allowed within `windowMs`. */
  readonly limit: number;
  /** Sliding window duration in milliseconds. */
  readonly windowMs: number;
}

export interface RateLimitDecision {
  readonly allowed: boolean;
  readonly limit: number;
  readonly remaining: number;
  readonly resetSeconds: number;
  /** Standard RateLimit-* response headers. */
  readonly headers: Readonly<Record<string, string>>;
}

export function rateLimitHeaders(
  limit: number,
  remaining: number,
  resetSeconds: number,
): Record<string, string> {
  return {
    "RateLimit-Limit": String(limit),
    "RateLimit-Remaining": String(Math.max(0, remaining)),
    "RateLimit-Reset": String(Math.max(0, resetSeconds)),
  };
}

export class RedisSlidingWindowLimiter implements RateLimiter {
  private readonly onError: "closed" | "open";
  private readonly keyPrefix: string;
  private readonly log: (message: string, error: unknown) => void;
  private seq = 0;

  constructor(
    private readonly redis: RedisLike,
    private readonly opts: SlidingWindowOptions,
    options: RedisTokenBucketOptions = {},
  ) {
    this.onError = options.onError ?? "closed";
    this.keyPrefix = options.keyPrefix ?? "corridor:rl:sw:";
    this.log = options.log ?? defaultLog;
  }

  async check(key: string): Promise<RateLimitDecision> {
    const resetFallback = Math.ceil(this.opts.windowMs / 1000);
    const member = `${Date.now()}-${++this.seq}`;
    try {
      const reply = await this.redis.eval(
        SLIDING_WINDOW_LUA,
        [this.keyPrefix + key],
        [this.opts.limit, this.opts.windowMs, member],
      );
      if (Array.isArray(reply) && reply.length >= 3) {
        const allowed = reply[0] === 1 || reply[0] === "1" || reply[0] === true;
        const remaining = Number(reply[1]) || 0;
        const resetSeconds = Number(reply[2]) || resetFallback;
        return {
          allowed,
          limit: this.opts.limit,
          remaining,
          resetSeconds,
          headers: rateLimitHeaders(this.opts.limit, remaining, resetSeconds),
        };
      }
      const allowed = reply === 1 || reply === "1" || reply === true;
      const remaining = allowed ? Math.max(0, this.opts.limit - 1) : 0;
      return {
        allowed,
        limit: this.opts.limit,
        remaining,
        resetSeconds: resetFallback,
        headers: rateLimitHeaders(this.opts.limit, remaining, resetFallback),
      };
    } catch (error) {
      this.log(
        `corridor.ratelimit.redis_error (failing ${this.onError}, returning ${
          this.onError === "open" ? "allow" : "429"
        })`,
        error,
      );
      const allowed = this.onError === "open";
      const remaining = allowed ? this.opts.limit : 0;
      return {
        allowed,
        limit: this.opts.limit,
        remaining,
        resetSeconds: resetFallback,
        headers: rateLimitHeaders(this.opts.limit, remaining, resetFallback),
      };
    }
  }

  async take(key: string): Promise<boolean> {
    const decision = await this.check(key);
    return decision.allowed;
  }
}
