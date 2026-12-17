import { Keypair } from "@stellar/stellar-sdk";
import { describe, expect, it } from "vitest";
import { verifyReceiptSignature } from "@corridor/receipts";

const payload = new TextEncoder().encode(
  '1797422400.api.anchor.example.{"id":"tx-123","status":"completed"}',
);

describe("verifyReceiptSignature", () => {
  it("accepts a valid signature", () => {
    const signer = Keypair.random();
    const signature = signer.sign(payload);
    expect(verifyReceiptSignature(payload, signature, signer.publicKey())).toEqual({
      ok: true,
      value: undefined,
    });
  });

  it("rejects a signature with a flipped byte", () => {
    const signer = Keypair.random();
    const signature = new Uint8Array(signer.sign(payload));
    signature[0] ^= 0x01;
    const result = verifyReceiptSignature(payload, signature, signer.publicKey());
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("BAD_SIGNATURE");
  });

  it("rejects a signature from another key", () => {
    const signer = Keypair.random();
    const other = Keypair.random();
    const signature = signer.sign(payload);
    const result = verifyReceiptSignature(payload, signature, other.publicKey());
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("BAD_SIGNATURE");
  });

  it("rejects a malformed public key as a bad key", () => {
    const signer = Keypair.random();
    const signature = signer.sign(payload);
    const result = verifyReceiptSignature(payload, signature, "not-a-public-key");
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("BAD_PUBLIC_KEY");
  });

  it("rejects a signature with the wrong length as a bad signature", () => {
    const signer = Keypair.random();
    const result = verifyReceiptSignature(payload, new Uint8Array(63), signer.publicKey());
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("BAD_SIGNATURE");
  });

  it("rejects non-byte inputs as malformed", () => {
    const signer = Keypair.random();
    const signature = signer.sign(payload);
    for (const result of [
      verifyReceiptSignature(
        "not bytes" as unknown as Uint8Array,
        signature,
        signer.publicKey(),
      ),
      verifyReceiptSignature(
        payload,
        "not bytes" as unknown as Uint8Array,
        signer.publicKey(),
      ),
      verifyReceiptSignature(payload, signature, 42 as unknown as string),
    ]) {
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.error.code).toBe("MALFORMED_INPUT");
    }
  });

  it("returns distinct error codes for bad keys, bad signatures and malformed input", () => {
    const signer = Keypair.random();
    const signature = new Uint8Array(signer.sign(payload));
    const badKey = verifyReceiptSignature(payload, signature, "bad");
    const badSignature = verifyReceiptSignature(
      payload,
      new Uint8Array(64),
      signer.publicKey(),
    );
    const malformed = verifyReceiptSignature(
      null as unknown as Uint8Array,
      signature,
      signer.publicKey(),
    );
    const codes = [badKey, badSignature, malformed].map((result) => {
      expect(result.ok).toBe(false);
      return result.ok ? "" : result.error.code;
    });
    expect(new Set(codes).size).toBe(3);
  });
});
