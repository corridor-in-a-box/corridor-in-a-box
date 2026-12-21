// The check that a destination account can receive the bridge asset, shared by
// the pre-settle gate and the wallet route.

import { fromScaled, STROOP_SCALE, toScaled } from "@corridor/types";
import { MuxedAccount, StrKey } from "@stellar/stellar-sdk";
import type { CheckResult, GateCheck, GateContext } from "@corridor/engine";
import type { AccountFacts, AccountInspectorLike, HorizonAccountResponseLike } from "./index";

export type DestinationAddressKind =
  "ed25519_account" | "muxed_account" | "contract" | "muxed_contract" | "invalid";

export interface DestinationAddressClassification {
  readonly kind: DestinationAddressKind;
  /** Whether classic Horizon payment submission supports this destination type (`G...` or `M...`). */
  readonly horizonSupported: boolean;
  /** Underlying classic `G...` account ID for `G...` and `M...` addresses. */
  readonly baseAccount?: string;
  /** Explicit human-readable reason when the address is invalid or unsupported on classic Horizon. */
  readonly reason?: string;
}

function safeStrKeyCheck(fn: (address: string) => boolean, address: string): boolean {
  try {
    return fn(address);
  } catch {
    return false;
  }
}

/**
 * Classify a Stellar destination address (`G...`, `M...`, `C...`, or CAP-0084
 * `W...` muxed contract address) and validate its StrKey checksum cleanly
 * without throwing raw SDK stack traces.
 */
export function classifyDestinationAddress(address: string): DestinationAddressClassification {
  const trimmed = typeof address === "string" ? address.trim() : "";
  if (!trimmed) {
    return {
      kind: "invalid",
      horizonSupported: false,
      reason: "destination address is empty",
    };
  }

  if (safeStrKeyCheck((v) => StrKey.isValidEd25519PublicKey(v), trimmed)) {
    return {
      kind: "ed25519_account",
      horizonSupported: true,
      baseAccount: trimmed,
    };
  }

  if (safeStrKeyCheck((v) => StrKey.isValidMed25519PublicKey(v), trimmed)) {
    let baseAccount: string | undefined;
    try {
      baseAccount = MuxedAccount.fromAddress(trimmed, "0").baseAccount().accountId();
    } catch {
      return {
        kind: "invalid",
        horizonSupported: false,
        reason: "invalid M... muxed account StrKey checksum or payload",
      };
    }
    return {
      kind: "muxed_account",
      horizonSupported: true,
      baseAccount,
    };
  }

  if (safeStrKeyCheck((v) => StrKey.isValidContract(v), trimmed)) {
    return {
      kind: "contract",
      horizonSupported: false,
      reason:
        "Soroban contract address (C...) is not supported by classic Horizon payment submission",
    };
  }

  if (safeStrKeyCheck((v) => StrKey.isValidMuxedContract(v), trimmed)) {
    return {
      kind: "muxed_contract",
      horizonSupported: false,
      reason:
        "CAP-0084 muxed contract address (W...) is not supported by classic Horizon payment submission",
    };
  }

  const prefix = trimmed[0];
  if (prefix === "G" || prefix === "M" || prefix === "C" || prefix === "W") {
    return {
      kind: "invalid",
      horizonSupported: false,
      reason: `invalid ${prefix}... Stellar StrKey address or checksum`,
    };
  }

  return {
    kind: "invalid",
    horizonSupported: false,
    reason: "unrecognized Stellar destination address format (expected G... or M...)",
  };
}

export interface DestinationCheckOptions {
  /**
   * Operator-supplied flagged-account hook. Deliberately a predicate, not a
   * list: the operator decides where their denylist lives (config, DB, a
   * sanctions feed) and this check never hard-codes or scrapes one.
   */
  readonly denylist?: (g: string) => boolean;
}

/**
 * Gate check: the destination account must be able to receive the bridge
 * asset BEFORE we build, sign and submit (#150). Without it, a missing
 * account, absent trustline, or de-authorized trustline is only discovered
 * as a Horizon rejection after signing — and `describe()` is how the
 * operator finds out.
 *
 * Sub-checks, each named in the refusal detail:
 * 1. `exists` — the account is on-chain.
 * 2. `self-payment` — the destination is not our own signing account.
 * 3. `denylist` — the operator's flagged-account hook does not match.
 * 4. `trustline` — for a non-native bridge asset, a trustline for
 *    `bridge_asset`/`asset_issuer` exists and `is_authorized` is true.
 *    Native XLM needs no trustline, so it skips this sub-check.
 *
 * Refusal returns `PRESETTLE_DESTINATION_UNSAFE`.
 */
export function destinationCheck(
  inspector: AccountInspectorLike,
  signerPublicKey: string,
  opts: DestinationCheckOptions = {},
): GateCheck {
  const NAME = "chain.destination";
  return {
    name: NAME,
    async run(ctx: GateContext): Promise<CheckResult> {
      const start = Date.now();
      const done = (partial: Omit<CheckResult, "name" | "durationMs">): CheckResult => ({
        name: NAME,
        durationMs: Date.now() - start,
        ...partial,
      });
      const destination =
        ctx.opened.instructions?.kind === "stellar_payment"
          ? ctx.opened.instructions.to
          : ctx.opened.depositAddress;

      if (!destination) {
        return done({
          passed: false,
          code: "PRESETTLE_DESTINATION_UNSAFE",
          detail: "no destination address provided in opened transaction instructions",
        });
      }

      const classified = classifyDestinationAddress(destination);
      if (classified.kind === "invalid") {
        return done({
          passed: false,
          code: "PRESETTLE_DESTINATION_UNSAFE",
          detail: `address: ${classified.reason ?? "invalid destination address"}`,
        });
      }
      if (!classified.horizonSupported) {
        return done({
          passed: false,
          code: "PRESETTLE_DESTINATION_UNSAFE",
          detail: `unsupported destination (${classified.kind}): ${classified.reason ?? "not supported by classic Horizon payment submission"}`,
        });
      }

      const inspectAccount = classified.baseAccount ?? destination;

      if (destination === signerPublicKey || inspectAccount === signerPublicKey) {
        return done({
          passed: false,
          code: "PRESETTLE_DESTINATION_UNSAFE",
          detail: `self-payment: destination equals our signing account`,
        });
      }
      if (
        opts.denylist?.(destination) ||
        (inspectAccount !== destination && opts.denylist?.(inspectAccount))
      ) {
        return done({
          passed: false,
          code: "PRESETTLE_DESTINATION_UNSAFE",
          detail: `denylist: destination is operator-flagged`,
        });
      }

      let facts: AccountFacts | undefined;
      try {
        if ("account" in inspector && typeof inspector.account === "function") {
          const outcome = await inspector.account(inspectAccount);
          if (!outcome.ok) {
            return done({
              passed: false,
              code: "SETTLEMENT_FAILED",
              detail: `failed to inspect destination: ${outcome.error.message}`,
            });
          }
          facts = outcome.value;
        } else if ("loadAccount" in inspector && typeof inspector.loadAccount === "function") {
          const res = (await inspector.loadAccount(
            inspectAccount,
          )) as HorizonAccountResponseLike;
          facts = {
            id: res.id ?? inspectAccount,
            subentry_count: res.subentry_count ?? 0,
            num_sponsoring: res.num_sponsoring ?? 0,
            num_sponsored: res.num_sponsored ?? 0,
            balances: (res.balances ?? []).map((b) => ({
              asset_type: b.asset_type,
              asset_code: b.asset_code,
              asset_issuer: b.asset_issuer,
              balance: b.balance,
              selling_liabilities: b.selling_liabilities ?? "0",
              buying_liabilities: b.buying_liabilities ?? "0",
              is_authorized: b.is_authorized ?? true,
            })),
            flags: res.flags,
          };
        } else {
          return done({
            passed: false,
            code: "SETTLEMENT_FAILED",
            detail: "invalid AccountInspector instance",
          });
        }
      } catch (err: unknown) {
        const anyErr = err as {
          response?: { status?: number };
          status?: number;
          message?: string;
        };
        if (
          anyErr?.response?.status === 404 ||
          anyErr?.status === 404 ||
          /not found/i.test(anyErr?.message ?? "")
        ) {
          facts = undefined;
        } else {
          return done({
            passed: false,
            code: "SETTLEMENT_FAILED",
            detail: `failed to inspect destination: ${err instanceof Error ? err.message : String(err)}`,
          });
        }
      }

      if (!facts) {
        return done({
          passed: false,
          code: "PRESETTLE_DESTINATION_UNSAFE",
          detail: `exists: destination account is not on-chain`,
        });
      }

      const bridgeAssetCode = ctx.corridor.settlement.bridge_asset;
      const isXlmBridge =
        bridgeAssetCode.toUpperCase() === "XLM" || bridgeAssetCode.toLowerCase() === "native";
      if (isXlmBridge) {
        return done({
          passed: true,
          detail: "destination exists; native bridge asset needs no trustline",
        });
      }

      const bridgeAssetIssuer = ctx.corridor.settlement.asset_issuer;
      const trustline = facts.balances.find((b) => {
        if (b.asset_type === "native") return false;
        if (b.asset_code?.toUpperCase() !== bridgeAssetCode.toUpperCase()) return false;
        if (bridgeAssetIssuer && b.asset_issuer && b.asset_issuer !== bridgeAssetIssuer) {
          return false;
        }
        return true;
      });
      if (!trustline) {
        return done({
          passed: false,
          code: "PRESETTLE_DESTINATION_UNSAFE",
          detail: `trustline: destination has no ${bridgeAssetCode} trustline`,
        });
      }
      if (trustline.is_authorized === false) {
        return done({
          passed: false,
          code: "PRESETTLE_DESTINATION_UNSAFE",
          detail: `trustline: destination's ${bridgeAssetCode} trustline is not authorized`,
        });
      }

      return done({
        passed: true,
        detail: `destination exists with an authorized ${bridgeAssetCode} trustline`,
      });
    },
  };
}

export interface SettlementReadinessBalance {
  readonly asset_type: string;
  readonly asset_code?: string;
  readonly asset_issuer?: string;
  readonly balance: string;
  readonly limit?: string;
  readonly selling_liabilities?: string;
  readonly buying_liabilities?: string;
  readonly is_authorized?: boolean;
}

export interface SettlementReadinessAccount {
  readonly subentry_count: number;
  readonly num_sponsoring: number;
  readonly num_sponsored: number;
  readonly balances: readonly SettlementReadinessBalance[];
}

export interface SettlementReadinessInput {
  readonly source: SettlementReadinessAccount;
  readonly destination: SettlementReadinessAccount;
  readonly asset: { readonly code: string; readonly issuer?: string };
  readonly amount: string;
  readonly feeXlm?: string;
}

export interface SettlementReadinessResult {
  readonly ok: boolean;
  readonly reason?: "op_underfunded" | "op_no_trust" | "op_line_full" | "invalid_amount";
  readonly availableBalance: string;
  readonly requiredReserve: string;
}

const BASE_RESERVE_STROOPS = 5_000_000n; // 0.5 XLM

/**
 * Pre-flight USDC trustline, limit, and XLM reserve sufficiency check before
 * settlement submission (#1007). Uses exact BigInt stroop math.
 */
export function checkSettlementReadiness(
  input: SettlementReadinessInput,
): SettlementReadinessResult {
  const entries = BigInt(
    Math.max(
      0,
      2 +
        input.source.subentry_count +
        input.source.num_sponsoring -
        input.source.num_sponsored,
    ),
  );
  const requiredReserveScaled = entries * BASE_RESERVE_STROOPS;
  const requiredReserve = fromScaled(requiredReserveScaled, STROOP_SCALE);

  const amountScaled = toScaled(input.amount, STROOP_SCALE);
  const feeScaled = toScaled(input.feeXlm ?? "0.00001", STROOP_SCALE);
  if (!amountScaled.ok || amountScaled.value <= 0n || !feeScaled.ok) {
    return {
      ok: false,
      reason: "invalid_amount",
      availableBalance: "0",
      requiredReserve,
    };
  }

  const isNative =
    input.asset.code.toUpperCase() === "XLM" || input.asset.code.toLowerCase() === "native";

  const srcXlm = input.source.balances.find((b) => b.asset_type === "native");
  const srcXlmBal = toScaled(srcXlm?.balance ?? "0", STROOP_SCALE);
  const srcXlmLiab = toScaled(srcXlm?.selling_liabilities ?? "0", STROOP_SCALE);
  const srcXlmAvailScaled =
    (srcXlmBal.ok ? srcXlmBal.value : 0n) -
    (srcXlmLiab.ok ? srcXlmLiab.value : 0n) -
    requiredReserveScaled;

  if (isNative) {
    const availStr = fromScaled(srcXlmAvailScaled > 0n ? srcXlmAvailScaled : 0n, STROOP_SCALE);
    if (srcXlmAvailScaled < amountScaled.value + feeScaled.value) {
      return {
        ok: false,
        reason: "op_underfunded",
        availableBalance: availStr,
        requiredReserve,
      };
    }
    return { ok: true, availableBalance: availStr, requiredReserve };
  }

  const matchAsset = (b: SettlementReadinessBalance) =>
    b.asset_type !== "native" &&
    b.asset_code?.toUpperCase() === input.asset.code.toUpperCase() &&
    (!input.asset.issuer || !b.asset_issuer || b.asset_issuer === input.asset.issuer);

  const srcAsset = input.source.balances.find(matchAsset);
  const srcAssetBal = toScaled(srcAsset?.balance ?? "0", STROOP_SCALE);
  const srcAssetLiab = toScaled(srcAsset?.selling_liabilities ?? "0", STROOP_SCALE);
  const srcAssetAvailScaled =
    (srcAssetBal.ok ? srcAssetBal.value : 0n) - (srcAssetLiab.ok ? srcAssetLiab.value : 0n);
  const availableBalance = fromScaled(
    srcAssetAvailScaled > 0n ? srcAssetAvailScaled : 0n,
    STROOP_SCALE,
  );

  // 1. Sender must have enough XLM above reserve for fee AND enough bridge asset.
  if (srcXlmAvailScaled < feeScaled.value || srcAssetAvailScaled < amountScaled.value) {
    return {
      ok: false,
      reason: "op_underfunded",
      availableBalance,
      requiredReserve,
    };
  }

  // 2. Destination must have an authorized trustline for the bridge asset.
  const destTrustline = input.destination.balances.find(matchAsset);
  if (!destTrustline || destTrustline.is_authorized === false) {
    return {
      ok: false,
      reason: "op_no_trust",
      availableBalance,
      requiredReserve,
    };
  }

  // 3. Destination trustline limit must accommodate current balance + buying liabilities + amount.
  if (destTrustline.limit !== undefined) {
    const destBal = toScaled(destTrustline.balance, STROOP_SCALE);
    const destBuyLiab = toScaled(destTrustline.buying_liabilities ?? "0", STROOP_SCALE);
    const destLim = toScaled(destTrustline.limit, STROOP_SCALE);
    if (destBal.ok && destBuyLiab.ok && destLim.ok) {
      if (destBal.value + destBuyLiab.value + amountScaled.value > destLim.value) {
        return {
          ok: false,
          reason: "op_line_full",
          availableBalance,
          requiredReserve,
        };
      }
    }
  }

  return { ok: true, availableBalance, requiredReserve };
}
