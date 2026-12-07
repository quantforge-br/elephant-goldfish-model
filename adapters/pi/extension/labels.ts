// SPDX-License-Identifier: Apache-2.0

// Wording for the settings screen: how a value reads, and what a scope gets when it leaves a key unset.
// No Pi imports.

import {
  effectivePersona,
  type EgmSettings,
  type PersonaNames,
  resolveSettings,
  type Scope,
  settingRows,
  unsetSetting,
} from "./config.ts";

export interface ScopeFiles {
  global: EgmSettings;
  /** Absent when no trust decision covers the project. */
  project?: EgmSettings;
}

export function displayValue(key: string, raw: string): string {
  if (key === "timeoutMinutes") return raw === "0" ? "no limit" : `${raw} min`;
  return raw;
}

/**
 * What `key` resolves to when `scope` does not set it, followed by where that comes from. The project scope
 * inherits from the global file; the global scope inherits only built-in values.
 */
export function inheritedLabel(files: ScopeFiles, scope: Scope, key: string, names: PersonaNames): string {
  const below = scope === "project" ? files.global : {};
  const row = settingRows(below, undefined, names).find((candidate) => candidate.key === key);
  if (row?.value !== undefined) return `${displayValue(key, row.value)} · ${row.source}`;
  if (key === "artifactDirectory") return "working directory";

  const field = key.endsWith(".model") ? "model" : "thinking";
  if (key.startsWith("personas.")) {
    // A persona that sets nothing takes the defaults this scope can see.
    const own = unsetSetting(files[scope] ?? {}, key, names);
    const visible = scope === "project" ? resolveSettings(files.global, own) : resolveSettings(own);
    if (visible.defaults[field]) return `${visible.defaults[field]} · defaults`;
  }
  return `session ${field}`;
}

/** One line for a persona row: what it will run with once every layer is applied. */
export function personaSummary(files: ScopeFiles, name: string, isReviewer: boolean): string {
  const persona = effectivePersona(resolveSettings(files.global, files.project ?? {}), name, isReviewer);
  const parts = [persona.model ?? "session model", persona.thinking ?? "session thinking"];
  if (isReviewer) parts.unshift(persona.enabled ? "on" : "off");
  return parts.join(" · ");
}
