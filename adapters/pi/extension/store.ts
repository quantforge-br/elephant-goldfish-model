// SPDX-License-Identifier: Apache-2.0

// Where the EGM settings files live in a Pi installation, and how a session loads them.

import {
  CONFIG_DIR_NAME,
  type ExtensionContext,
  getAgentDir,
  hasTrustRequiringProjectResources,
  ProjectTrustStore,
  SettingsManager,
} from "@earendil-works/pi-coding-agent";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { type ResolvedSettings, readSettingsFile, resolveSettings, settingsFromEnv } from "./config.ts";
import { projectSettingsAllowed } from "./trust.ts";

export const SETTINGS_FILE = "egm.json";

export interface SettingsPaths {
  global: string;
  /** Absent until a trust decision covers the project. */
  project?: string;
}

function projectFile(ctx: ExtensionContext): string {
  return join(ctx.cwd, CONFIG_DIR_NAME, SETTINGS_FILE);
}

/** Reads Pi's trust store and settings, so callers ask only when the answer matters. */
function projectAllowed(ctx: ExtensionContext): boolean {
  const agentDir = getAgentDir();
  const orFallback = <T>(read: () => T, fallback: T): T => {
    try {
      return read();
    } catch {
      return fallback;
    }
  };
  return projectSettingsAllowed({
    trusted: ctx.isProjectTrusted(),
    approvedForProcess: process.argv.includes("-a") || process.argv.includes("--approve"),
    hasGatedResources: () => orFallback(() => hasTrustRequiringProjectResources(ctx.cwd), false),
    savedDecision: () => orFallback(() => new ProjectTrustStore(agentDir).get(ctx.cwd), null),
    defaultTrust: () =>
      orFallback(() => SettingsManager.create(ctx.cwd, agentDir, { projectTrusted: false }).getDefaultProjectTrust(), "ask"),
  });
}

export function settingsPaths(ctx: ExtensionContext): SettingsPaths {
  return {
    global: join(getAgentDir(), SETTINGS_FILE),
    project: projectAllowed(ctx) ? projectFile(ctx) : undefined,
  };
}

export interface LoadedSettings {
  settings: ResolvedSettings;
  errors: string[];
}

/** A Pi process started by egm_subagent uses the settings its parent resolved; any other reads the files. */
export function loadSettings(ctx: ExtensionContext): LoadedSettings {
  const inherited = settingsFromEnv(process.env);
  if (inherited) return { settings: inherited, errors: [] };

  const files = [readSettingsFile(join(getAgentDir(), SETTINGS_FILE))];
  // This runs for every prompt, so the trust check waits until a project file exists.
  const project = projectFile(ctx);
  if (existsSync(project) && projectAllowed(ctx)) files.push(readSettingsFile(project));
  return {
    settings: resolveSettings(...files.map((file) => file.settings)),
    errors: files.flatMap((file) => (file.error ? [file.error] : [])),
  };
}
