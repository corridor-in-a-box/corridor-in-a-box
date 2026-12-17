import { z } from "zod";
import type { Money } from "@corridor/types";

export const RECEIPT_SEPS = [6, 24, 31] as const;
export type ReceiptSep = (typeof RECEIPT_SEPS)[number];

export const PROVENANCE_VALUES = [
  "anchor-signed",
  "zk-notarized",
  "sender-recorded",
  "unsigned",
] as const;
export type Provenance = (typeof PROVENANCE_VALUES)[number];

export const RECEIPT_STATUSES = [
  "incomplete",
  "pending_user_transfer_start",
  "pending_user_transfer_complete",
  "pending_anchor",
  "pending_stellar",
  "pending_trust",
  "pending_user",
  "pending_customer_info_update",
  "pending_transaction_info_update",
  "pending_receiver",
  "pending_sender",
  "pending_external",
  "on_hold",
  "completed",
  "refunded",
  "expired",
  "no_market",
  "too_small",
  "too_large",
  "error",
] as const;
export type ReceiptStatus = (typeof RECEIPT_STATUSES)[number];

const DECIMAL_RE = /^\d+(\.\d+)?$/;

export const MoneySchema = z.object({
  asset: z.string().min(1),
  amount: z.string().regex(DECIMAL_RE, "expected a positive decimal amount"),
}) satisfies z.ZodType<Money>;

export const ReceiptSepSchema = z.union([
  z.literal(RECEIPT_SEPS[0]),
  z.literal(RECEIPT_SEPS[1]),
  z.literal(RECEIPT_SEPS[2]),
]);

export const ProvenanceSchema = z.enum(PROVENANCE_VALUES);
export const ReceiptStatusSchema = z.enum(RECEIPT_STATUSES);

export const ReferenceRateSchema = z.object({
  source: z.string().min(1),
  ledger: z.number().int().nonnegative(),
  timestamp: z.union([z.string().min(1), z.number().nonnegative()]),
  rate: z.string().regex(DECIMAL_RE, "expected a positive decimal rate").optional(),
});

export const ReceiptEvidenceSchema = z.object({
  rawBody: z.instanceof(Uint8Array),
  host: z.string().min(1),
  timestamp: z.number().int().nonnegative(),
  signature: z.instanceof(Uint8Array).optional(),
  signingKey: z.string().min(1).optional(),
});

export const ReceiptSchema = z.object({
  id: z.string().min(1),
  sep: ReceiptSepSchema,
  anchorDomain: z.string().min(1),
  transactionId: z.string().min(1),
  kind: z.string().min(1),
  status: ReceiptStatusSchema,
  amountIn: MoneySchema.optional(),
  amountOut: MoneySchema.optional(),
  amountFee: MoneySchema.optional(),
  quoteId: z.string().min(1).optional(),
  stellarTransactionId: z.string().min(1).optional(),
  startedAt: z.string().min(1).optional(),
  completedAt: z.string().min(1).optional(),
  provenance: ProvenanceSchema,
  evidence: ReceiptEvidenceSchema,
  promised: MoneySchema.optional(),
  reference: ReferenceRateSchema.optional(),
});

export type Receipt = z.infer<typeof ReceiptSchema>;
export type ReceiptEvidence = z.infer<typeof ReceiptEvidenceSchema>;
export type ReferenceRate = z.infer<typeof ReferenceRateSchema>;

export function parseReceipt(input: unknown): Receipt {
  return ReceiptSchema.parse(input);
}
