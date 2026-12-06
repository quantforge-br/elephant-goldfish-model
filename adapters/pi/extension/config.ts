// SPDX-License-Identifier: Apache-2.0

// EGM settings for Pi: the stored shape, how the global and project files combine, and what a persona ends up with.
// No Pi imports, so this module also runs under `node --test`.

import { readFileSync } from "node:fs";

export const THINKING_LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const;
export type ThinkingLevel = (typeof THINKING_LEVELS)[number];

export interface ModelChoice {
  /** `provider/id`. Unset means the next layer decides. */
  model?: string;
  thinking?: ThinkingLevel;
}

export interface PersonaSettings extends ModelChoice {
  /** Only reviewers can be turned off. */
  enabled?: boolean;
}

/** What one settings file holds. Every key is optional: a file stores only what its scope sets. */
export interface EgmSettings {
  artifactDirectory?: string;
  maxParallel?: number;
  timeoutMinutes?: number;
  reviewLoopMaxRounds?: number;
  defaults?: ModelChoice;
  personas?: Record<string, PersonaSettings>;
}

export interface ResolvedSettings {
  artifactDirectory?: string;
  maxParallel: number;
  /** 0 means no limit. */
  timeoutMinutes: number;
  reviewLoopMaxRounds: number;
  defaults: ModelChoice;
  personas: Record<string, PersonaSettings>;
}

export const NUMBER_SETTINGS = {
  maxParallel: { fallback: 4, min: 1, max: 8 },
  timeoutMinutes: { fallback: 20, min: 0, max: 120 },
  reviewLoopMaxRounds: { fallback: 5, min: 1, max: 10 },
} as const;
export type NumberSetting = keyof typeof NUMBER_SETTINGS;

/** A parent process hands its resolved settings to the Pi processes it starts through this variable. */
export const SETTINGS_ENV = "EGM_PI_SETTINGS";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function cleanString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function cleanNumber(value: unknown, key: NumberSetting): number | undefined {
  if (typeof value !== "number" || !Number.isFinite(value)) return undefined;
  const { min, max } = NUMBER_SETTINGS[key];
  return Math.min(max, Math.max(min, Math.round(value)));
}

export function isThinkingLevel(value: unknown): value is ThinkingLevel {
  return typeof value === "string" && (THINKING_LEVELS as readonly string[]).includes(value);
}

function cleanModelChoice(raw: unknown): ModelChoice {
  if (!isRecord(raw)) return {};
  const choice: ModelChoice = {};
  const model = cleanString(raw.model);
  if (model) choice.model = model;
  if (isThinkingLevel(raw.thinking)) choice.thinking = raw.thinking;
  return choice;
}

/** Keeps the known keys with valid values and drops everything else. Numbers are clamped to their range. */
export function sanitizeSettings(raw: unknown): EgmSettings {
  if (!isRecord(raw)) return {};
  const settings: EgmSettings = {};

  const artifactDirectory = cleanString(raw.artifactDirectory);
  if (artifactDirectory) settings.artifactDirectory = artifactDirectory;

  for (const key of Object.keys(NUMBER_SETTINGS) as NumberSetting[]) {
    const value = cleanNumber(raw[key], key);
    if (value !== undefined) settings[key] = value;
  }

  const defaults = cleanModelChoice(raw.defaults);
  if (Object.keys(defaults).length > 0) settings.defaults = defaults;

  if (isRecord(raw.personas)) {
    const personas: Record<string, PersonaSettings> = {};
    for (const [name, value] of Object.entries(raw.personas)) {
      if (!isRecord(value)) continue;
      const persona: PersonaSettings = cleanModelChoice(value);
      if (typeof value.enabled === "boolean") persona.enabled = value.enabled;
      if (Object.keys(persona).length > 0) personas[name] = persona;
    }
    if (Object.keys(personas).length > 0) settings.personas = personas;
  }
  return settings;
}

export interface SettingsFile {
  settings: EgmSettings;
  /** Set when the file exists but could not be used. */
  error?: string;
}

export function readSettingsFile(path: string): SettingsFile {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { settings: {} };
    return { settings: {}, error: `Could not read ${path}: ${(error as Error).message}` };
  }
  try {
    return { settings: sanitizeSettings(JSON.parse(text)) };
  } catch (error) {
    return { settings: {}, error: `Ignored ${path}: ${(error as Error).message}` };
  }
}

/** Later layers win. Persona entries merge key by key, so a project can change one field of a persona. */
export function resolveSettings(...layers: EgmSettings[]): ResolvedSettings {
  const resolved: ResolvedSettings = {
    maxParallel: NUMBER_SETTINGS.maxParallel.fallback,
    timeoutMinutes: NUMBER_SETTINGS.timeoutMinutes.fallback,
    reviewLoopMaxRounds: NUMBER_SETTINGS.reviewLoopMaxRounds.fallback,
    defaults: {},
    personas: {},
  };
  for (const layer of layers) {
    if (layer.artifactDirectory !== undefined) resolved.artifactDirectory = layer.artifactDirectory;
    for (const key of Object.keys(NUMBER_SETTINGS) as NumberSetting[]) {
      const value = layer[key];
      if (value !== undefined) resolved[key] = value;
    }
    resolved.defaults = { ...resolved.defaults, ...layer.defaults };
    for (const [name, persona] of Object.entries(layer.personas ?? {})) {
      resolved.personas[name] = { ...resolved.personas[name], ...persona };
    }
  }
  return resolved;
}

export function settingsFromEnv(env: NodeJS.ProcessEnv): ResolvedSettings | undefined {
  const raw = env[SETTINGS_ENV];
  if (!raw) return undefined;
  try {
    return resolveSettings(sanitizeSettings(JSON.parse(raw)));
  } catch {
    return undefined;
  }
}

export interface EffectivePersona {
  enabled: boolean;
  model?: string;
  thinking?: ThinkingLevel;
}

/** A persona's own choice, then the defaults. Unset fields are left for the session to fill. */
export function effectivePersona(settings: ResolvedSettings, name: string, isReviewer: boolean): EffectivePersona {
  const persona = settings.personas[name] ?? {};
  return {
    enabled: !isReviewer || persona.enabled !== false,
    model: persona.model ?? settings.defaults.model,
    thinking: persona.thinking ?? settings.defaults.thinking,
  };
}
