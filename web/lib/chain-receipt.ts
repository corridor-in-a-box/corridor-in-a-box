// Reading one published receipt from the receipts contract, for /receipts/[hash].
//
// Only what the contract holds is shown. It keeps no quote and no payout currency
// of its own, so those stay "Not recorded" unless the stored rate names the currency.

import { fairRateCaveat } from "../../packages/receipts/src/caveat";
import { parseStatement, transferCost } from "./receipt-cost";
import type { ReceiptProvenance } from "./receipt-provenance";
import type { ReceiptPageData } from "./receipts";

/** `ReceiptRecord` in contracts/receipts, as the SDK decodes it. */
export interface ChainReceiptRecord {
  readonly domain: string;
  readonly status: string;
  readonly amount_out?: string | null;
  /** Unix seconds. */
  readonly timestamp?: bigint | number;
  readonly stellar_transaction_id?: string | null;
  /** A contract enum without fields arrives as a one-item list. */
  readonly provenance: readonly string[];
}

/** `ReferencePrice` in contracts/receipts, as the SDK decodes it. */
export interface ChainReferencePrice {
  readonly oracle: string;
  readonly currency: string;
  readonly price: bigint;
  readonly decimals: number;
}

export interface ReceiptRecordSource {
  record(id: string): Promise<ChainReceiptRecord | null>;
  reference(id: string): Promise<ChainReferencePrice | null>;
}

export type ReceiptLookup =
  | { readonly state: "found"; readonly receipt: ReceiptPageData }
  | { readonly state: "missing" }
  | { readonly state: "unavailable" };

const PROVENANCE: Readonly<Record<string, ReceiptProvenance>> = {
  AnchorSigned: "anchor-signed",
  ZkNotarized: "zk-notarized",
  SenderRecorded: "sender-recorded",
  Unsigned: "unsigned",
};

/** Reflector's testnet fiat feed. The contract does not store a feed's base currency. */
const USD_BASED_ORACLES: readonly string[] = [
  "CCSSOHTBL3LEWUCBBEB5NJFC2OKFRC74OWEIJIZLRJBGAAU4VMU5NV4W",
];

/** `.example` is reserved (RFC 2606), so no real company can have signed for one. */
export function isDemonstrationDomain(domain: string): boolean {
  return /(^|\.)example$/i.test(domain);
}

/** Units of `currency` for one US dollar, cut to two decimals. */
export function perDollar(reference: ChainReferencePrice): string | null {
  if (reference.price <= 0n || !USD_BASED_ORACLES.includes(reference.oracle)) return null;
  const cents = (100n * 10n ** BigInt(reference.decimals)) / reference.price;
  return `${cents / 100n}.${String(cents % 100n).padStart(2, "0")}`;
}

export function toReceiptPageData(
  hash: string,
  record: ChainReceiptRecord,
  reference: ChainReferencePrice | null,
  /** The signed text. The caller has checked that it hashes to `hash`. */
  signedBody: string | null = null,
): ReceiptPageData {
  const provenance = PROVENANCE[record.provenance[0] ?? ""];
  if (!provenance) throw new Error(`unknown provenance: ${record.provenance.join(",")}`);
  const rate = reference ? perDollar(reference) : null;
  const signed = signedBody ? parseStatement(signedBody) : null;
  const caveat = reference ? fairRateCaveat(reference.currency) : undefined;
  return {
    hash,
    anchorDomain: record.domain,
    status: record.status,
    provenance,
    promised: null,
    delivered: record.amount_out
      ? {
          amount: record.amount_out,
          asset: reference?.currency ?? "",
          note: reference ? undefined : "The contract does not store the currency.",
        }
      : null,
    fair:
      reference && rate
        ? {
            amount: rate,
            asset: `${reference.currency} per USD`,
            note: ["The public rate the contract stored with this receipt.", caveat]
              .filter(Boolean)
              .join(" "),
          }
        : null,
    sent: signed ? { amount: signed.amountIn, asset: signed.assetIn } : null,
    fee: signed ? { amount: signed.fee, asset: signed.feeAsset } : null,
    cost:
      signed && reference && rate && signed.assetOut === reference.currency
        ? transferCost(signed, reference.price, reference.decimals)
        : null,
    signedAt: record.timestamp ? new Date(Number(record.timestamp) * 1000).toISOString() : null,
    paymentTxHash: record.stellar_transaction_id ?? null,
    isDemonstration: isDemonstrationDomain(record.domain),
    isFixture: false,
  };
}

async function hashesTo(body: string, id: string): Promise<boolean> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(body));
  return Buffer.from(digest).toString("hex") === id;
}

/**
 * A network failure is reported as one, never as "not found". `signedBody` is used only
 * if it hashes to the receipt ID, so it cannot say anything the company did not sign.
 */
export async function lookUpReceipt(
  hash: string,
  source: ReceiptRecordSource,
  signedBody: string | null = null,
): Promise<ReceiptLookup> {
  const id = hash.toLowerCase();
  try {
    const [record, reference] = await Promise.all([source.record(id), source.reference(id)]);
    if (!record) return { state: "missing" };
    const body = signedBody && (await hashesTo(signedBody, id)) ? signedBody : null;
    return { state: "found", receipt: toReceiptPageData(id, record, reference, body) };
  } catch {
    return { state: "unavailable" };
  }
}

/** Reads the contract over a public RPC. Nothing is signed or sent. */
export async function receiptRecordSource(
  contractId: string,
  rpcUrl = "https://soroban-testnet.stellar.org",
): Promise<ReceiptRecordSource> {
  // Loaded here so the rules above can be tested without the SDK.
  const { Account, Contract, Networks, TransactionBuilder, rpc, scValToNative, xdr } =
    await import("@stellar/stellar-sdk");
  const server = new rpc.Server(rpcUrl, { timeout: 10_000 });
  const read = async (method: string, id: string): Promise<unknown> => {
    const reader = new Account("GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF", "0");
    const tx = new TransactionBuilder(reader, {
      fee: "100",
      networkPassphrase: Networks.TESTNET,
    })
      .addOperation(new Contract(contractId).call(method, xdr.ScVal.scvBytes(Buffer.from(id, "hex"))))
      .setTimeout(30)
      .build();
    const sim = await server.simulateTransaction(tx);
    if (!rpc.Api.isSimulationSuccess(sim) || !sim.result) throw new Error(`${method} failed`);
    return scValToNative(sim.result.retval) ?? null;
  };
  return {
    record: async (id) => (await read("get_receipt", id)) as ChainReceiptRecord | null,
    reference: async (id) => (await read("get_reference", id)) as ChainReferencePrice | null,
  };
}
