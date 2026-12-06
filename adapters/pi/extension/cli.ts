// SPDX-License-Identifier: Apache-2.0

// The text form of /egm: parsing its arguments, completing them, and printing settings. No Pi imports.

import { type Scope, type SettingRow, THINKING_LEVELS } from "./config.ts";

export const USAGE = "Usage: /egm [show | set <key> <value> | unset <key> | reset] [--project]";

const ACTIONS = ["show", "set", "unset", "reset"] as const;
const PROJECT_FLAG = "--project";

export type EgmCommand =
  | { action: "open" }
  | { action: "show" }
  | { action: "set"; key: string; value: string; scope: Scope }
  | { action: "unset"; key: string; scope: Scope }
  | { action: "reset"; scope: Scope };

/** Throws an Error carrying the usage line when the arguments do not form a command. */
export function parseCommand(args: string): EgmCommand {
  const words = args.trim().split(/\s+/).filter(Boolean);
  const scope: Scope = words.includes(PROJECT_FLAG) ? "project" : "global";
  const [action, key, ...rest] = words.filter((word) => word !== PROJECT_FLAG);

  if (action === undefined) return { action: "open" };
  if (action === "show" && key === undefined) return { action: "show" };
  if (action === "reset" && key === undefined) return { action: "reset", scope };
  if (action === "unset" && key !== undefined && rest.length === 0) return { action: "unset", key, scope };
  // A value may hold spaces, as a directory name can.
  if (action === "set" && key !== undefined && rest.length > 0) return { action: "set", key, value: rest.join(" "), scope };
  throw new Error(USAGE);
}

export interface Completion {
  value: string;
  label: string;
}

function valuesFor(key: string): readonly string[] {
  if (key.endsWith(".thinking")) return THINKING_LEVELS;
  if (key.endsWith(".enabled")) return ["on", "off"];
  return [];
}

/** Completes the argument text typed so far. Each value replaces the whole text. */
export function completeCommand(prefix: string, keys: readonly string[]): Completion[] | null {
  const words = prefix.trimStart().split(/\s+/);
  const [action, key, value] = words;
  let completions: Completion[] = [];

  if (words.length <= 1) {
    completions = ACTIONS.filter((name) => name.startsWith(action ?? "")).map((name) => ({ value: name, label: name }));
  } else if (words.length === 2 && (action === "set" || action === "unset")) {
    const suffix = action === "set" ? " " : "";
    completions = keys
      .filter((name) => name.startsWith(key))
      .map((name) => ({ value: `${action} ${name}${suffix}`, label: name }));
  } else if (words.length === 3 && action === "set") {
    completions = valuesFor(key)
      .filter((name) => name.startsWith(value))
      .map((name) => ({ value: `set ${key} ${name}`, label: name }));
  }
  return completions.length > 0 ? completions : null;
}

function unsetLabel(key: string): string {
  return key === "artifactDirectory" ? "(working directory)" : "(session)";
}

/** Aligned `key  value  source` lines. Persona keys appear only when a file sets them. */
export function formatRows(rows: readonly SettingRow[]): string[] {
  const shown = rows.filter((row) => !row.key.startsWith("personas.") || row.source !== "default");
  const cells = shown.map((row) => [row.key, row.value ?? unsetLabel(row.key), row.source]);
  const widths = [0, 1].map((column) => Math.max(...cells.map((cell) => cell[column].length)));
  return cells.map(([key, value, source]) => `${key.padEnd(widths[0])}  ${value.padEnd(widths[1])}  ${source}`);
}
