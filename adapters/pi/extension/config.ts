// SPDX-License-Identifier: Apache-2.0

// EGM settings for Pi: the stored shape, how the global and project files combine, and what a persona ends up with.
// No Pi imports, so this module also runs under `node --test`.

import { randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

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

/** `provider/id`, the form Pi's --model takes. */
function isModelSelector(value: string): boolean {
  return /^[^\s/]+\/\S+$/.test(value);
}

/** The directory is written into the skill request as one line, so it must be one. */
function isSingleLine(value: string): boolean {
  return !/[\u0000-\u001f\u007f]/.test(value);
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
  if (model && isModelSelector(model)) choice.model = model;
  if (isThinkingLevel(raw.thinking)) choice.thinking = raw.thinking;
  return choice;
}

/** Keeps the known keys with valid values and drops everything else. Numbers are clamped to their range. */
export function sanitizeSettings(raw: unknown): EgmSettings {
  if (!isRecord(raw)) return {};
  const settings: EgmSettings = {};

  const artifactDirectory = cleanString(raw.artifactDirectory);
  if (artifactDirectory && isSingleLine(artifactDirectory)) settings.artifactDirectory = artifactDirectory;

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

export function isEmptySettings(settings: EgmSettings): boolean {
  return Object.keys(sanitizeSettings(settings)).length === 0;
}

/** Writes through a temporary file. A scope that sets nothing has no file. */
export function writeSettingsFile(path: string, settings: EgmSettings): void {
  const clean = sanitizeSettings(settings);
  if (Object.keys(clean).length === 0) {
    rmSync(path, { force: true });
    return;
  }
  mkdirSync(dirname(path), { recursive: true });
  // The project file sits in a checkout. A name nobody can guess, created exclusively, means a file or link
  // planted at the temporary path is never written through.
  const temporary = `${path}.${randomBytes(6).toString("hex")}.tmp`;
  try {
    writeFileSync(temporary, `${JSON.stringify(clean, null, 2)}\n`, { encoding: "utf8", flag: "wx" });
    renameSync(temporary, path);
  } catch (error) {
    rmSync(temporary, { force: true });
    throw error;
  }
}

/** Persona names a key may refer to. Only reviewers accept `enabled`. */
export interface PersonaNames {
  all: readonly string[];
  reviewers: readonly string[];
}

const PERSONA_FIELDS = ["enabled", "model", "thinking"] as const;
type PersonaField = (typeof PERSONA_FIELDS)[number];

type ParsedKey =
  | { kind: "artifactDirectory" }
  | { kind: "number"; key: NumberSetting }
  | { kind: "default"; field: "model" | "thinking" }
  | { kind: "persona"; name: string; field: PersonaField };

/** Every key `/egm set` accepts, in display order. */
export function settingKeys(names: PersonaNames): string[] {
  const keys = ["artifactDirectory", ...Object.keys(NUMBER_SETTINGS), "defaults.model", "defaults.thinking"];
  for (const name of names.all) {
    for (const field of PERSONA_FIELDS) {
      if (field !== "enabled" || names.reviewers.includes(name)) keys.push(`personas.${name}.${field}`);
    }
  }
  return keys;
}

function parseKey(key: string, names: PersonaNames): ParsedKey {
  if (key === "artifactDirectory") return { kind: "artifactDirectory" };
  if (key in NUMBER_SETTINGS) return { kind: "number", key: key as NumberSetting };
  if (key === "defaults.model" || key === "defaults.thinking") {
    return { kind: "default", field: key === "defaults.model" ? "model" : "thinking" };
  }
  const persona = /^personas\.([^.]+)\.([^.]+)$/.exec(key);
  if (persona) {
    const [, name, field] = persona;
    if (!names.all.includes(name)) throw new Error(`Unknown persona ${name}. Personas: ${names.all.join(", ")}.`);
    if (!(PERSONA_FIELDS as readonly string[]).includes(field)) {
      throw new Error(`Unknown persona field ${field}. Fields: ${PERSONA_FIELDS.join(", ")}.`);
    }
    if (field === "enabled" && !names.reviewers.includes(name)) {
      throw new Error(`${name} cannot be disabled; only reviewers can.`);
    }
    return { kind: "persona", name, field: field as PersonaField };
  }
  throw new Error(`Unknown setting ${key}. Run /egm show for the list.`);
}

function parseModel(value: string): string {
  if (!isModelSelector(value)) throw new Error(`A model is written provider/id, for example anthropic/claude-sonnet-5-5.`);
  return value;
}

function parseThinking(value: string): ThinkingLevel {
  if (!isThinkingLevel(value)) throw new Error(`Thinking must be one of: ${THINKING_LEVELS.join(", ")}.`);
  return value;
}

function parseBoolean(value: string): boolean {
  if (["true", "on", "yes"].includes(value)) return true;
  if (["false", "off", "no"].includes(value)) return false;
  throw new Error("Use on or off.");
}

/** Returns a copy of `settings` with `key` set from its text form. Throws an Error that explains a bad key or value. */
export function setSetting(settings: EgmSettings, key: string, rawValue: string, names: PersonaNames): EgmSettings {
  const parsed = parseKey(key, names);
  const value = rawValue.trim();
  if (!value) throw new Error(`${key} needs a value. Use /egm unset ${key} to clear it.`);
  const next = structuredClone(settings);
  switch (parsed.kind) {
    case "artifactDirectory":
      if (!isSingleLine(value)) throw new Error("The artifact directory must be a single line.");
      next.artifactDirectory = value;
      break;
    case "number": {
      const { min, max } = NUMBER_SETTINGS[parsed.key];
      const number = Number(value);
      if (!Number.isInteger(number) || number < min || number > max) {
        throw new Error(`${key} must be a whole number from ${min} to ${max}.`);
      }
      next[parsed.key] = number;
      break;
    }
    case "default":
      if (parsed.field === "model") next.defaults = { ...next.defaults, model: parseModel(value) };
      else next.defaults = { ...next.defaults, thinking: parseThinking(value) };
      break;
    case "persona": {
      const persona: PersonaSettings = { ...next.personas?.[parsed.name] };
      if (parsed.field === "enabled") persona.enabled = parseBoolean(value);
      else if (parsed.field === "model") persona.model = parseModel(value);
      else persona.thinking = parseThinking(value);
      next.personas = { ...next.personas, [parsed.name]: persona };
      break;
    }
  }
  return next;
}

/** Returns a copy of `settings` without `key`, so the next layer decides it again. */
export function unsetSetting(settings: EgmSettings, key: string, names: PersonaNames): EgmSettings {
  const parsed = parseKey(key, names);
  const next = structuredClone(settings);
  switch (parsed.kind) {
    case "artifactDirectory":
      delete next.artifactDirectory;
      break;
    case "number":
      delete next[parsed.key];
      break;
    case "default":
      delete next.defaults?.[parsed.field];
      break;
    case "persona":
      delete next.personas?.[parsed.name]?.[parsed.field];
      break;
  }
  return sanitizeSettings(next);
}

/** The text form of `key` in one settings file, or undefined when that file leaves it unset. */
export function getSetting(settings: EgmSettings, key: string, names: PersonaNames): string | undefined {
  const parsed = parseKey(key, names);
  let value: string | number | boolean | undefined;
  switch (parsed.kind) {
    case "artifactDirectory":
      value = settings.artifactDirectory;
      break;
    case "number":
      value = settings[parsed.key];
      break;
    case "default":
      value = settings.defaults?.[parsed.field];
      break;
    case "persona":
      value = settings.personas?.[parsed.name]?.[parsed.field];
      break;
  }
  if (value === undefined) return undefined;
  return typeof value === "boolean" ? (value ? "on" : "off") : String(value);
}

export type Scope = "global" | "project";

export interface SettingRow {
  key: string;
  /** Undefined when no file sets the key and it has no built-in value: the session decides. */
  value?: string;
  source: Scope | "default";
}

function builtInValue(key: string): string | undefined {
  if (key in NUMBER_SETTINGS) return String(NUMBER_SETTINGS[key as NumberSetting].fallback);
  return key.endsWith(".enabled") ? "on" : undefined;
}

/** One row per key with its effective value and the layer that set it. */
export function settingRows(global: EgmSettings, project: EgmSettings | undefined, names: PersonaNames): SettingRow[] {
  return settingKeys(names).map((key): SettingRow => {
    const projectValue = project ? getSetting(project, key, names) : undefined;
    if (projectValue !== undefined) return { key, value: projectValue, source: "project" };
    const globalValue = getSetting(global, key, names);
    if (globalValue !== undefined) return { key, value: globalValue, source: "global" };
    return { key, value: builtInValue(key), source: "default" };
  });
}
