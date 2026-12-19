# Signing-key management

The distribution account's secret seed is the most sensitive thing in a
deployment: whoever holds it can move the bridge asset. `corridor-in-a-box`
isolates all key access behind a single port so the seed never has to live in
your application process.

## The `ExternalSigner` port

```ts
interface ExternalSigner {
  readonly publicKey: string; // G…
  sign(data: Uint8Array): Promise<Uint8Array>; // 64-byte ed25519 sig over the 32-byte tx hash
}
```

Everything that needs a signature — the settlement submitter and the SEP-10
challenge signer — depends only on this interface. It is the _only_ component
that ever touches key material.

```ts
import { StellarSettlementSubmitter, StellarSep10Signer } from "@corridor/stellar";

const submitter = new StellarSettlementSubmitter({ signer: myKmsSigner, horizonUrl });
const sep10 = new StellarSep10Signer(myKmsSigner);
```

## Dev vs production

| Environment     | Signer                                                          | Where the seed lives                                    |
| --------------- | --------------------------------------------------------------- | ------------------------------------------------------- |
| Local / testnet | `LocalKeypairSigner` (or pass a raw `Keypair` / `signerSecret`) | In process — acceptable only for throwaway testnet keys |
| **Production**  | A KMS/HSM-backed `ExternalSigner`                               | In the vault; never in the app, env, or repo            |

**Never** put a mainnet seed in source, a `.env` file, a container image, CI
secrets that print to logs, or anywhere it is decrypted into application memory
for longer than a single signing call.

## Implementing a KMS-backed signer

The Stellar package includes `VaultTransitSigner` for a Vault Transit key of
type `ed25519`. It reads the key's public key once during construction and
submits each 32-byte Stellar transaction hash to Transit. The seed remains in
Vault; the returned `vault:vN:` signature wrapper is decoded to the 64-byte
ed25519 signature expected by Stellar.

For the service, set `CORRIDOR_SIGNER=vault`, `VAULT_ADDR`, `VAULT_TOKEN`, and
`VAULT_TRANSIT_KEY`. The process runs `assertSignerProducesValidSignatures`
before listening so an incompatible key or signature response fails at startup.
For a local dev Vault, enable Transit and create an ed25519 key:

```sh
vault secrets enable transit
vault write -f transit/keys/corridor-signing type=ed25519
```

Vault Transit API fields and paths follow HashiCorp's
[Transit API documentation](https://developer.hashicorp.com/vault/api-docs/secret/transit):
`GET /v1/transit/keys/:name` returns key metadata and the versioned public key;
`POST /v1/transit/sign/:name` accepts base64 `input` and returns a versioned
`data.signature`.

Two details worth knowing. The signer pins the key version it read the public key
from and sends it as `key_version`, so rotating the Transit key (`vault write -f
transit/keys/<name>/rotate`) does not silently change the signing key under a running
process: signing keeps using the old version, and a response signed by another version
is rejected. Restart the service to pick up the new key (and fund/authorise its new
account first). A non-default Transit mount can be set with `VAULT_TRANSIT_MOUNT`.

### AWS KMS and Google Cloud KMS

`AwsKmsSigner` and `GcpKmsSigner` (both from `@corridor/stellar`, also importable as
`@corridor/stellar/signers/aws` and `/gcp`) sign with an Ed25519 key held in the cloud
KMS. Stellar needs **pure** Ed25519 over the 32-byte transaction hash, so a KMS mode that
pre-hashes is wrong and is not used:

|                  | Key                                                   | Signing call                                                                    | Source                                                                                                                                        |
| ---------------- | ----------------------------------------------------- | ------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| AWS KMS          | key spec `ECC_NIST_EDWARDS25519`, usage `SIGN_VERIFY` | `Sign` with `ED25519_SHA_512` and `MessageType: RAW` (not `ED25519_PH_SHA_512`) | [Sign API](https://docs.aws.amazon.com/kms/latest/APIReference/API_Sign.html)                                                                 |
| Google Cloud KMS | algorithm `EC_SIGN_ED25519`                           | `AsymmetricSign` with the hash in `data`, not `digest`                          | [Algorithms](https://docs.cloud.google.com/kms/docs/algorithms), [signing](https://docs.cloud.google.com/kms/docs/create-validate-signatures) |

Neither imports a cloud SDK. Each takes a structural client (`AwsKmsClientLike`, the
aggregated `KMS` client from `@aws-sdk/client-kms`; `GcpKmsClientLike`, the
`KeyManagementServiceClient` from `@google-cloud/kms`), so the SDK is your optional
dependency and a real client satisfies it unchanged:

```ts
const aws = await AwsKmsSigner.create({ client: new KMS({}), keyId: "arn:aws:kms:…:key/…" });
const gcp = await GcpKmsSigner.create({
  client: new KeyManagementServiceClient(),
  keyVersionName,
});
await assertSignerProducesValidSignatures(aws); // fail at startup, not on the first payment
```

The G… address is derived from the KMS public key (SPKI to the raw 32 bytes). A key of
the wrong type is refused at `create()`. Every signature is checked, for length (64
bytes) and against the public key, before it is returned, so a wrong-length or
wrong-key signature from the KMS is rejected before a transaction is submitted. GCP's
key version is pinned in `keyVersionName`; a new version is never used silently.

**IAM, least privilege (sign only).** AWS: `kms:GetPublicKey` and `kms:Sign` on that one
key ARN, nothing else (no `kms:*`, `kms:CreateGrant`, `kms:ScheduleKeyDeletion`,
`kms:PutKeyPolicy`). GCP: `cloudkms.cryptoKeyVersions.viewPublicKey` and
`cloudkms.cryptoKeyVersions.useToSign` on that one key version (`roles/cloudkms.signerVerifier`
is the nearest predefined role); the service account must not create or destroy versions
or change IAM.

## Least-privilege IAM and ACL policy templates

Every policy below grants **sign-only** access (`GetPublicKey` + `Sign`) on a single Ed25519 key. None of them grants key deletion, key destruction, key rotation, policy modification, grant creation, or private-key export.

### AWS KMS (`AwsKmsSigner`)

Create an Ed25519 signing key (`packages/stellar/src/signers/aws-kms.ts` enforces key spec `ECC_NIST_EDWARDS25519` and key usage `SIGN_VERIFY`):

```sh
aws kms create-key \
  --key-spec ECC_NIST_EDWARDS25519 \
  --key-usage SIGN_VERIFY \
  --description "corridor-in-a-box Stellar signing key"
```

Attach this minimal IAM policy to the workload role (replace `<region>`, `<account-id>`, and `<key-id>`):

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "CorridorStellarSignOnly",
      "Effect": "Allow",
      "Action": ["kms:GetPublicKey", "kms:Sign"],
      "Resource": "arn:aws:kms:<region>:<account-id>:key/<key-id>",
      "Condition": {
        "StringEquals": {
          "kms:SigningAlgorithm": "ED25519_SHA_512"
        }
      }
    }
  ]
}
```

Do **not** grant `kms:*`, `kms:CreateGrant`, `kms:DisableKey`, `kms:ScheduleKeyDeletion`, or `kms:PutKeyPolicy` to the runtime role. Pass the key ARN (or alias) to `AwsKmsSigner.create({ client, keyId })`.

### Google Cloud KMS (`GcpKmsSigner`)

Create an Ed25519 signing key (`packages/stellar/src/signers/gcp-kms.ts` requires `EC_SIGN_ED25519` and pins the full `keyVersionName`):

```sh
gcloud kms keys create corridor-signing \
  --location=<location> \
  --keyring=<keyring> \
  --purpose=asymmetric-signing \
  --default-algorithm=ec-sign-ed25519
```

Define a custom sign-only IAM role (never grant `cryptoKeyVersions.create`, `cryptoKeyVersions.destroy`, or `setIamPolicy`):

```yaml
title: Corridor Stellar Signer (Sign Only)
description: Minimal Ed25519 public-key read and signing permissions for corridor-in-a-box.
stage: GA
includedPermissions:
  - cloudkms.cryptoKeyVersions.viewPublicKey
  - cloudkms.cryptoKeyVersions.useToSign
```

Bind that role (or the predefined `roles/cloudkms.signerVerifier` if custom roles are not used) to the workload service account on the single key resource:

```sh
gcloud kms keys add-iam-policy-binding corridor-signing \
  --location=<location> \
  --keyring=<keyring> \
  --member="serviceAccount:<sa>@<project-id>.iam.gserviceaccount.com" \
  --role="projects/<project-id>/roles/corridorStellarSigner"
```

Pass the pinned version resource (`projects/<project-id>/locations/<location>/keyRings/<keyring>/cryptoKeys/corridor-signing/cryptoKeyVersions/1`) to `GcpKmsSigner.create({ client, keyVersionName })`.

### HashiCorp Vault Transit (`VaultTransitSigner`)

`packages/stellar/src/signers/vault-transit.ts` calls `GET /v1/<mount>/keys/<keyName>` (read public key and pin the version) and `POST /v1/<mount>/sign/<keyName>` (sign the 32-byte hash). When wiring the service via environment variables, set:

- `CORRIDOR_SIGNER=vault`
- `VAULT_ADDR` — Vault base URL (maps to `VaultTransitSignerOptions.address`)
- `VAULT_TOKEN` — scoped Vault token carrying only the policy below (maps to `VaultTransitSignerOptions.token`)
- `VAULT_TRANSIT_KEY` — Transit Ed25519 key name (maps to `VaultTransitSignerOptions.keyName`)
- `VAULT_TRANSIT_MOUNT` — optional mount path, defaults to `transit` (maps to `VaultTransitSignerOptions.mount`)

Create the key non-exportable and non-deletable (Vault's defaults: `exportable=false`, `allow_plaintext_backup=false`, `deletion_allowed=false`):

```sh
vault write -f transit/keys/corridor-signing type=ed25519 exportable=false allow_plaintext_backup=false
```

Assign this minimal HCL policy (replace `transit` if `VAULT_TRANSIT_MOUNT` is customized and `corridor-signing` with `VAULT_TRANSIT_KEY`):

```hcl
# Read public key metadata and version pinning
path "transit/keys/corridor-signing" {
  capabilities = ["read"]
}

# Sign 32-byte Stellar transaction hashes
path "transit/sign/corridor-signing" {
  capabilities = ["update"]
}

# Explicitly deny export, rotation, config changes, and deletion for the runtime token
path "transit/export/+/corridor-signing*" {
  capabilities = ["deny"]
}

path "transit/keys/corridor-signing/rotate" {
  capabilities = ["deny"]
}

path "transit/keys/corridor-signing/config" {
  capabilities = ["deny"]
}
```

## Key-rotation verification steps

Because `VaultTransitSigner` pins the key version read at startup, `GcpKmsSigner` pins `keyVersionName`, and `AwsKmsSigner` binds a single `keyId`, rotation is always explicit and verifiable before production traffic moves:

1. **Provision the new Ed25519 key or version** using a separate admin identity (AWS: new KMS key; GCP: new `cryptoKeyVersion`; Vault: `vault write -f transit/keys/<name>/rotate`).
2. **Derive and verify the new Stellar `G…` address** by constructing the signer against the new key/version and running `assertSignerProducesValidSignatures(signer)` in a staging check. Confirm the returned `signer.publicKey` is the expected new `G…` address and differs from the outgoing key.
3. **Prepare on-chain authorization before cutover:** either add the new `G…` public key as a signer on the Stellar distribution account (if rotating a multisig signer) or fund the new distribution account and establish required asset trustlines.
4. **Cut over configuration and restart:** update `keyId` (AWS), `keyVersionName` (GCP), or restart the service (Vault Transit) so startup self-verification (`assertSignerProducesValidSignatures`) passes against the new key.
5. **Verify settlement and receipts:** execute a minimal canary payment (or check `corridor keys check <domain>` if rotating an anchor `SIGNING_KEY`), confirm the transaction hash on Horizon/explorer was signed by the new `G…` key, and confirm no startup or signature errors appear in logs.
6. **Retire the old key:** remove the old signer weight from the Stellar account (or drain remaining working float from the old distribution account) and revoke the runtime role's `Sign` permission on the old KMS key/version. Keep the old key disabled (not deleted immediately) during any audit or receipt-verification window.

A KMS/HSM that supports ed25519 (e.g. AWS KMS, GCP KMS, HashiCorp Vault Transit,
a YubiHSM) implements `ExternalSigner` by delegating `sign` to the vault:

```ts
class KmsSigner implements ExternalSigner {
  constructor(
    public readonly publicKey: string, // the G… address of the KMS-held key
    private readonly kms: MyKmsClient,
    private readonly keyId: string,
  ) {}

  async sign(data: Uint8Array): Promise<Uint8Array> {
    // The vault signs the 32-byte transaction hash; the raw seed never leaves it.
    return this.kms.signEd25519({ keyId: this.keyId, message: data });
  }
}
```

The engine builds and hashes the transaction, hands the hash to `sign`, and
attaches the returned signature — so the application only ever sees the public
key and a finished signature.

## Operational hygiene

- **Least privilege.** The distribution account should hold only the working
  float for in-flight settlements, topped up from cold storage — not the
  treasury.
- **Rotation.** Rotate the signing key on a schedule and after any suspected
  exposure. Because callers depend on `ExternalSigner`, rotation is a config
  change, not a code change.
- **Separation.** Use distinct keys per network (testnet vs public) and ideally
  per corridor risk tier.
- **Auditability.** Pair this with the engine's audit trail (every settlement is
  recorded) so each signature maps to a known payment.
