// SPDX-License-Identifier: Apache-2.0

// Carries EGM settings into a skill run. The skills are shared with other harnesses and are not changed for Pi:
// the settings travel as lines added to the user's request. No Pi imports.

import { effectivePersona, NUMBER_SETTINGS, type ResolvedSettings } from "./config.ts";

// Pi ends a skill name at the first space, so only a space or the end of the text may follow it.
const SKILL_COMMAND = /^\/skill:(egm-[a-z-]+)( |$)/;
const ARTIFACT_DIRECTORY_LINE = /^EGM artifact directory:/im;

/** Lines for the settings that differ from what the skill does by default. */
export function settingsLines(
  skill: string,
  request: string,
  settings: ResolvedSettings,
  reviewers: readonly string[],
): string[] {
  const lines: string[] = [];
  // A directory the user typed in this request wins over the saved one.
  if (settings.artifactDirectory && !ARTIFACT_DIRECTORY_LINE.test(request)) {
    lines.push(`EGM artifact directory: ${settings.artifactDirectory}`);
  }
  const rounds = settings.reviewLoopMaxRounds;
  if (skill === "egm-review-loop" && rounds !== NUMBER_SETTINGS.reviewLoopMaxRounds.fallback) {
    lines.push(`EGM review-loop round cap: ${rounds}. Use it in place of the skill's default cap.`);
  }
  const disabled = reviewers.filter((name) => !effectivePersona(settings, name, true).enabled);
  if (disabled.length > 0) {
    lines.push(
      `EGM disabled reviewers: ${disabled.join(", ")}. Do not spawn them; record each as not run (disabled in EGM settings).`,
    );
  }
  return lines;
}

/** Returns the input with the settings lines added, or undefined when it is not an EGM skill command or nothing applies. */
export function augmentSkillInput(text: string, settings: ResolvedSettings, reviewers: readonly string[]): string | undefined {
  const match = SKILL_COMMAND.exec(text);
  if (!match) return undefined;
  const lines = settingsLines(match[1], text.slice(match[0].length), settings, reviewers);
  if (lines.length === 0) return undefined;
  const hasRequest = text.length > match[0].length;
  // With no request, the lines become the arguments and must follow the name after one space.
  return hasRequest ? `${text}\n\n${lines.join("\n")}` : `${text.trimEnd()} ${lines.join("\n")}`;
}
