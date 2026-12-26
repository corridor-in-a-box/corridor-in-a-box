// Make the receipt that check.ts checks: one real USDC payment on TESTNET through
// the engine, a signed status from a stand-in payout company, and its publication.
//
//   CORRIDOR_ATTESTER_SECRET=S... pnpm exec tsx examples/receipt-demo/record.ts
//
// Needs the key allowed to bind anchor keys on the receipts contract. Every other
// account is new. The stand-in's signing key is thrown away afterwards, so nobody
// can sign another receipt in its name.
//
// Real: the engine, the USDC payment, the contract, and the public exchange rate.
// Made up: the payout company and the payout. No reais were paid to anyone.

import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  Asset,
  BASE_FEE,
  Contract,
  Horizon,
  Keypair,
  nativeToScVal,
  Networks,
  Operation,
  rpc,
  scValToNative,
  TransactionBuilder,
  xdr,
} from "@stellar/stellar-sdk";
import { loadCorridor } from "@corridor/manifest";
import { parseReceipt, SorobanReceiptContractClient } from "@corridor/receipts";
import { StaticRouteResolver } from "@corridor/router";
import { Sep31Adapter, sep31GateChecks } from "@corridor/sep31";
import {
  LocalKeypairSigner,
  StellarSep10Signer,
  StellarSettlementSubmitter,
} from "@corridor/stellar";
import {
  defaultSep31Gate,
  execute,
  InMemoryIdempotencyStore,
  type EngineDeps,
  type SettlementSubmitter,
} from "@corridor/engine";
import deployments from "../../contracts/deployments.json";
import { startMockAnchor } from "../mock-anchor/server";
import { fundedAccount, retryRead, RPC_URL, type ReceiptFile } from "./chain";
import { check, report } from "./check";

const HORIZON_URL = "https://horizon-testnet.stellar.org";
const DOMAIN = "stand-in-payouts.example";
const AMOUNT = "10.00";
const FEE = "0.10";
/** How far below the public rate the stand-in pays, in hundredths of a percent. */
const MARGIN_BPS = 120n;
const REFLECTOR_FIAT = "CCSSOHTBL3LEWUCBBEB5NJFC2OKFRC74OWEIJIZLRJBGAAU4VMU5NV4W";

const horizon = new Horizon.Server(HORIZON_URL);
const server = new rpc.Server(RPC_URL);

async function classic(source: Keypair, ...ops: xdr.Operation[]): Promise<void> {
  const account = await retryRead(() => horizon.loadAccount(source.publicKey()));
  const builder = new TransactionBuilder(account, {
    fee: String(Number(BASE_FEE) * 100),
    networkPassphrase: Networks.TESTNET,
  });
  for (const op of ops) builder.addOperation(op);
  const tx = builder.setTimeout(120).build();
  tx.sign(source);
  await horizon.submitTransaction(tx);
}

async function call(source: Keypair, id: string, method: string, ...args: xdr.ScVal[]) {
  const raw = new TransactionBuilder(
    await retryRead(() => server.getAccount(source.publicKey())),
    { fee: "1000000", networkPassphrase: Networks.TESTNET },
  )
    .addOperation(new Contract(id).call(method, ...args))
    .setTimeout(120)
    .build();
  const tx = await retryRead(() => server.prepareTransaction(raw));
  tx.sign(source);
  const sent = await server.sendTransaction(tx);
  const done = await retryRead(() => server.pollTransaction(sent.hash, { attempts: 40 }));
  if (done.status !== "SUCCESS") throw new Error(`${method} ${sent.hash}: ${done.status}`);
  return sent.hash;
}

/** Dollars per real from the public feed, scaled by 10^14. */
async function realInDollars(reader: Keypair): Promise<bigint> {
  const asset = xdr.ScVal.scvVec([xdr.ScVal.scvSymbol("Other"), xdr.ScVal.scvSymbol("BRL")]);
  const tx = new TransactionBuilder(
    await retryRead(() => server.getAccount(reader.publicKey())),
    { fee: BASE_FEE, networkPassphrase: Networks.TESTNET },
  )
    .addOperation(new Contract(REFLECTOR_FIAT).call("lastprice", asset))
    .setTimeout(30)
    .build();
  const sim = await retryRead(() => server.simulateTransaction(tx));
  if (!rpc.Api.isSimulationSuccess(sim) || !sim.result) throw new Error("no BRL price");
  const data = scValToNative(sim.result.retval) as { price: bigint } | null;
  if (!data) throw new Error("no BRL price");
  return BigInt(data.price);
}

async function main(): Promise<void> {
  const contractId = deployments.testnet.receipts;
  const secret = process.env.CORRIDOR_ATTESTER_SECRET;
  if (!secret) throw new Error("set CORRIDOR_ATTESTER_SECRET");
  const attester = Keypair.fromSecret(secret);
  const loaded = loadCorridor(
    fileURLToPath(new URL("../../corridors/mock.corridor.yaml", import.meta.url)),
  );
  if (!loaded.ok) throw new Error(loaded.error.message);
  const usdc = new Asset("USDC", loaded.value.settlement.asset_issuer);

  const [sender, payout] = await Promise.all([fundedAccount(), fundedAccount()]);
  const signing = Keypair.random();
  await classic(payout, Operation.changeTrust({ asset: usdc }));
  await classic(
    sender,
    Operation.changeTrust({ asset: usdc }),
    Operation.pathPaymentStrictReceive({
      sendAsset: Asset.native(),
      sendMax: "2000",
      destination: sender.publicKey(),
      destAsset: usdc,
      destAmount: AMOUNT,
    }),
  );
  console.log("sender holds 10 test USDC, bought on the testnet exchange");

  const perDollar = (10n ** 14n * 10n ** 7n) / (await realInDollars(sender));
  const offered = (perDollar * (10_000n - MARGIN_BPS)) / 10_000n;
  const rate = `${offered / 10n ** 7n}.${String(offered % 10n ** 7n).padStart(7, "0")}`;
  const anchor = await startMockAnchor({
    signingKey: signing,
    depositKey: payout,
    quoteFee: FEE,
    payout: { asset: "iso4217:BRL", rate },
  });
  try {
    const { dest } = loaded.value;
    const corridor = {
      ...loaded.value,
      dest: {
        ...dest,
        asset: "iso4217:BRL",
        endpoints: {
          ...dest.endpoints,
          home_domain: new URL(anchor.url).host,
          transfer_server_sep31: `${anchor.url}/sep31`,
          web_auth: `${anchor.url}/auth`,
          kyc_server: `${anchor.url}/sep12`,
          quote_server: `${anchor.url}/sep38`,
        },
      },
    } as typeof loaded.value;
    const signer = LocalKeypairSigner.fromSecret(sender.secret());
    const adapter = new Sep31Adapter(corridor, { sep10: new StellarSep10Signer(signer) });
    const settle = new StellarSettlementSubmitter({
      signer,
      horizonUrl: HORIZON_URL,
      allowedNetworks: ["testnet"],
    });
    // The stand-in does not watch the ledger, so it is told once the payment landed.
    const submitter = new Proxy(settle, {
      get(target, name) {
        if (name === "submit") {
          return async (req: Parameters<SettlementSubmitter["submit"]>[0]) => {
            const done = await target.submit(req);
            if (done.ok)
              anchor.markReceived(
                undefined,
                done.value.kind === "stellar" ? done.value.stellarTxHash : undefined,
              );
            return done;
          };
        }
        const value = Reflect.get(target, name, target) as unknown;
        return typeof value === "function" ? value.bind(target) : value;
      },
    }) as SettlementSubmitter;
    const store = new InMemoryIdempotencyStore();
    const deps: EngineDeps = {
      resolver: new StaticRouteResolver(() => adapter, {
        trustManifestWithoutAttestation: true,
      }),
      submitter,
      idempotency: store,
      trustManifestWithoutAttestation: true,
      gate: defaultSep31Gate({
        adapter,
        horizon: HORIZON_URL,
        checks: sep31GateChecks(adapter),
      }),
    };
    const paid = await execute(
      {
        idempotencyKey: "receipt-demo",
        corridorId: corridor.id,
        sender: { id: "sender", sep12Id: "sender" },
        recipient: { id: "recipient", sep12Id: "recipient" },
        sourceAmount: { asset: "USDC", amount: AMOUNT },
      },
      corridor,
      deps,
    );
    if (!paid.ok) throw new Error(`${paid.error.code}: ${paid.error.message}`);
    const run = await store.get("receipt-demo");
    const promised = run?.promisedAmount;
    const paymentTx = paid.value.stellarTxHash;
    if (!promised || !paymentTx) throw new Error("the run kept no quote or payment");
    console.log(`engine paid ${AMOUNT} USDC, tx ${paymentTx}`);

    // The signed answer to a status poll. The host in the signature is the one polled.
    const res = await fetch(`${anchor.url}/sep31/transactions/${anchor.transactionIds()[0]}`);
    const body = await res.text();
    const header = /^t=(\d+), s=(.+)$/.exec(res.headers.get("signature") ?? "");
    if (!header) throw new Error("the status is not signed");
    const tx = JSON.parse(body).transaction;
    if (tx.status !== "completed") throw new Error(`status is ${tx.status}`);
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(body));
    const file: ReceiptFile = {
      id: Buffer.from(digest).toString("hex"),
      anchorDomain: DOMAIN,
      host: new URL(anchor.url).host,
      timestamp: Number(header[1]),
      signature: header[2]!,
      body,
    };

    const bindTx = await call(
      attester,
      contractId,
      "bind_key",
      nativeToScVal(DOMAIN, { type: "string" }),
      xdr.ScVal.scvBytes(signing.rawPublicKey()),
    );
    const client = new SorobanReceiptContractClient({
      contractId,
      networkPassphrase: Networks.TESTNET,
      rpcUrl: RPC_URL,
      signer: {
        publicKey: sender.publicKey(),
        sign: async (d) => sender.sign(Buffer.from(d)),
      },
    });
    const published = await client.submit(
      parseReceipt({
        id: file.id,
        sep: 31,
        anchorDomain: DOMAIN,
        transactionId: tx.id,
        kind: "send",
        status: tx.status,
        provenance: "anchor-signed",
        evidence: {
          rawBody: new Uint8Array(Buffer.from(body, "utf8")),
          host: file.host,
          timestamp: file.timestamp,
          signature: new Uint8Array(Buffer.from(file.signature, "base64")),
        },
      }),
    );
    if (!published.ok) throw new Error(`${published.error.code}: ${published.error.message}`);
    console.log(`receipt published, tx ${published.value.txHash}\n`);

    // Safe to repeat: everything check() sends is meant to be refused.
    const checked = await retryRead(() => check(file, contractId), 4);
    console.log(report(file, checked));
    const save = (name: string, value: unknown) =>
      writeFileSync(new URL(name, import.meta.url), `${JSON.stringify(value, null, 2)}\n`);
    save("receipt.json", file);
    save("run.json", {
      network: "testnet",
      at: new Date().toISOString(),
      contractId,
      signingKey: checked.key,
      currency: checked.reference.currency,
      sent: tx.amount_in,
      promised: promised.amount,
      delivered: tx.amount_out,
      ...checked.figures,
      transactions: {
        payment: paymentTx,
        bindKey: bindTx,
        publish: published.value.txHash,
        refusedOneDigitChanged: checked.tamperedTx,
        refusedSecondTime: checked.repeatTx,
      },
    });
  } finally {
    await anchor.close();
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
