// Toast contract between App (renders them) and components that raise them.

export type ToastKind = "error" | "warn" | "info";

export interface ToastAction {
  label: string;
  run: () => void | Promise<unknown>;
}

export interface ToastOptions {
  kind?: ToastKind;
  /** A button on the toast, e.g. "Undo". */
  action?: ToastAction;
  /** Lifetime in ms (defaults depend on kind). */
  ms?: number;
}

/** `opts` may be just the kind, for the common case. */
export type Notify = (message: string, opts?: ToastKind | ToastOptions) => void;
