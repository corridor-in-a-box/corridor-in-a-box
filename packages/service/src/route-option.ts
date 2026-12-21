import * as crypto from "node:crypto";
import { z } from "zod";
import {
  RELIABILITY_WINDOW_MS,
  type PlannedRouteOption,
  type ReliabilityRun,
  type ReliabilityRunStore,
  type RoutePlan,
  type RouteRequest as PlanRouteRequest,
} from "@corridor/router";
import {
  constantTimeEqual,
  err,
  isSettleableAmount,
  isValidAmount,
  ok,
  type Money,
  type Outcome,
} from "@corridor/types";

export interface ChosenRouteOptionQuote {
  id: string;
  sourceAmount: Money;
  destAmount: Money;
  price: string;
  fee?: Money;
  expiresAt: number;
}

export interface ChosenRouteOptionPayload {
  corridorId: string;
  receivingDomain: string;
  protocol: "sep31" | "sep6" | "wallet";
  label: "locked" | "indicative" | "estimated";
  sourceAmount: Money;
  expiresAt: number;
  quote?: ChosenRouteOptionQuote;
}

export interface ChosenRouteOption extends ChosenRouteOptionPayload {
  signature: string;
}

export interface RouteOptionRejection {
  code: "UNCONFIGURED" | "INVALID_SIGNATURE" | "EXPIRED" | "MISMATCH" | "INVALID_LOCKED_QUOTE";
  status: 400 | 409 | 422;
  message: string;
}

const OPTION_FIELDS = new Set([
  "corridorId",
  "receivingDomain",
  "protocol",
  "label",
  "sourceAmount",
  "expiresAt",
  "quote",
  "signature",
]);

const QUOTE_FIELDS = new Set([
  "id",
  "sourceAmount",
  "destAmount",
  "price",
  "fee",
  "expiresAt",
]);

const MONEY_FIELDS = new Set(["asset", "amount"]);
const PROTOCOLS = new Set(["sep31", "sep6", "wallet"]);
const LABELS = new Set(["locked", "indicative", "estimated"]);

function isPlainObject(v: unknown): v is Record<string, unknown> {
  if (typeof v !== "object" || v === null || Array.isArray(v)) {
    return false;
  }
  const proto = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
}

function checkBoundedString(
  v: unknown,
  field: string,
  maxLen: number,
): Outcome<string, string> {
  if (typeof v !== "string" || v.length === 0 || v.length > maxLen) {
    return err(`${field}: must be a non-empty string up to ${maxLen} chars`);
  }
  return ok(v);
}

function parseMoney(
  v: unknown,
  field: string,
  requirePositive: boolean,
): Outcome<Money, string> {
  if (!isPlainObject(v)) {
    return err(`${field}: must be an object`);
  }
  for (const key of Object.keys(v)) {
    if (!MONEY_FIELDS.has(key)) {
      return err(`${field}: unknown property ${key}`);
    }
  }
  const asset = checkBoundedString(v.asset, `${field}.asset`, 64);
  if (!asset.ok) return asset;
  if (typeof v.amount !== "string") {
    return err(`${field}.amount: must be a string`);
  }
  const valid = requirePositive ? isSettleableAmount(v.amount) : isValidAmount(v.amount);
  if (!valid) {
    return err(`${field}.amount: invalid decimal amount`);
  }
  return ok({ asset: asset.value, amount: v.amount });
}

function canonicalizeMoney(m: Money) {
  return { asset: m.asset, amount: m.amount };
}

function canonicalizePayload(payload: ChosenRouteOptionPayload): string {
  return JSON.stringify({
    corridorId: payload.corridorId,
    receivingDomain: payload.receivingDomain,
    protocol: payload.protocol,
    label: payload.label,
    sourceAmount: canonicalizeMoney(payload.sourceAmount),
    expiresAt: payload.expiresAt,
    ...(payload.quote
      ? {
          quote: {
            id: payload.quote.id,
            sourceAmount: canonicalizeMoney(payload.quote.sourceAmount),
            destAmount: canonicalizeMoney(payload.quote.destAmount),
            price: payload.quote.price,
            ...(payload.quote.fee ? { fee: canonicalizeMoney(payload.quote.fee) } : {}),
            expiresAt: payload.quote.expiresAt,
          },
        }
      : {}),
  });
}

function computeHmac(payload: ChosenRouteOptionPayload, secret: string): string {
  return crypto
    .createHmac("sha256", secret)
    .update(canonicalizePayload(payload))
    .digest("hex");
}

/**
 * Signs a chosen route option payload with HMAC-SHA256 so a client can submit
 * it back to `POST /payments` without permitting rate, expiry, or anchor
 * tampering.
 */
export function signRouteOption(
  payload: ChosenRouteOptionPayload,
  secret: string,
): ChosenRouteOption {
  if (!secret) {
    throw new Error("routeOptionSecret must be non-empty");
  }
  return {
    corridorId: payload.corridorId,
    receivingDomain: payload.receivingDomain,
    protocol: payload.protocol,
    label: payload.label,
    sourceAmount: { ...payload.sourceAmount },
    expiresAt: payload.expiresAt,
    ...(payload.quote ? { quote: payload.quote } : {}),
    signature: computeHmac(payload, secret),
  };
}

/**
 * Parses and validates the JSON shape of an untrusted `routeOption` request field.
 */
export function parseChosenRouteOption(raw: unknown): Outcome<ChosenRouteOption, string> {
  if (!isPlainObject(raw)) {
    return err("routeOption: must be an object");
  }
  for (const key of Object.keys(raw)) {
    if (!OPTION_FIELDS.has(key)) {
      return err(`routeOption: unknown property ${key}`);
    }
  }

  const corridorId = checkBoundedString(raw.corridorId, "routeOption.corridorId", 128);
  if (!corridorId.ok) return corridorId;

  const receivingDomain = checkBoundedString(
    raw.receivingDomain,
    "routeOption.receivingDomain",
    255,
  );
  if (!receivingDomain.ok) return receivingDomain;

  if (typeof raw.protocol !== "string" || !PROTOCOLS.has(raw.protocol)) {
    return err("routeOption.protocol: must be sep31, sep6, or wallet");
  }
  if (typeof raw.label !== "string" || !LABELS.has(raw.label)) {
    return err("routeOption.label: must be locked, indicative, or estimated");
  }

  const sourceAmount = parseMoney(raw.sourceAmount, "routeOption.sourceAmount", true);
  if (!sourceAmount.ok) return sourceAmount;

  if (typeof raw.expiresAt !== "number" || !Number.isFinite(raw.expiresAt)) {
    return err("routeOption.expiresAt: must be a finite epoch ms number");
  }

  const signature = checkBoundedString(raw.signature, "routeOption.signature", 256);
  if (!signature.ok) return signature;

  let quote: ChosenRouteOptionQuote | undefined;
  if (raw.quote !== undefined) {
    if (!isPlainObject(raw.quote)) {
      return err("routeOption.quote: must be an object");
    }
    for (const key of Object.keys(raw.quote)) {
      if (!QUOTE_FIELDS.has(key)) {
        return err(`routeOption.quote: unknown property ${key}`);
      }
    }
    const id = checkBoundedString(raw.quote.id, "routeOption.quote.id", 128);
    if (!id.ok) return id;

    const qSource = parseMoney(raw.quote.sourceAmount, "routeOption.quote.sourceAmount", true);
    if (!qSource.ok) return qSource;

    const qDest = parseMoney(raw.quote.destAmount, "routeOption.quote.destAmount", true);
    if (!qDest.ok) return qDest;

    if (typeof raw.quote.price !== "string" || !isSettleableAmount(raw.quote.price)) {
      return err("routeOption.quote.price: must be a positive decimal string");
    }

    let fee: Money | undefined;
    if (raw.quote.fee !== undefined) {
      const parsedFee = parseMoney(raw.quote.fee, "routeOption.quote.fee", false);
      if (!parsedFee.ok) return parsedFee;
      fee = parsedFee.value;
    }

    if (typeof raw.quote.expiresAt !== "number" || !Number.isFinite(raw.quote.expiresAt)) {
      return err("routeOption.quote.expiresAt: must be a finite epoch ms number");
    }

    quote = {
      id: id.value,
      sourceAmount: qSource.value,
      destAmount: qDest.value,
      price: raw.quote.price,
      ...(fee ? { fee } : {}),
      expiresAt: raw.quote.expiresAt,
    };
  }

  return ok({
    corridorId: corridorId.value,
    receivingDomain: receivingDomain.value,
    protocol: raw.protocol as ChosenRouteOptionPayload["protocol"],
    label: raw.label as ChosenRouteOptionPayload["label"],
    sourceAmount: sourceAmount.value,
    expiresAt: raw.expiresAt,
    ...(quote ? { quote } : {}),
    signature: signature.value,
  });
}

/**
 * Verifies cryptographic authenticity, expiration, and payment intent binding
 * for a caller-submitted route option.
 */
export function verifyRouteOption(
  option: ChosenRouteOption,
  secret: string | undefined,
  expected: {
    corridorId: string;
    sourceAmount: Money;
    receivingDomain?: string;
    nowMs: number;
  },
): Outcome<ChosenRouteOptionPayload, RouteOptionRejection> {
  if (!secret) {
    return err({
      code: "UNCONFIGURED",
      status: 422,
      message: "route option pinning is not configured on this service",
    });
  }

  const payload: ChosenRouteOptionPayload = {
    corridorId: option.corridorId,
    receivingDomain: option.receivingDomain,
    protocol: option.protocol,
    label: option.label,
    sourceAmount: option.sourceAmount,
    expiresAt: option.expiresAt,
    ...(option.quote ? { quote: option.quote } : {}),
  };

  const expectedSig = computeHmac(payload, secret);
  const presentedSig = option.signature.toLowerCase();
  if (!constantTimeEqual(presentedSig, expectedSig)) {
    return err({
      code: "INVALID_SIGNATURE",
      status: 400,
      message: "routeOption signature is invalid",
    });
  }

  if (option.expiresAt <= expected.nowMs) {
    return err({
      code: "EXPIRED",
      status: 409,
      message: "chosen route option has expired",
    });
  }

  if (option.corridorId !== expected.corridorId) {
    return err({
      code: "MISMATCH",
      status: 422,
      message: "routeOption corridorId does not match request corridorId",
    });
  }

  if (
    option.sourceAmount.asset !== expected.sourceAmount.asset ||
    option.sourceAmount.amount !== expected.sourceAmount.amount
  ) {
    return err({
      code: "MISMATCH",
      status: 422,
      message: "routeOption sourceAmount does not match request sourceAmount",
    });
  }

  if (expected.receivingDomain && option.receivingDomain !== expected.receivingDomain) {
    return err({
      code: "MISMATCH",
      status: 422,
      message: "routeOption receivingDomain does not match selected corridor",
    });
  }

  if (option.label === "locked") {
    if (!option.quote) {
      return err({
        code: "INVALID_LOCKED_QUOTE",
        status: 422,
        message: "locked routeOption must carry a quote",
      });
    }
    if (option.quote.expiresAt <= expected.nowMs) {
      return err({
        code: "EXPIRED",
        status: 409,
        message: "locked quote on chosen route option has expired",
      });
    }
    if (
      option.quote.sourceAmount.asset !== expected.sourceAmount.asset ||
      option.quote.sourceAmount.amount !== expected.sourceAmount.amount
    ) {
      return err({
        code: "MISMATCH",
        status: 422,
        message: "locked quote sourceAmount does not match request sourceAmount",
      });
    }
  }

  return ok(payload);
}

// --- POST /routes/compare (#1030) ----------------------------------------
// One request, every matching corridor side by side: the planner's ranked
// options with their fees and an arrival estimate, and the corridors it ruled
// out with the reason. The body is the wallet-facing shape (a currency code and
// a country) rather than RFC 0004's `RouteRequest`, and is validated with Zod.

const MAX_COMPARE_ASSET = 128;
const MAX_COMPARE_PAYOUT_METHOD = 64;
const MAX_COMPARE_WINDOW_DAYS = 90;
/** Fewer timed runs than this and no arrival time is estimated. */
export const MIN_ARRIVAL_RUNS = 5;
/** Runs older than this do not count toward an arrival estimate (RFC 0004's 30-day window). */
const ARRIVAL_WINDOW_MS = RELIABILITY_WINDOW_MS;

const priceLabel = z.enum(["locked", "indicative", "estimated"]);

/** The POST /routes/compare body. Unknown fields are refused, as on every other route. */
export const compareRoutesBodySchema = z.strictObject({
  sourceAsset: z
    .string({ error: "expected a string" })
    .min(1, "must be 1-128 characters")
    .max(MAX_COMPARE_ASSET, "must be 1-128 characters"),
  // Money is never a JS number. Whether the string is a positive decimal is
  // checked after parsing, so it can answer 422 AMOUNT_INVALID like /routes.
  amount: z.string({ error: 'expected a decimal string, e.g. "100.00"' }),
  destinationCountry: z
    .string({ error: "expected a string" })
    .regex(/^[A-Za-z]{2}$/, "must be an ISO 3166-1 alpha-2 code"),
  destinationCurrency: z
    .string({ error: "expected a string" })
    .regex(/^(iso4217:)?[A-Za-z]{3}$/, "must be an ISO 4217 code, e.g. NGN"),
  payoutMethod: z
    .string({ error: "expected a string" })
    .min(1, "must be 1-64 characters")
    .max(MAX_COMPARE_PAYOUT_METHOD, "must be 1-64 characters")
    .optional(),
  policy: z
    .strictObject({
      allowedLabels: z
        .array(priceLabel, { error: "each label must be locked, indicative or estimated" })
        .min(1, "must name at least one label")
        .refine((l) => new Set(l).size === l.length, "must not repeat a label")
        .optional(),
      guaranteeEstimates: z.boolean({ error: "expected a boolean" }).optional(),
      estimateWindowDays: z
        .int({ error: `must be an integer from 1 to ${MAX_COMPARE_WINDOW_DAYS}` })
        .min(1, `must be an integer from 1 to ${MAX_COMPARE_WINDOW_DAYS}`)
        .max(
          MAX_COMPARE_WINDOW_DAYS,
          `must be an integer from 1 to ${MAX_COMPARE_WINDOW_DAYS}`,
        )
        .optional(),
      estimateMarginBps: z
        .int({ error: "must be an integer from 0 to 9999" })
        .min(0, "must be an integer from 0 to 9999")
        .max(9_999, "must be an integer from 0 to 9999")
        .optional(),
    })
    .optional(),
});

export type CompareRoutesBody = z.infer<typeof compareRoutesBodySchema>;

export type CompareBodyProblem =
  | { readonly kind: "invalid"; readonly field: string; readonly reason: string }
  | { readonly kind: "amount"; readonly field: "amount" };

/**
 * Parse a POST /routes/compare body into the planner's `RouteRequest`. The
 * first problem is reported as `{field, reason}`, the same shape the other
 * routes use; an amount that is a string but not a positive decimal is its own
 * kind so the caller can answer 422 `AMOUNT_INVALID`.
 */
export function parseCompareRoutesBody(
  body: unknown,
): Outcome<PlanRouteRequest, CompareBodyProblem> {
  const parsed = compareRoutesBodySchema.safeParse(body);
  if (!parsed.success) {
    const issue = parsed.error.issues[0]!;
    const field =
      issue.code === "unrecognized_keys"
        ? [...issue.path, issue.keys[0]].join(".")
        : issue.path.join(".") || "<body>";
    const reason =
      issue.code === "unrecognized_keys"
        ? "unknown field"
        : issue.path.length === 0
          ? "expected a JSON object"
          : issue.message;
    return err({ kind: "invalid", field, reason });
  }
  const b = parsed.data;
  if (!isSettleableAmount(b.amount)) return err({ kind: "amount", field: "amount" });
  const currency = b.destinationCurrency.replace(/^iso4217:/i, "").toUpperCase();
  return ok({
    sourceAmount: { asset: b.sourceAsset, amount: b.amount },
    destAsset: `iso4217:${currency}`,
    destCountry: b.destinationCountry.toUpperCase(),
    ...(b.payoutMethod !== undefined && { payoutMethod: b.payoutMethod }),
    ...(b.policy !== undefined && { policy: b.policy }),
  });
}

/** How long a route has taken to pay out, from this business's own runs. */
export interface EstimatedArrival {
  /** Median start-to-payout time of the counted runs, in whole seconds. */
  readonly seconds: number;
  /** Where the number comes from, e.g. "median of 12 completed runs, last 30 d". */
  readonly basis: string;
}

/** One ranked option, as the compare endpoint shows it. */
export interface ComparedRouteOption {
  /** 1 is best, in the planner's order. */
  readonly rank: number;
  readonly corridorId: string;
  readonly receivingDomain: string;
  readonly protocol: PlannedRouteOption["protocol"];
  readonly price: PlannedRouteOption["price"];
  readonly recipientGets: Money;
  /** What the anchor said it charges, or null when its price did not state a fee. */
  readonly fees: Money | null;
  readonly reliability: number;
  /** Null when fewer than `MIN_ARRIVAL_RUNS` timed runs exist: never a guess. */
  readonly estimatedArrival: EstimatedArrival | null;
  readonly reasons: readonly string[];
}

/** A corridor that matched the destination but is not offered. */
export interface RejectedRoute {
  readonly corridorId: string;
  readonly receivingDomain: string;
  readonly protocol: string;
  /** Plain-language reason, e.g. "amount above max 5,000 USDC". */
  readonly reason: string;
}

export interface RouteComparison {
  readonly request: {
    readonly sourceAsset: string;
    readonly amount: string;
    readonly destinationCountry: string;
    readonly destinationCurrency: string;
  };
  readonly options: readonly ComparedRouteOption[];
  readonly rejected: readonly RejectedRoute[];
}

/**
 * Median payout time of this business's successful, timed runs to `anchor`
 * over the last 30 days, or null when there are fewer than `MIN_ARRIVAL_RUNS`.
 * A store that throws gives null too: a missing estimate must not fail the comparison.
 */
export async function estimateArrival(
  anchor: string,
  runs: ReliabilityRunStore | undefined,
  now: number,
): Promise<EstimatedArrival | null> {
  if (!runs) return null;
  const domain = anchor.trim().toLowerCase();
  const since = now - ARRIVAL_WINDOW_MS;
  let history: readonly ReliabilityRun[];
  try {
    history = await runs.listOutcomes(domain, since);
  } catch {
    return null;
  }
  const durations = history
    .filter(
      (r) =>
        r.anchor.trim().toLowerCase() === domain &&
        r.outcome === "success" &&
        r.at >= since &&
        r.at <= now &&
        typeof r.durationMs === "number" &&
        Number.isFinite(r.durationMs) &&
        r.durationMs >= 0,
    )
    .map((r) => r.durationMs as number)
    .sort((a, b) => a - b);
  if (durations.length < MIN_ARRIVAL_RUNS) return null;
  const mid = Math.floor(durations.length / 2);
  const median =
    durations.length % 2 === 1 ? durations[mid]! : (durations[mid - 1]! + durations[mid]!) / 2;
  return {
    seconds: Math.round(median / 1000),
    basis: `median of ${durations.length} completed runs, last 30 d`,
  };
}

/** Shape a `RoutePlan` for POST /routes/compare: ranked options, then the rejected routes. */
export async function compareRoutes(
  request: PlanRouteRequest,
  plan: RoutePlan,
  opts: { runs?: ReliabilityRunStore; now: number },
): Promise<RouteComparison> {
  const arrivals = new Map<string, Promise<EstimatedArrival | null>>();
  const arrivalFor = (domain: string) => {
    let p = arrivals.get(domain);
    if (!p) {
      p = estimateArrival(domain, opts.runs, opts.now);
      arrivals.set(domain, p);
    }
    return p;
  };
  const options = await Promise.all(
    plan.offered.map(async (o, i): Promise<ComparedRouteOption> => ({
      rank: i + 1,
      corridorId: o.corridorId,
      receivingDomain: o.receivingDomain,
      protocol: o.protocol,
      price: o.price,
      recipientGets: o.recipientGets,
      fees: o.fees ?? null,
      reliability: o.reliability,
      estimatedArrival: await arrivalFor(o.receivingDomain),
      reasons: o.reasons,
    })),
  );
  const rejected = plan.dropped.map((d): RejectedRoute => ({
    corridorId: d.corridorId,
    receivingDomain: d.receivingDomain,
    protocol: d.protocol,
    reason: d.reason.replace(/^dropped: /, ""),
  }));
  return {
    request: {
      sourceAsset: request.sourceAmount.asset,
      amount: request.sourceAmount.amount,
      destinationCountry: request.destCountry,
      destinationCurrency: request.destAsset.replace(/^iso4217:/, ""),
    },
    options,
    rejected,
  };
}
