// Re-checking a receipt in the browser (#941), from a public Soroban RPC alone.
//
// The contract keeps only a few fields, but the signed bytes are the arguments of
// the `submit` transaction. So: read that transaction, check its body hashes to
// the receipt ID, read the key bound to the domain, and verify the signature
// here. Nothing is asked of this site's server.

import {
  Account,
  Address,
  Contract,
  Keypair,
  Networks,
  StrKey,
  TransactionBuilder,
  nativeToScVal,
  rpc,
  scValToNative,
} from "@stellar/stellar-sdk";

const NULL_ACCOUNT = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";

export interface SubmittedReceipt {
  readonly contractId: string;
  readonly domain: string;
  readonly timestamp: string;
  readonly host: string;
  readonly body: Uint8Array;
  readonly signature: Uint8Array;
}

export interface VerifyStep {
  readonly name: "transaction" | "bytes" | "key" | "signature";
  readonly ok: boolean;
  readonly detail: string;
}

export interface VerifyResult {
  readonly verified: boolean;
  readonly steps: readonly VerifyStep[];
}

/** The two reads verification needs. `sorobanSource()` makes them over RPC. */
export interface ReceiptChainSource {
  /** The `submit` arguments of a successful transaction. */
  submission(txHash: string): Promise<SubmittedReceipt>;
  /** The key bound to `domain` on the receipts contract, as a G... address. */
  boundKey(domain: string): Promise<string | null>;
}

/** Reads the `submit` call out of a transaction envelope. */
export function readSubmission(
  envelope: Parameters<typeof TransactionBuilder.fromXDR>[0],
  networkPassphrase: string,
): SubmittedReceipt {
  const parsed = TransactionBuilder.fromXDR(envelope, networkPassphrase);
  const tx = "innerTransaction" in parsed ? parsed.innerTransaction : parsed;
  const op = tx.operations[0];
  if (op?.type !== "invokeHostFunction") throw new Error("not a contract call");
  if (op.func.type !== "hostFunctionTypeInvokeContract") {
    throw new Error("not a contract call");
  }
  const call = op.func.invokeContract;
  const args = call.args;
  if (String(call.functionName) !== "submit" || args.length !== 5) {
    throw new Error("not a receipt submission");
  }
  const [domain, timestamp, host, body, signature] = args.map((a) => scValToNative(a));
  return {
    contractId: Address.fromScAddress(call.contractAddress).toString(),
    domain: String(domain),
    timestamp: String(timestamp),
    host: String(host),
    body: new Uint8Array(body as Uint8Array),
    signature: new Uint8Array(signature as Uint8Array),
  };
}

const hex = (bytes: ArrayBuffer): string =>
  Array.from(new Uint8Array(bytes), (b) => b.toString(16).padStart(2, "0")).join("");

const message = (e: unknown): string => (e instanceof Error ? e.message : String(e));

export async function verifyReceipt(
  receiptId: string,
  txHash: string,
  contractId: string,
  source: ReceiptChainSource,
): Promise<VerifyResult> {
  const steps: VerifyStep[] = [];
  const done = (): VerifyResult => ({
    verified: steps.length === 4 && steps.every((s) => s.ok),
    steps,
  });
  const step = (name: VerifyStep["name"], ok: boolean, detail: string) =>
    steps.push({ name, ok, detail });

  let sent: SubmittedReceipt;
  try {
    sent = await source.submission(txHash);
  } catch (e) {
    step("transaction", false, message(e));
    return done();
  }
  // Anyone can deploy a contract that accepts anything, so the address matters.
  if (sent.contractId !== contractId) {
    step("transaction", false, `It called ${sent.contractId}, not the receipts contract.`);
    return done();
  }
  step("transaction", true, "A successful submission to the receipts contract.");

  const digest = await crypto.subtle.digest("SHA-256", new Uint8Array(sent.body));
  const matches = hex(digest) === receiptId.toLowerCase();
  step(
    "bytes",
    matches,
    matches ? "The submitted body hashes to this receipt ID." : "It submitted a different receipt.",
  );

  let key: string | null;
  try {
    key = await source.boundKey(sent.domain);
  } catch (e) {
    step("key", false, message(e));
    return done();
  }
  if (!key) {
    step("key", false, `No key is bound to ${sent.domain}.`);
    return done();
  }
  step("key", true, `${sent.domain} is bound to ${key}.`);

  const head = new TextEncoder().encode(`${sent.timestamp}.${sent.host}.`);
  const payload = new Uint8Array(head.length + sent.body.length);
  payload.set(head);
  payload.set(sent.body, head.length);
  const signed = Keypair.fromPublicKey(key).verify(
    Buffer.from(payload),
    Buffer.from(sent.signature),
  );
  step(
    "signature",
    signed,
    signed
      ? "The anchor's key signed these bytes. Checked in your browser."
      : "The signature does not match the key bound today. The anchor may have changed keys.",
  );
  return done();
}

export function sorobanSource(
  contractId: string,
  rpcUrl = "https://soroban-testnet.stellar.org",
  networkPassphrase: string = Networks.TESTNET,
): ReceiptChainSource {
  const server = new rpc.Server(rpcUrl);
  return {
    async submission(txHash) {
      const found = await server.getTransaction(txHash);
      if (found.status === "NOT_FOUND") {
        throw new Error("The RPC does not have this transaction. It only keeps recent ones.");
      }
      if (found.status !== "SUCCESS") throw new Error("That transaction failed on chain.");
      return readSubmission(found.envelopeXdr, networkPassphrase);
    },
    async boundKey(domain) {
      const tx = new TransactionBuilder(new Account(NULL_ACCOUNT, "0"), {
        fee: "100",
        networkPassphrase,
      })
        .addOperation(
          new Contract(contractId).call("key_for", nativeToScVal(domain, { type: "string" })),
        )
        .setTimeout(30)
        .build();
      const sim = await server.simulateTransaction(tx);
      if (rpc.Api.isSimulationError(sim)) throw new Error("The contract could not be read.");
      const raw = sim.result?.retval ? scValToNative(sim.result.retval) : null;
      return raw ? StrKey.encodeEd25519PublicKey(Buffer.from(raw as Uint8Array)) : null;
    },
  };
}
