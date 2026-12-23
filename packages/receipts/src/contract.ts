// Publishing a signed receipt to the receipts contract (RFC 0005 §5).
//
// The business signs with its own key; this project never signs for anyone. What
// is submitted is public and permanent: the whole signed body goes on the ledger,
// see docs/receipts-privacy.md.

import {
  Account,
  BASE_FEE,
  Contract,
  nativeToScVal,
  Networks,
  rpc,
  TransactionBuilder,
  xdr,
} from "@stellar/stellar-sdk";
import { err, ok, type Outcome } from "@corridor/types";
import type { Receipt } from "./types";

export interface ReceiptSubmitError {
  readonly code: "NOT_SIGNED" | "REJECTED" | "UNAVAILABLE" | "UNCONFIRMED";
  readonly message: string;
}

export interface ReceiptContractClient {
  submit(receipt: Receipt): Promise<Outcome<{ txHash: string }, ReceiptSubmitError>>;
}

/** The business's signer. `ExternalSigner` from `@corridor/stellar` fits it. */
export interface ReceiptSigner {
  readonly publicKey: string;
  /** A 64-byte ed25519 signature over `data`, the transaction hash. */
  sign(data: Uint8Array): Promise<Uint8Array>;
}

export type ReceiptRpcServer = Pick<
  rpc.Server,
  "getAccount" | "simulateTransaction" | "sendTransaction" | "getTransaction"
>;

export interface SorobanReceiptContractClientOptions {
  readonly contractId: string;
  readonly networkPassphrase: string;
  readonly signer: ReceiptSigner;
  /** Soroban RPC URL, or pass `server`. */
  readonly rpcUrl?: string;
  readonly server?: ReceiptRpcServer;
  /**
   * Required on the public network. Set it only once you have decided that the
   * fields in your anchors' receipts may be published.
   */
  readonly allowPublicNetwork?: boolean;
  readonly confirmTimeoutMs?: number;
  readonly sleep?: (ms: number) => Promise<void>;
}

const failure = (code: ReceiptSubmitError["code"], message: string) =>
  err<ReceiptSubmitError>({ code, message });

export class SorobanReceiptContractClient implements ReceiptContractClient {
  private readonly server: ReceiptRpcServer;
  private readonly contract: Contract;

  constructor(private readonly opts: SorobanReceiptContractClientOptions) {
    if (opts.networkPassphrase === Networks.PUBLIC && !opts.allowPublicNetwork) {
      throw new Error(
        "publishing receipts on the public network needs allowPublicNetwork: true",
      );
    }
    if (!opts.server && !opts.rpcUrl) throw new Error("set rpcUrl or server");
    this.server = opts.server ?? new rpc.Server(opts.rpcUrl!);
    this.contract = new Contract(opts.contractId);
  }

  /**
   * Asks the contract whether it would take this receipt. Nothing is signed or
   * sent; `source` is any funded account.
   */
  async simulate(receipt: Receipt, source: string): Promise<Outcome<void, string>> {
    try {
      const built = this.build(await this.server.getAccount(source), receipt);
      const sim = await this.server.simulateTransaction(built);
      return rpc.Api.isSimulationError(sim) ? err(sim.error) : ok(undefined);
    } catch (cause) {
      return err(cause instanceof Error ? cause.message : String(cause));
    }
  }

  private build(source: Account, receipt: Receipt) {
    const { signature, rawBody, host, timestamp } = receipt.evidence;
    return new TransactionBuilder(source, {
      fee: BASE_FEE,
      networkPassphrase: this.opts.networkPassphrase,
    })
      .addOperation(
        this.contract.call(
          "submit",
          nativeToScVal(receipt.anchorDomain, { type: "string" }),
          nativeToScVal(timestamp, { type: "u64" }),
          nativeToScVal(host, { type: "string" }),
          xdr.ScVal.scvBytes(Buffer.from(rawBody)),
          xdr.ScVal.scvBytes(Buffer.from(signature ?? new Uint8Array())),
        ),
      )
      .setTimeout(30)
      .build();
  }

  async submit(receipt: Receipt): Promise<Outcome<{ txHash: string }, ReceiptSubmitError>> {
    if (receipt.provenance !== "anchor-signed" || receipt.evidence.signature?.length !== 64) {
      return failure("NOT_SIGNED", "the contract accepts only an anchor-signed receipt");
    }
    const { signer } = this.opts;
    try {
      const source = await this.server.getAccount(signer.publicKey);
      const built = this.build(source, receipt);

      // A contract refusal (unbound key, duplicate) shows up here, before any fee.
      const sim = await this.server.simulateTransaction(built);
      if (rpc.Api.isSimulationError(sim)) return failure("REJECTED", sim.error);

      const tx = rpc.assembleTransaction(built, sim).build();
      const signed = await signer.sign(tx.hash());
      tx.addSignature(signer.publicKey, Buffer.from(signed).toString("base64"));
      const sent = await this.server.sendTransaction(tx);
      if (sent.status === "ERROR" || sent.status === "TRY_AGAIN_LATER") {
        return failure("REJECTED", `submission not accepted: ${sent.status}`);
      }
      return await this.confirm(sent.hash);
    } catch (cause) {
      return failure("UNAVAILABLE", cause instanceof Error ? cause.message : String(cause));
    }
  }

  private async confirm(
    hash: string,
  ): Promise<Outcome<{ txHash: string }, ReceiptSubmitError>> {
    const sleep = this.opts.sleep ?? ((ms) => new Promise<void>((r) => setTimeout(r, ms)));
    const attempts = Math.ceil((this.opts.confirmTimeoutMs ?? 30_000) / 1_000);
    for (let i = 0; i < attempts; i += 1) {
      const got = await this.server.getTransaction(hash);
      if (got.status === "SUCCESS") return ok({ txHash: hash });
      if (got.status === "FAILED") return failure("REJECTED", `transaction ${hash} failed`);
      await sleep(1_000);
    }
    return failure("UNCONFIRMED", `transaction ${hash} is still pending and may yet succeed`);
  }
}
