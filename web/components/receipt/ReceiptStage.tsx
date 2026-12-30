import { SlipActions } from "./SlipActions";

/** The slip on its backdrop, with whatever explains it alongside. */
export function ReceiptStage({
  slip,
  children,
}: {
  slip: React.ReactNode;
  children?: React.ReactNode;
}) {
  return (
    <div className="grid items-start gap-10 lg:grid-cols-[minmax(0,1.05fr)_minmax(0,1fr)]">
      <div className="slip-stage relative flex flex-col items-center gap-5 px-4 pb-5 pt-10 sm:px-8">
        {slip}
        <SlipActions />
      </div>
      <div className="flex min-w-0 flex-col gap-10">{children}</div>
    </div>
  );
}
