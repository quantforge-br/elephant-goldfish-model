// SPDX-License-Identifier: Apache-2.0

// Where the EGM settings files live in a Pi installation, and how a session loads them.

import { CONFIG_DIR_NAME, type ExtensionContext, getAgentDir } from "@earendil-works/pi-coding-agent";
import { join } from "node:path";
import { type ResolvedSettings, readSettingsFile, resolveSettings, settingsFromEnv } from "./config.ts";

export const SETTINGS_FILE = "egm.json";

export interface SettingsPaths {
  global: string;
  /** Absent until the project is trusted. */
  project?: string;
}

export function settingsPaths(ctx: ExtensionContext): SettingsPaths {
  return {
    global: join(getAgentDir(), SETTINGS_FILE),
    project: ctx.isProjectTrusted() ? join(ctx.cwd, CONFIG_DIR_NAME, SETTINGS_FILE) : undefined,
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

  const paths = settingsPaths(ctx);
  const files = [readSettingsFile(paths.global), ...(paths.project ? [readSettingsFile(paths.project)] : [])];
  return {
    settings: resolveSettings(...files.map((file) => file.settings)),
    errors: files.flatMap((file) => (file.error ? [file.error] : [])),
  };
}
