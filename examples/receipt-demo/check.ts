// Check a published receipt, then try to cheat with it. TESTNET.
//
//   pnpm demo:receipt
//
// The receipt is examples/receipt-demo/receipt.json. The payout company that
// signed it is a stand-in this project ran, not a real one (see README.md there).
// 1. Checks the signature with the key the contract holds.
// 2. Compares what was paid out with the public exchange rate the contract stored.
// 3. Changes one digit and submits that copy. The network must refuse it.
// 4. Submits the original a second time. The network must refuse that too.

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { StrKey } from "@stellar/stellar-sdk";
import { verifyReceiptSignature } from "@corridor/receipts";
import deployments from "../../contracts/deployments.json";
import { boundKey, referencePrice, submitRefused, type ReceiptFile } from "./chain";
import { figures } from "./figures";

const read = (name: string) =>
  JSON.parse(readFileSync(new URL(name, import.meta.url), "utf8"));

/** The body with the first digit of the paid-out amount changed. */
export function changeOneDigit(body: string): string {
  const at = /"amount_out":"(\d)/.exec(body);
  if (!at) throw new Error("the receipt states no amount_out");
  const digit = at.index + at[0].length - 1;
  return `${body.slice(0, digit)}${(Number(body[digit]) + 1) % 10}${body.slice(digit + 1)}`;
}

const sha256 = (text: string) => createHash("sha256").update(text, "utf8").digest("hex");
const explorer = (hash: string) => `https://stellar.expert/explorer/testnet/tx/${hash}`;

export async function check(file: ReceiptFile, contractId: string) {
  const raw = await boundKey(contractId, file.anchorDomain);
  if (!raw) throw new Error(`no key is bound to ${file.anchorDomain}`);
  const key = StrKey.encodeEd25519PublicKey(Buffer.from(raw));
  const signed = (body: string) =>
    verifyReceiptSignature(
      Buffer.from(`${file.timestamp}.${file.host}.${body}`, "utf8"),
      Buffer.from(file.signature, "base64"),
      key,
    ).ok;

  const altered = changeOneDigit(file.body);
  if (sha256(file.body) !== file.id || !signed(file.body)) {
    throw new Error("the original does not check out");
  }
  if (signed(altered)) throw new Error("the altered copy checks out, and it must not");

  const tx = JSON.parse(file.body).transaction;
  const reference = await referencePrice(contractId, file.id);
  if (!reference) throw new Error("the contract holds no exchange rate for this receipt");
  const f = figures(
    tx.amount_in,
    tx.amount_fee,
    tx.amount_out,
    BigInt(reference.price),
    Number(reference.decimals),
  );
  const tamperedTx = await submitRefused(
    contractId,
    file,
    altered,
    sha256(altered),
    /ed25519/i,
  );
  const repeatTx = await submitRefused(
    contractId,
    file,
    file.body,
    file.id,
    /"error":\s*\{\s*"contract":\s*3\b/,
  );
  return { key, tx, reference, figures: f, tamperedTx, repeatTx };
}

export function report(file: ReceiptFile, r: Awaited<ReturnType<typeof check>>): string {
  const currency = r.reference.currency;
  return [
    `receipt     ${file.id}`,
    `signed by   ${file.anchorDomain} (a stand-in payout company), key ${r.key}`,
    `sent        ${r.tx.amount_in} USDC, fee ${r.tx.amount_fee} USDC`,
    `delivered   ${r.tx.amount_out} ${currency}`,
    `fair rate   ${r.figures.fair} ${currency}, from the price the contract stored`,
    `total cost  ${r.figures.total} (fee ${r.figures.fee}, exchange rate ${r.figures.margin})`,
    "",
    "ok  the original is signed by the key on the contract",
    `ok  one digit changed: refused by the network  ${explorer(r.tamperedTx)}`,
    `ok  sent a second time: refused by the network ${explorer(r.repeatTx)}`,
  ].join("\n");
}

async function main(): Promise<void> {
  const file = read("receipt.json") as ReceiptFile;
  console.log(report(file, await check(file, deployments.testnet.receipts)));
}

if (process.argv[1]?.endsWith("check.ts")) {
  main().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}
