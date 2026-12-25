// The testnet calls the receipt demo needs beyond @corridor/receipts: reading the
// contract, and submitting a receipt it refuses so the network records the refusal.

import { setDefaultAutoSelectFamilyAttemptTimeout } from "node:net";
import {
  Account,
  Address,
  Contract,
  Keypair,
  nativeToScVal,
  Networks,
  rpc,
  scValToNative,
  SorobanDataBuilder,
  TransactionBuilder,
  xdr,
} from "@stellar/stellar-sdk";

// Node gives each address 250 ms to connect, which fails on a slow link.
setDefaultAutoSelectFamilyAttemptTimeout(5_000);

export const RPC_URL = "https://soroban-testnet.stellar.org";
const NULL_ACCOUNT = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";
const server = new rpc.Server(RPC_URL);

/** A receipt file, in the shape `corridor receipt verify` reads. */
export interface ReceiptFile {
  readonly id: string;
  readonly anchorDomain: string;
  readonly host: string;
  readonly timestamp: number;
  readonly signature: string;
  readonly body: string;
}

/** Tries a read again when the network drops it. Never used to send. */
export async function retryRead<T>(read: () => Promise<T>, tries = 5): Promise<T> {
  for (let left = tries - 1; ; left -= 1) {
    try {
      return await read();
    } catch (e) {
      if (left <= 0) throw e;
      await new Promise((done) => setTimeout(done, 1500));
    }
  }
}

export async function fundedAccount(): Promise<Keypair> {
  const key = Keypair.random();
  const res = await retryRead(() =>
    fetch(`https://friendbot.stellar.org?addr=${key.publicKey()}`),
  );
  // 400 means a retried request finds the account already funded.
  if (!res.ok && res.status !== 400) throw new Error(`friendbot answered ${res.status}`);
  return key;
}

async function simulate(contractId: string, method: string, args: xdr.ScVal[]) {
  const tx = new TransactionBuilder(new Account(NULL_ACCOUNT, "0"), {
    fee: "100",
    networkPassphrase: Networks.TESTNET,
  })
    .addOperation(new Contract(contractId).call(method, ...args))
    .setTimeout(30)
    .build();
  const sim = await retryRead(() => server.simulateTransaction(tx));
  if (!rpc.Api.isSimulationSuccess(sim)) throw new Error(`${method} failed`);
  return sim;
}

const domainArg = (domain: string) => nativeToScVal(domain, { type: "string" });
const idArg = (id: string) => xdr.ScVal.scvBytes(Buffer.from(id, "hex"));

async function read(contractId: string, method: string, arg: xdr.ScVal): Promise<unknown> {
  const { result } = await simulate(contractId, method, [arg]);
  return result ? scValToNative(result.retval) : null;
}

export async function boundKey(
  contractId: string,
  domain: string,
): Promise<Uint8Array | null> {
  return (await read(contractId, "key_for", domainArg(domain))) as Uint8Array | null;
}

export interface ReferencePrice {
  readonly currency: string;
  readonly price: bigint;
  readonly decimals: number;
  readonly timestamp: bigint;
}

export async function referencePrice(
  contractId: string,
  id: string,
): Promise<ReferencePrice | null> {
  return (await read(contractId, "get_reference", idArg(id))) as ReferencePrice | null;
}

/** Text of a failed transaction's diagnostics, to tell why it failed. */
async function diagnostics(hash: string): Promise<string> {
  const res = await retryRead(() =>
    fetch(RPC_URL, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "getTransaction",
        params: { hash, xdrFormat: "json" },
      }),
    }),
  );
  return res.text();
}

/**
 * Submits a receipt the contract refuses, and returns the failed transaction. A
 * refusal cannot be simulated into a transaction, so the footprint is built here:
 * what `key_for` reads (the contract and the anchor's key) plus this receipt's
 * own entry. `reason` must appear in the diagnostics: a transaction can also fail
 * for its fee or footprint, and that would show nothing about the receipt.
 */
export async function submitRefused(
  contractId: string,
  file: ReceiptFile,
  body: string,
  bodyHash: string,
  reason: RegExp,
): Promise<string> {
  const sender = await fundedAccount();
  const contract = new Contract(contractId);
  const { transactionData } = await simulate(contractId, "key_for", [
    domainArg(file.anchorDomain),
  ]);
  const receiptEntry = xdr.LedgerKey.contractData(
    new xdr.LedgerKeyContractData({
      contract: new Address(contractId).toScAddress(),
      key: xdr.ScVal.scvVec([xdr.ScVal.scvSymbol("Receipt"), idArg(bodyHash)]),
      durability: xdr.ContractDataDurability.persistent,
    }),
  );
  const data = new SorobanDataBuilder()
    .setFootprint(
      [...transactionData.getReadOnly(), ...transactionData.getReadWrite(), receiptEntry],
      [],
    )
    .setResources(20_000_000, 60_000, 0)
    .setResourceFee(20_000_000n)
    .build();
  const tx = new TransactionBuilder(
    await retryRead(() => server.getAccount(sender.publicKey())),
    { fee: "30000000", networkPassphrase: Networks.TESTNET },
  )
    .addOperation(
      contract.call(
        "submit",
        domainArg(file.anchorDomain),
        nativeToScVal(file.timestamp, { type: "u64" }),
        nativeToScVal(file.host, { type: "string" }),
        xdr.ScVal.scvBytes(Buffer.from(body, "utf8")),
        xdr.ScVal.scvBytes(Buffer.from(file.signature, "base64")),
      ),
    )
    .setSorobanData(data)
    .setTimeout(120)
    .build();
  tx.sign(sender);
  const sent = await server.sendTransaction(tx);
  if (sent.status === "ERROR") throw new Error("the network did not take the transaction");
  const done = await retryRead(() => server.pollTransaction(sent.hash, { attempts: 40 }));
  if (done.status !== "FAILED")
    throw new Error(`expected ${sent.hash} to fail: ${done.status}`);
  if (!reason.test(await diagnostics(sent.hash))) {
    throw new Error(`${sent.hash} failed for another reason`);
  }
  return sent.hash;
}
