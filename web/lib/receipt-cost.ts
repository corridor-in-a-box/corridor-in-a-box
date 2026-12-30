// What a transfer really cost: the fee plus the exchange rate margin, against the
// public rate the contract stored. The method is docs/receipts-fair-rate.md, and the
// arithmetic is the same `figures` the demonstration in examples/ prints.

import { figures } from "../../examples/receipt-demo/figures";
import { assetCode } from "./money-text";

/** The statement a payout company signs, as far as a receipt needs it. */
export interface SignedStatement {
  readonly amountIn: string;
  readonly assetIn: string;
  readonly amountOut: string;
  readonly assetOut: string;
  readonly fee: string;
  readonly feeAsset: string;
}

export interface TransferCost {
  /** What the amount sent, after the fee, was worth at the public rate. */
  readonly fair: string;
  readonly fee: string;
  readonly margin: string;
  readonly total: string;
}

/** Null when the signed text leaves out anything a reader would need to see. */
export function parseStatement(body: string): SignedStatement | null {
  try {
    const t = (JSON.parse(body) as { transaction?: Record<string, unknown> }).transaction ?? {};
    const text = (key: string): string => {
      const value = t[key];
      if (typeof value !== "string" || value === "") throw new Error(`no ${key}`);
      return value;
    };
    return {
      amountIn: text("amount_in"),
      assetIn: assetCode(text("amount_in_asset")),
      amountOut: text("amount_out"),
      assetOut: assetCode(text("amount_out_asset")),
      fee: text("amount_fee"),
      feeAsset: assetCode(text("amount_fee_asset")),
    };
  } catch {
    return null;
  }
}

/**
 * `price` is US dollars per unit of the payout currency, scaled by `10^decimals`.
 * Only a USDC transfer with a USDC fee can be compared with a dollar rate.
 */
export function transferCost(
  signed: SignedStatement,
  price: bigint,
  decimals: number,
): TransferCost | null {
  if (signed.assetIn !== "USDC" || signed.feeAsset !== "USDC" || price <= 0n) return null;
  try {
    return figures(signed.amountIn, signed.fee, signed.amountOut, price, decimals);
  } catch {
    return null;
  }
}
