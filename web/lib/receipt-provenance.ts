export const RECEIPT_PROVENANCE_VALUES = [
  "anchor-signed",
  "zk-notarized",
  "sender-recorded",
  "unsigned",
] as const;

export type ReceiptProvenance = (typeof RECEIPT_PROVENANCE_VALUES)[number];

export interface ProvenanceBadgeMeta {
  readonly variant: "default" | "success" | "warning" | "danger" | "info";
  readonly label: string;
  readonly explanation: string;
}

export const PROVENANCE_META = {
  "anchor-signed": {
    variant: "success",
    label: "Anchor signed",
    explanation:
      "Signed by the receiving anchor's published Stellar signing key. The anchor cannot later deny this statement.",
  },
  "zk-notarized": {
    variant: "info",
    label: "TLS notarised",
    explanation:
      "Backed by a TLS notary proof showing the anchor's server returned this response. Relies on the notary's key.",
  },
  "sender-recorded": {
    variant: "warning",
    label: "Sender recorded",
    explanation:
      "Recorded by the sending business before or after payment without the anchor's signature.",
  },
  unsigned: {
    variant: "default",
    label: "Unsigned",
    explanation:
      "Snapshot polled from the anchor with no cryptographic signature. Backed only by the sender's word.",
  },
} as const satisfies Record<ReceiptProvenance, ProvenanceBadgeMeta>;

export function getProvenanceMeta(provenance: ReceiptProvenance): ProvenanceBadgeMeta {
  return PROVENANCE_META[provenance];
}
