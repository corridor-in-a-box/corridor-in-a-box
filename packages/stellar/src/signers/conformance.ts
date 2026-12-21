import { randomBytes } from "node:crypto";
import { Keypair, StrKey } from "@stellar/stellar-sdk";
import type { ExternalSigner } from "../index";

/** Fails fast unless a signer returns a valid ed25519 signature for its account. */
export async function assertSignerProducesValidSignatures(
  signer: ExternalSigner,
): Promise<void> {
  const hash = randomBytes(32);
  const signature = Buffer.from(await signer.sign(hash));
  if (signature.length !== 64) {
    throw new Error(`Signer returned ${signature.length} signature bytes; expected 64`);
  }

  let keypair: Keypair;
  try {
    keypair = Keypair.fromPublicKey(signer.publicKey);
  } catch {
    throw new Error("Signer returned an invalid Stellar public key");
  }
  if (!keypair.verify(hash, signature)) {
    throw new Error("Signer returned a signature that does not verify for its public key");
  }
}

export interface SignerProbeResult {
  readonly ok: boolean;
  readonly publicKey: string;
  readonly reason?: string;
}

const DEFAULT_PROBE_DIGEST = Buffer.alloc(32, 0x42);

/**
 * Health-check probe verifying that an `ExternalSigner` exposes a valid `G...`
 * Ed25519 StrKey public key and produces a verifiable 64-byte Ed25519 signature
 * over a 32-byte digest (#1004).
 */
export async function verifyPublicKeyAndSignature(
  signer: ExternalSigner,
  digest: Uint8Array = DEFAULT_PROBE_DIGEST,
): Promise<SignerProbeResult> {
  const pk = typeof signer?.publicKey === "string" ? signer.publicKey : "";
  if (!StrKey.isValidEd25519PublicKey(pk)) {
    return {
      ok: false,
      publicKey: pk,
      reason: `invalid Ed25519 Stellar public key format: "${pk}"`,
    };
  }
  if (digest.byteLength !== 32) {
    return {
      ok: false,
      publicKey: pk,
      reason: `probe digest must be 32 bytes (got ${digest.byteLength})`,
    };
  }

  let sig: Uint8Array;
  try {
    sig = await signer.sign(digest);
  } catch (err) {
    return {
      ok: false,
      publicKey: pk,
      reason: `signer.sign threw: ${err instanceof Error ? err.message : String(err)}`,
    };
  }

  if (!(sig instanceof Uint8Array) || sig.byteLength !== 64) {
    return {
      ok: false,
      publicKey: pk,
      reason: `expected 64-byte Ed25519 signature (got ${sig?.byteLength ?? 0} bytes)`,
    };
  }

  try {
    const valid = Keypair.fromPublicKey(pk).verify(Buffer.from(digest), Buffer.from(sig));
    if (!valid) {
      return {
        ok: false,
        publicKey: pk,
        reason: "Ed25519 signature verification failed against signer.publicKey",
      };
    }
  } catch (err) {
    return {
      ok: false,
      publicKey: pk,
      reason: `signature verification error: ${err instanceof Error ? err.message : String(err)}`,
    };
  }

  return { ok: true, publicKey: pk };
}
