import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  Account,
  Contract,
  Keypair,
  Networks,
  TransactionBuilder,
  nativeToScVal,
  xdr,
} from "@stellar/stellar-sdk";
import {
  readSubmission,
  verifyReceipt,
  type ReceiptChainSource,
  type SubmittedReceipt,
} from "../web/lib/verify-receipt";

const contractId = "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD2KM";
const anchor = Keypair.random();
const body = Buffer.from('{"status":"completed"}');
const id = createHash("sha256").update(body).digest("hex");
const signature = anchor.sign(Buffer.from(`1700000000.business.example.${body}`));
const submission: SubmittedReceipt = {
  contractId,
  domain: "anchor.example",
  timestamp: "1700000000",
  host: "business.example",
  body: new Uint8Array(body),
  signature: new Uint8Array(signature),
};
const source = (
  sent: Partial<SubmittedReceipt> = {},
  key: string | null = anchor.publicKey(),
): ReceiptChainSource => ({
  submission: async () => ({ ...submission, ...sent }),
  boundKey: async () => key,
});
const failed = async (s: ReceiptChainSource) => {
  const r = await verifyReceipt(id, "tx", contractId, s);
  expect(r.verified).toBe(false);
  return r.steps.filter((step) => !step.ok).map((step) => step.name);
};

describe("verifying a receipt in the browser", () => {
  it("passes a receipt the bound key signed", async () => {
    const r = await verifyReceipt(id, "tx", contractId, source());
    expect(r.verified).toBe(true);
    expect(r.steps.map((s) => s.name)).toEqual(["transaction", "bytes", "key", "signature"]);
  });

  it("refuses a call to another contract", async () => {
    expect(await failed(source({ contractId: "COTHER" }))).toEqual(["transaction"]);
  });

  it("refuses another body, host or key", async () => {
    const other = new Uint8Array(Buffer.from('{"status":"error"}'));
    expect(await failed(source({ body: other }))).toEqual(["bytes", "signature"]);
    expect(await failed(source({ host: "someone.else" }))).toEqual(["signature"]);
    expect(await failed(source({}, Keypair.random().publicKey()))).toEqual(["signature"]);
    expect(await failed(source({}, null))).toEqual(["key"]);
  });

  it("reports a transaction the RPC cannot give", async () => {
    const s: ReceiptChainSource = {
      submission: async () => {
        throw new Error("not found");
      },
      boundKey: async () => null,
    };
    expect(await failed(s)).toEqual(["transaction"]);
  });

  it("reads the submit arguments out of a transaction envelope", () => {
    const tx = new TransactionBuilder(new Account(anchor.publicKey(), "1"), {
      fee: "100",
      networkPassphrase: Networks.TESTNET,
    })
      .addOperation(
        new Contract(contractId).call(
          "submit",
          nativeToScVal(submission.domain, { type: "string" }),
          nativeToScVal(1_700_000_000, { type: "u64" }),
          nativeToScVal(submission.host, { type: "string" }),
          xdr.ScVal.scvBytes(body),
          xdr.ScVal.scvBytes(Buffer.from(signature)),
        ),
      )
      .setTimeout(30)
      .build();
    expect(readSubmission(tx.toXDR(), Networks.TESTNET)).toEqual(submission);
  });
});
