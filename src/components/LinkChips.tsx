import type { JSX } from "react";
import { runLink } from "../lib/actions";
import type { BlockLink, LinkActionType } from "../lib/types";

export const LINK_ICONS: Record<LinkActionType, string> = {
  uri: "", // link
  shell: "", // terminal
  obsidian: "", // note
};

export interface LinkChipsProps {
  links: BlockLink[];
  onError: (message: string) => void;
}

export function LinkChips({ links, onError }: LinkChipsProps): JSX.Element | null {
  if (links.length === 0) return null;
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-1">
      {links.map((l) => (
        <button
          key={l.id}
          type="button"
          title={l.target_uri}
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation();
            runLink(l).catch((err: unknown) =>
              onError(typeof err === "string" ? err : err instanceof Error ? err.message : JSON.stringify(err)),
            );
          }}
          className="inline-flex max-w-full items-center gap-1 rounded-full border border-line-strong bg-surface-2 px-1.5 text-[10px] leading-4 text-fg-muted hover:border-accent hover:text-fg"
        >
          <span aria-hidden className="shrink-0">
            {LINK_ICONS[l.action_type]}
          </span>
          <span className="truncate">{l.label}</span>
        </button>
      ))}
    </div>
  );
}
