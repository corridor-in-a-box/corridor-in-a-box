import { describe, expect, it } from "vitest";
import { buildReceiptExplorerLinks } from "../web/lib/receipt-explorer";

const PAY_TX = "1".repeat(64);
const SUB_TX = "2".repeat(64);
const CONTRACT = "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC";

describe("web receipt explorer links", () => {
  it("builds testnet stellar.expert links for payment, receipt submission, ledger, and contract", () => {
    const links = buildReceiptExplorerLinks({
      network: "testnet",
      paymentTxHash: PAY_TX,
      submissionTxHash: SUB_TX,
      submissionLedger: 456789,
      receiptsContractId: CONTRACT,
    });

    expect(links).toEqual([
      {
        kind: "payment",
        label: "View payment on Stellar Expert",
        href: `https://stellar.expert/explorer/testnet/tx/${PAY_TX}`,
      },
      {
        kind: "submission",
        label: "View receipt submission on Stellar Expert",
        href: `https://stellar.expert/explorer/testnet/tx/${SUB_TX}`,
      },
      {
        kind: "ledger",
        label: "Ledger 456789",
        href: "https://stellar.expert/explorer/testnet/ledger/456789",
      },
      {
        kind: "contract",
        label: "Receipts contract",
        href: `https://stellar.expert/explorer/testnet/contract/${CONTRACT}`,
      },
    ]);
  });

  it("omits mock or malformed hashes so no broken explorer links are produced", () => {
    const links = buildReceiptExplorerLinks({
      network: "testnet",
      paymentTxHash: "mock-tx-123",
      submissionTxHash: null,
      submissionLedger: 0,
      receiptsContractId: "GNOTACONTRACT",
    });

    expect(links).toEqual([]);
  });
});
