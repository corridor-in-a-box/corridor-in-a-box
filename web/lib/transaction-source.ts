// The network reads behind /transactions/[hash]. Server only: Horizon for the transaction,
// the receipts contract for why a receipt was refused. Nothing is signed or sent.

import deployments from "../../contracts/deployments.json";
import { receiptRecordSource } from "./chain-receipt";
import {
  toFacts,
  type HorizonOperation,
  type HorizonTransaction,
  type ReceiptChecks,
  type TransactionLookup,
  type TransactionNetwork,
} from "./transactions";
import { sorobanSource } from "./verify-receipt";

export const RECEIPTS_CONTRACT_ID: string =
  process.env.NEXT_PUBLIC_RECEIPTS_CONTRACT_ID || deployments.testnet.receipts;

export const HORIZON: Record<TransactionNetwork, string> = {
  testnet: "https://horizon-testnet.stellar.org",
  public: "https://horizon.stellar.org",
};

async function receiptChecks(contractId: string): Promise<ReceiptChecks> {
  const { Keypair, scValToNative, xdr } = await import("@stellar/stellar-sdk");
  return {
    contractId,
    decode(operation) {
      const values = (operation.parameters ?? []).map((p) =>
        scValToNative(xdr.ScVal.fromXDR(p.value, "base64")),
      );
      const [address, method, ...args] = values;
      if (address === undefined || method === undefined) return null;
      return { contractId: String(address), method: String(method), args };
    },
    async inspect([domain, timestamp, host, body, signature]) {
      const bytes = new Uint8Array(body as Uint8Array);
      const digest = await crypto.subtle.digest("SHA-256", bytes);
      const receiptId = Buffer.from(digest).toString("hex");
      const payload = Buffer.concat([Buffer.from(`${timestamp}.${host}.`), Buffer.from(bytes)]);
      const facts = { receiptId, domain: String(domain) };
      try {
        const [key, record] = await Promise.all([
          sorobanSource(contractId).boundKey(facts.domain),
          receiptRecordSource(contractId).then((s) => s.record(receiptId)),
        ]);
        return {
          ...facts,
          signatureMatches: key
            ? Keypair.fromPublicKey(key).verify(payload, Buffer.from(signature as Uint8Array))
            : null,
          published: record !== null,
        };
      } catch {
        // The transaction itself is known; only the reason for a refusal is not.
        return { ...facts, signatureMatches: null, published: null };
      }
    },
  };
}

/** Null for a 404, so "no such transaction" is never confused with a network failure. */
async function read<T>(url: string): Promise<T | null> {
  const res = await fetch(url, { cache: "no-store", signal: AbortSignal.timeout(10_000) });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`Horizon answered ${res.status}`);
  return (await res.json()) as T;
}

export async function lookUpTransaction(
  hash: string,
  network: TransactionNetwork,
): Promise<TransactionLookup> {
  const url = `${HORIZON[network]}/transactions/${hash.toLowerCase()}`;
  try {
    const [tx, operations, checks] = await Promise.all([
      read<HorizonTransaction>(url),
      read<{ _embedded: { records: HorizonOperation[] } }>(
        `${url}/operations?include_failed=true&limit=100`,
      ),
      receiptChecks(RECEIPTS_CONTRACT_ID),
    ]);
    if (!tx) return { state: "missing" };
    // oxlint-disable-next-line no-underscore-dangle -- Horizon's own field name
    const records = operations?._embedded.records ?? [];
    return {
      state: "found",
      facts: await toFacts(network, tx, records, checks),
    };
  } catch {
    return { state: "unavailable" };
  }
}
