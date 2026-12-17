import { Keypair } from "@stellar/stellar-sdk";
import { err, ok, type Outcome } from "@corridor/types";

export type ReceiptVerificationErrorCode =
  "MALFORMED_INPUT" | "BAD_PUBLIC_KEY" | "BAD_SIGNATURE";

export interface ReceiptVerificationError {
  readonly code: ReceiptVerificationErrorCode;
  readonly message: string;
}

const failure = (
  code: ReceiptVerificationErrorCode,
  message: string,
): Outcome<void, ReceiptVerificationError> => err({ code, message });

export function verifyReceiptSignature(
  payload: Uint8Array,
  signature: Uint8Array,
  publicKey: string,
): Outcome<void, ReceiptVerificationError> {
  if (
    !(payload instanceof Uint8Array) ||
    !(signature instanceof Uint8Array) ||
    typeof publicKey !== "string"
  ) {
    return failure(
      "MALFORMED_INPUT",
      "payload and signature must be bytes and the public key must be a string",
    );
  }

  let keypair: Keypair;
  try {
    keypair = Keypair.fromPublicKey(publicKey);
  } catch {
    return failure("BAD_PUBLIC_KEY", "public key is not a valid Stellar ed25519 key");
  }

  if (signature.length !== 64) {
    return failure("BAD_SIGNATURE", `signature must be 64 bytes, got ${signature.length}`);
  }

  if (!keypair.verify(Buffer.from(payload), Buffer.from(signature))) {
    return failure("BAD_SIGNATURE", "signature does not verify for this public key");
  }

  return ok(undefined);
}
