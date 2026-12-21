import { CircleCheck, CircleHelp, FileText, ShieldCheck } from "lucide-react";
import { Badge } from "@/components/ui/Badge";
import { getProvenanceMeta, type ReceiptProvenance } from "@/lib/receipt-provenance";

const ICON_BY_PROVENANCE = {
  "anchor-signed": ShieldCheck,
  "zk-notarized": CircleCheck,
  "sender-recorded": FileText,
  unsigned: CircleHelp,
} as const satisfies Record<
  ReceiptProvenance,
  React.ComponentType<{ size?: number; "aria-hidden"?: boolean }>
>;

export function ProvenanceBadge({ provenance }: { provenance: ReceiptProvenance }) {
  const meta = getProvenanceMeta(provenance);
  const Icon = ICON_BY_PROVENANCE[provenance];
  return (
    <span title={meta.explanation} className="inline-flex items-center">
      <Badge variant={meta.variant}>
        <Icon size={12} aria-hidden /> {meta.label}
      </Badge>
    </span>
  );
}
