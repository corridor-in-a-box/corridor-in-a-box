import { addressUrl, isTxHash, ledgerUrl, txUrl } from "./explorer";

export type ReceiptNetwork = "testnet" | "public";

export interface ReceiptChainRefs {
  readonly network: ReceiptNetwork;
  readonly paymentTxHash?: string | null;
  readonly submissionTxHash?: string | null;
  readonly submissionLedger?: number | null;
  readonly receiptsContractId?: string | null;
}

export interface ReceiptExplorerLink {
  readonly kind: "payment" | "submission" | "ledger" | "contract";
  readonly label: string;
  readonly href: string;
}

/**
 * Builds verified stellar.expert explorer links for a receipt's on-chain figures.
 * Non-hex or mock transaction IDs are omitted so broken explorer links are never rendered.
 */
export function buildReceiptExplorerLinks(refs: ReceiptChainRefs): readonly ReceiptExplorerLink[] {
  const links: ReceiptExplorerLink[] = [];

  if (refs.paymentTxHash && isTxHash(refs.paymentTxHash)) {
    links.push({
      kind: "payment",
      label: "View payment on Stellar Expert",
      href: txUrl(refs.network, refs.paymentTxHash),
    });
  }

  if (refs.submissionTxHash && isTxHash(refs.submissionTxHash)) {
    links.push({
      kind: "submission",
      label: "View receipt submission on Stellar Expert",
      href: txUrl(refs.network, refs.submissionTxHash),
    });
  }

  if (typeof refs.submissionLedger === "number" && Number.isInteger(refs.submissionLedger) && refs.submissionLedger > 0) {
    links.push({
      kind: "ledger",
      label: `Ledger ${refs.submissionLedger}`,
      href: ledgerUrl(refs.network, refs.submissionLedger),
    });
  }

  if (refs.receiptsContractId && refs.receiptsContractId.startsWith("C")) {
    links.push({
      kind: "contract",
      label: "Receipts contract",
      href: addressUrl(refs.network, refs.receiptsContractId),
    });
  }

  return links;
}
