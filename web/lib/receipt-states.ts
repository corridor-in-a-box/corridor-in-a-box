export type ReceiptViewKind = "detail" | "corridor-list" | "overview";
export type ReceiptUiStateKind = "empty" | "loading" | "error";

export interface ReceiptStateDescriptor {
  readonly view: ReceiptViewKind;
  readonly state: ReceiptUiStateKind;
  readonly role: "status" | "alert";
  readonly title: string;
  readonly message: string;
}

const DEFAULT_COPY: Record<
  ReceiptViewKind,
  Record<ReceiptUiStateKind, { readonly title: string; readonly message: string }>
> = {
  detail: {
    empty: {
      title: "Receipt not found",
      message: "No published receipt matches this hash on the selected network.",
    },
    loading: {
      title: "Loading receipt",
      message: "Reading the published receipt record from the network.",
    },
    error: {
      title: "Unable to load receipt",
      message: "The network did not return a valid receipt response. Try again shortly.",
    },
  },
  "corridor-list": {
    empty: {
      title: "No receipts published yet",
      message: "Signed transfer receipts for this corridor will appear here once published.",
    },
    loading: {
      title: "Loading corridor receipts",
      message: "Checking for published transfer receipts on this corridor.",
    },
    error: {
      title: "Unable to load corridor receipts",
      message: "Could not read receipts for this corridor from the network.",
    },
  },
  overview: {
    empty: {
      title: "No receipts across lanes yet",
      message: "Lanes will highlight once at least one real receipt has been published.",
    },
    loading: {
      title: "Loading receipt overview",
      message: "Collecting published receipt counts across lanes.",
    },
    error: {
      title: "Unable to load receipt overview",
      message: "Could not read receipt counts from the network. Try again shortly.",
    },
  },
};

export function describeReceiptState(
  view: ReceiptViewKind,
  state: ReceiptUiStateKind,
  detailMessage?: string,
): ReceiptStateDescriptor {
  const base = DEFAULT_COPY[view][state];
  return {
    view,
    state,
    role: state === "error" ? "alert" : "status",
    title: base.title,
    message: detailMessage?.trim() || base.message,
  };
}
