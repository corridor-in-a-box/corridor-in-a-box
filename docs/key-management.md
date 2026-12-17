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
`VAULT_TRANSIT_KEY` (with optional `VAULT_TRANSIT_MOUNT`, defaulting to `transit`).
The process runs `assertSignerProducesValidSignatures` before listening so an
incompatible key or signature response fails at startup. For a local dev Vault,
enable Transit and create a non-exportable ed25519 key:

```sh
vault secrets enable transit
vault write -f transit/keys/corridor-signing \
  type=ed25519 \
  exportable=false \
  allow_plaintext_backup=false
```

**Vault Transit ACL policy (least privilege, sign only):**

```hcl
# corridor-signer.hcl
# Read public key metadata for startup verification and key-version pinning.
path "transit/keys/corridor-signing" {
  capabilities = ["read"]
}

# Sign 32-byte Stellar transaction hashes.
path "transit/sign/corridor-signing" {
  capabilities = ["update"]
}
```

Apply the policy and issue a scoped token (or AppRole) for the service; do not
grant access to `transit/export/*`, `transit/keys/corridor-signing/config`,
`transit/keys/corridor-signing/rotate`, or `delete` capabilities:

```sh
vault policy write corridor-signer corridor-signer.hcl
vault token create -policy=corridor-signer -period=24h
```

Verify the signer token cannot export or delete the key (`403 permission denied`),
and enable a Vault [audit device](https://developer.hashicorp.com/vault/docs/audit)
(such as `vault audit enable file file_path=/var/log/vault/audit.log`) to record
every signing request:

```sh
VAULT_TOKEN=<signer-token> vault read transit/export/signing-key/corridor-signing
# Expected: Error reading ... Code: 403. permission denied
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

**IAM, least privilege (sign only).** AWS: `kms:GetPublicKey`, `kms:DescribeKey`,
and `kms:Sign` on that one key ARN, nothing else (no `kms:*`, `kms:CreateGrant`,
`kms:ScheduleKeyDeletion`, `kms:DisableKey`, or `kms:PutKeyPolicy`). GCP:
`cloudkms.cryptoKeyVersions.viewPublicKey` and `cloudkms.cryptoKeyVersions.useToSign`
on that one key version (`roles/cloudkms.signerVerifier` is the nearest predefined
role, or pair `roles/cloudkms.signer` + `roles/cloudkms.publicKeyViewer`); the
service account must not create or destroy versions or change IAM.

#### AWS KMS setup & IAM policy template

Create the pure Ed25519 key (standard AWS SDK credentials/region apply):

```sh
aws kms create-key \
  --key-spec ECC_NIST_EDWARDS25519 \
  --key-usage SIGN_VERIFY \
  --description "corridor-in-a-box Stellar signer"
```

Attach this identity policy to the runtime IAM role (replace the key ARN), and
keep admin/key-policy rights on a separate break-glass role:

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "CorridorReadPublicKey",
      "Effect": "Allow",
      "Action": ["kms:GetPublicKey", "kms:DescribeKey"],
      "Resource": "arn:aws:kms:us-east-1:111122223333:key/1234abcd-12ab-34cd-56ef-1234567890ab"
    },
    {
      "Sid": "CorridorSignEd25519Only",
      "Effect": "Allow",
      "Action": "kms:Sign",
      "Resource": "arn:aws:kms:us-east-1:111122223333:key/1234abcd-12ab-34cd-56ef-1234567890ab",
      "Condition": {
        "StringEquals": {
          "kms:SigningAlgorithm": "ED25519_SHA_512"
        }
      }
    },
    {
      "Sid": "DenyKeyDestructionAndAdmin",
      "Effect": "Deny",
      "Action": [
        "kms:ScheduleKeyDeletion",
        "kms:DisableKey",
        "kms:PutKeyPolicy",
        "kms:CreateGrant"
      ],
      "Resource": "arn:aws:kms:us-east-1:111122223333:key/1234abcd-12ab-34cd-56ef-1234567890ab"
    }
  ]
}
```

Verify the runtime role cannot schedule key deletion (`AccessDeniedException`),
and ensure AWS CloudTrail is enabled to log `Sign` and `GetPublicKey` data events:

```sh
aws kms schedule-key-deletion \
  --key-id arn:aws:kms:us-east-1:111122223333:key/1234abcd-12ab-34cd-56ef-1234567890ab \
  --pending-window-in-days 7
# Expected: An error occurred (AccessDeniedException) when calling the ScheduleKeyDeletion operation
```

#### Google Cloud KMS setup & IAM policy template

Create the key ring and Ed25519 key (standard Google Cloud ADC /
`GOOGLE_APPLICATION_CREDENTIALS` apply):

```sh
gcloud kms keyrings create corridor --location global
gcloud kms keys create signing \
  --keyring corridor \
  --location global \
  --purpose asymmetric-signing \
  --default-algorithm ec-sign-ed25519 \
  --protection-level software
```

Cloud KMS does not support HSM-backed Ed25519 (`EC_SIGN_ED25519` is `software`-only),
so operators who require hardware key custody should use AWS KMS
(`ECC_NIST_EDWARDS25519`) or HashiCorp Vault Transit instead.

Grant only `viewPublicKey` and `useToSign` on the specific `cryptoKeyVersion`
(either via a custom role containing only `cloudkms.cryptoKeyVersions.viewPublicKey`
and `cloudkms.cryptoKeyVersions.useToSign`, or `roles/cloudkms.signerVerifier`
scoped to the key version):

```sh
gcloud kms keys versions add-iam-policy-binding 1 \
  --key signing \
  --keyring corridor \
  --location global \
  --member "serviceAccount:corridor-signer@PROJECT_ID.iam.gserviceaccount.com" \
  --role "roles/cloudkms.signerVerifier"
```

Verify the service account cannot destroy the key version (`PERMISSION_DENIED`),
and enable Cloud Audit Logs (`DATA_READ` / `DATA_WRITE` for `cloudkms.googleapis.com`):

```sh
gcloud kms keys versions destroy 1 \
  --key signing \
  --keyring corridor \
  --location global \
  --impersonate-service-account="corridor-signer@PROJECT_ID.iam.gserviceaccount.com"
# Expected: ERROR: (gcloud.kms.keys.versions.destroy) PERMISSION_DENIED
```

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
  - **Vault Transit:** run `vault write -f transit/keys/<name>/rotate` using an
    admin token, fund/authorise the new Stellar `G…` account, then restart the
    service so `VaultTransitSigner.create` reads and pins the new key version and
    `assertSignerProducesValidSignatures` passes against it.
  - **AWS KMS / GCP KMS:** create a new key (AWS) or `cryptoKeyVersion` (GCP),
    fund/authorise the new `G…` account, update the pinned `keyId` ARN or
    `keyVersionName`, and restart so startup signature verification confirms the
    new key before accepting traffic.
- **Separation.** Use distinct keys per network (testnet vs public) and ideally
  per corridor risk tier.
- **Auditability.** Pair this with the engine's audit trail (every settlement is
  recorded) and your KMS audit log (AWS CloudTrail, GCP Cloud Audit Logs, or a
  Vault audit device) so each signature maps to a known payment.

### Signer permissions summary

| Signer               | Minimum sign-only permissions                                                      | Explicitly omitted / denied                                                        | Audit log source |
| -------------------- | ---------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- | ---------------- |
| **HashiCorp Vault**  | `read` on `transit/keys/<key>`, `update` on `transit/sign/<key>`                   | `transit/export/*`, `.../config`, `.../rotate`, `delete`                           | Vault audit log  |
| **AWS KMS**          | `kms:GetPublicKey`, `kms:DescribeKey`, `kms:Sign` (`ED25519_SHA_512`) on 1 key ARN | `kms:ScheduleKeyDeletion`, `kms:DisableKey`, `kms:PutKeyPolicy`, `kms:CreateGrant` | AWS CloudTrail   |
| **Google Cloud KMS** | `cloudkms.cryptoKeyVersions.viewPublicKey`, `cloudkms.cryptoKeyVersions.useToSign` | `...create`, `...destroy`, `...setIamPolicy`                                       | Cloud Audit Logs |
