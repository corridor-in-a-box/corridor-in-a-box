import { AlertTriangle, FileSearch, Loader2 } from "lucide-react";
import { Card } from "@/components/ui/Card";
import { describeReceiptState, type ReceiptViewKind } from "@/lib/receipt-states";

export function ReceiptEmptyState({
  view,
  message,
}: {
  view: ReceiptViewKind;
  message?: string;
}) {
  const copy = describeReceiptState(view, "empty", message);
  return (
    <Card className="p-6" role={copy.role}>
      <div className="flex items-start gap-3">
        <FileSearch size={18} aria-hidden className="mt-0.5 shrink-0 text-secondary-text" />
        <div>
          <h2 className="text-sm font-semibold text-primary-text">{copy.title}</h2>
          <p className="mt-1 text-xs text-secondary-text">{copy.message}</p>
        </div>
      </div>
    </Card>
  );
}

export function ReceiptLoadingState({
  view,
  message,
}: {
  view: ReceiptViewKind;
  message?: string;
}) {
  const copy = describeReceiptState(view, "loading", message);
  return (
    <Card className="p-6" role={copy.role} aria-busy="true">
      <div className="flex items-start gap-3">
        <Loader2 size={18} aria-hidden className="mt-0.5 shrink-0 text-secondary-text motion-safe:animate-spin" />
        <div className="w-full">
          <h2 className="text-sm font-semibold text-primary-text">{copy.title}</h2>
          <p className="mt-1 text-xs text-secondary-text">{copy.message}</p>
        </div>
      </div>
    </Card>
  );
}

export function ReceiptErrorState({
  view,
  message,
}: {
  view: ReceiptViewKind;
  message?: string;
}) {
  const copy = describeReceiptState(view, "error", message);
  return (
    <Card className="p-6" role={copy.role}>
      <div className="flex items-start gap-3">
        <AlertTriangle size={18} aria-hidden className="mt-0.5 shrink-0 text-amber-700 dark:text-amber-400" />
        <div>
          <h2 className="text-sm font-semibold text-primary-text">{copy.title}</h2>
          <p className="mt-1 text-xs text-secondary-text">{copy.message}</p>
        </div>
      </div>
    </Card>
  );
}
