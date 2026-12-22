import Link from "next/link";
import { Badge } from "@/components/ui/Badge";
import { Card } from "@/components/ui/Card";
import type { LaneReceiptRow } from "@/lib/lanes-receipts-overview";

export function LanesReceiptsTable({ rows }: { rows: readonly LaneReceiptRow[] }) {
  return (
    <Card className="overflow-x-auto">
      <table className="w-full border-collapse text-left text-sm">
        <caption className="sr-only">
          Receipts published per lane
        </caption>
        <thead>
          <tr className="border-b border-border text-xs uppercase tracking-wide text-secondary-text">
            <th scope="col" className="px-4 py-3 font-medium">
              Lane
            </th>
            <th scope="col" className="px-4 py-3 font-medium">
              Proof status
            </th>
            <th scope="col" className="px-4 py-3 text-right font-medium">
              Real receipts
            </th>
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
              <th scope="row" className="px-4 py-3 font-mono text-xs font-normal sm:text-sm">
                <Link href={`/corridors/${row.id}`} className="hover:underline">
                  {row.label}
                </Link>
              </th>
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
