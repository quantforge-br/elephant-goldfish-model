// SPDX-License-Identifier: Apache-2.0

// When EGM uses a project's settings file. Pi asks for a trust decision only when a project holds a resource
// that Pi gates itself, and egm.json is not one of them: a project with nothing else in its Pi folder is reported
// as trusted without anyone deciding. A checkout could then turn reviewers off or pick their models unasked, so
// EGM wants a decision that someone made.

export interface TrustFacts {
  /** What Pi reports for the project. */
  trusted: boolean;
  /** Pi was started with -a or --approve. */
  approvedForProcess: boolean;
  /** The project holds a resource Pi gates, so `trusted` is the outcome of a real decision. */
  hasGatedResources: () => boolean;
  /** The decision saved for the project or a parent folder; null when there is none. */
  savedDecision: () => boolean | null;
  /** Pi's defaultProjectTrust setting. */
  defaultTrust: () => string;
}

export function projectSettingsAllowed(facts: TrustFacts): boolean {
  if (!facts.trusted) return false;
  return facts.approvedForProcess || facts.hasGatedResources() || facts.savedDecision() === true || facts.defaultTrust() === "always";
}

export const TRUST_HINT = "Run /trust to trust this project";
