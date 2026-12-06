// SPDX-License-Identifier: Apache-2.0

// Pi extension for the Elephant-Goldfish Model. See docs/pi.md.

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { registerSettingsCommand } from "./command.ts";
import { currentDepth } from "./runner.ts";
import { registerSubagentTool } from "./tool.ts";

const extensionEntry = fileURLToPath(import.meta.url);
const bundleRoot = resolve(dirname(extensionEntry), "../../..");

export default function (pi: ExtensionAPI) {
  registerSubagentTool(pi, { bundleRoot, extensionEntry });
  // A persona process only delegates; it takes its settings from the session that started it.
  if (currentDepth() > 0) return;
  registerSettingsCommand(pi, { bundleRoot });
}
