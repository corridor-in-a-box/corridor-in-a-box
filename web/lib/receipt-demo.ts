// The demonstration receipt on /receipts/demo. A stand-in payout company signed
// it, not a real anchor, so it never enters the published receipt history.

/** The shape of examples/receipt-demo/receipt.json. */
export interface DemoReceipt {
  readonly id: string;
  readonly anchorDomain: string;
  readonly host: string;
  readonly timestamp: number;
  readonly signature: string;
  readonly body: string;
}

export interface SplitBody {
  readonly before: string;
  readonly digit: string;
  readonly after: string;
}

/** The body around the first digit of the paid-out amount. */
export function splitAtPayout(body: string): SplitBody {
  const at = /"amount_out":"(\d)/.exec(body);
  if (!at) throw new Error("the receipt states no amount_out");
  const digit = at.index + at[0].length - 1;
  return { before: body.slice(0, digit), digit: body[digit]!, after: body.slice(digit + 1) };
}

export function changedDigit(digit: string): string {
  return String((Number(digit) + 1) % 10);
}

const fromBase64 = (text: string) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));

/** Whether `key` signed `body` for this receipt. Runs in the reader's browser. */
export async function isSigned(
  receipt: DemoReceipt,
  body: string,
  key: string,
): Promise<boolean> {
  const { Keypair } = await import("@stellar/stellar-sdk");
  const payload = new TextEncoder().encode(`${receipt.timestamp}.${receipt.host}.${body}`);
  return Keypair.fromPublicKey(key).verify(
    Buffer.from(payload),
    Buffer.from(fromBase64(receipt.signature)),
  );
}

