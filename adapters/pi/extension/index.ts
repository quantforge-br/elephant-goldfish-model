// SPDX-License-Identifier: Apache-2.0

// Pi extension for the Elephant-Goldfish Model. See docs/pi.md.

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { personaNames, registerSettingsCommand } from "./command.ts";
import { augmentSkillInput } from "./prompt.ts";
import { currentDepth } from "./runner.ts";
import { loadSettings } from "./store.ts";
import { registerSubagentTool } from "./tool.ts";

const extensionEntry = fileURLToPath(import.meta.url);
const bundleRoot = resolve(dirname(extensionEntry), "../../..");

export default function (pi: ExtensionAPI) {
  registerSubagentTool(pi, { bundleRoot, extensionEntry });
  // A persona process only delegates; it takes its settings from the session that started it.
  if (currentDepth() > 0) return;
  registerSettingsCommand(pi, { bundleRoot });

  // The skills are not changed for Pi, so the saved settings reach them as lines added to the request.
  pi.on("input", (event, ctx) => {
    if (event.source === "extension") return { action: "continue" };
    const text = augmentSkillInput(event.text, loadSettings(ctx).settings, personaNames(bundleRoot).reviewers);
    return text === undefined ? { action: "continue" } : { action: "transform", text };
  });
}
