// DEMONSTRATION ONLY (#942): changes one digit of a signed receipt and asks the
// receipts contract, by simulation, whether it would accept it. Nothing is
// signed or submitted.
//
//   pnpm exec tsx scripts/tamper-demo.ts <receipt.json> <source G...>

import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { parseReceipt, SorobanReceiptContractClient, type Receipt } from "@corridor/receipts";
import deployments from "../contracts/deployments.json";

/** A copy whose signed body has its first digit changed. */
export function tamper(receipt: Receipt): Receipt {
  const body = new Uint8Array(receipt.evidence.rawBody);
  const at = body.findIndex((b) => b >= 0x30 && b <= 0x39);
  if (at < 0) throw new Error("the signed body has no digit to change");
  body[at] = 0x30 + ((body[at]! - 0x30 + 1) % 10);
  return { ...receipt, evidence: { ...receipt.evidence, rawBody: body } };
}

async function main(file: string, source: string): Promise<void> {
  const json = JSON.parse(readFileSync(file, "utf8"));
  const bytes = (b64: string) => new Uint8Array(Buffer.from(b64, "base64"));
  const receipt = parseReceipt({
    ...json,
    evidence: {
      ...json.evidence,
      rawBody: bytes(json.evidence.rawBody),
      signature: bytes(json.evidence.signature),
    },
  });
  const testnet = deployments.testnet as {
    receipts?: string;
    rpcUrl?: string;
    networkPassphrase?: string;
  };
  const contractId = process.env.CORRIDOR_RECEIPTS_CONTRACT_ID ?? testnet.receipts;
  if (!contractId) throw new Error("set CORRIDOR_RECEIPTS_CONTRACT_ID");
  const client = new SorobanReceiptContractClient({
    contractId,
    networkPassphrase: testnet.networkPassphrase ?? "Test SDF Network ; September 2015",
    rpcUrl: testnet.rpcUrl ?? "https://soroban-testnet.stellar.org",
    signer: { publicKey: source, sign: async () => new Uint8Array(64) },
  });

  console.log("DEMONSTRATION: simulation only, nothing is submitted (testnet)");
  for (const [label, candidate] of [
    ["original", receipt],
    ["one digit changed", tamper(receipt)],
  ] as const) {
    const result = await client.simulate(candidate, source);
    console.log(`${label}: ${result.ok ? "accepted" : `refused: ${result.error}`}`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [file, source] = process.argv.slice(2);
  if (!file || !source) {
    console.error("usage: tsx scripts/tamper-demo.ts <receipt.json> <source G...>");
    process.exit(2);
  }
  await main(file, source);
}
