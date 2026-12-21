import Link from "next/link";
import { Badge } from "@/components/ui/Badge";
import { Card } from "@/components/ui/Card";
import type { LaneReceiptRow } from "@/lib/lanes-receipts-overview";

export function LanesReceiptsTable({ rows }: { rows: readonly LaneReceiptRow[] }) {
  return (
    <Card className="overflow-x-auto">
      <table className="w-full border-collapse text-left text-sm">
        <thead>
          <tr className="border-b border-border text-xs uppercase tracking-wide text-secondary-text">
            <th className="px-4 py-3 font-medium">Lane</th>
            <th className="px-4 py-3 font-medium">Proof status</th>
            <th className="px-4 py-3 text-right font-medium">Real receipts</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr
              key={row.id}
              className={
                row.hasReceipts
                  ? "border-b border-border last:border-b-0"
                  : "border-b border-border text-secondary-text last:border-b-0"
              }
            >
              <td className="px-4 py-3 font-mono text-xs sm:text-sm">
                <Link href={`/corridors/${row.id}`} className="hover:underline">
                  {row.label}
                </Link>
              </td>
              <td className="px-4 py-3">
                <Badge variant={row.hasReceipts ? "success" : "default"}>
                  {row.hasReceipts ? "Has receipts" : "No receipts yet"}
                </Badge>
              </td>
              <td className="px-4 py-3 text-right font-mono">{row.realReceiptCount}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </Card>
  );
}
