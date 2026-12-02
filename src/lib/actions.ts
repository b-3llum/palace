// Opening block links via the Tauri shell plugin.
import { Command, open } from "@tauri-apps/plugin-shell";
import type { BlockLink } from "./types";

/**
 * - uri / obsidian -> shell.open (obsidian://, vscode://, https://, ...; scope in tauri.conf.json)
 * - shell          -> `cmd /c <target_uri>` (scoped as "cmd" in capabilities/default.json)
 */
export async function runLink(link: Pick<BlockLink, "action_type" | "target_uri">): Promise<void> {
  if (link.action_type === "shell") {
    const child = await Command.create("cmd", ["/c", link.target_uri]).spawn();
    console.info(`[palace] spawned shell link, pid ${child.pid}: ${link.target_uri}`);
    return;
  }
  await open(link.target_uri);
}

export function obsidianUri(vault: string, file: string): string {
  return `obsidian://open?vault=${encodeURIComponent(vault)}&file=${encodeURIComponent(file)}`;
}

/** Infers a link type from what the user typed. */
export function guessActionType(target: string): BlockLink["action_type"] {
  if (/^obsidian:\/\//i.test(target)) return "obsidian";
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(target)) return "uri";
  return "shell";
}
