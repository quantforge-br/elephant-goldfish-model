// SPDX-License-Identifier: Apache-2.0

// The /egm command. Alone it opens the settings screen in the TUI. Its subcommands work in every Pi mode, so
// settings can be scripted and tested without a terminal.

import type { ExtensionAPI, ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { join } from "node:path";
import { completeCommand, type EgmCommand, formatRows, parseCommand } from "./cli.ts";
import {
  type PersonaNames,
  readSettingsFile,
  type Scope,
  setSetting,
  settingKeys,
  settingRows,
  unsetSetting,
  writeSettingsFile,
} from "./config.ts";
import { loadPersonas, reviewerNames } from "./personas.ts";
import { openSettingsScreen } from "./settings-ui.ts";
import { settingsPaths } from "./store.ts";
import { TRUST_HINT } from "./trust.ts";

export interface CommandDependencies {
  /** Root of the EGM checkout: the directory holding agents/, skills/ and resources/. */
  bundleRoot: string;
}

type Level = "info" | "warning" | "error";

function report(ctx: ExtensionCommandContext, message: string, level: Level = "info"): void {
  // Without a UI, stdout belongs to Pi; stderr is the only channel left.
  if (ctx.hasUI) ctx.ui.notify(message, level);
  else console.error(message);
}

export function personaNames(bundleRoot: string): PersonaNames {
  const personas = loadPersonas(join(bundleRoot, "agents"));
  return { all: personas.map((persona) => persona.name), reviewers: reviewerNames(personas) };
}

async function openSettings(ctx: ExtensionCommandContext, names: PersonaNames): Promise<void> {
  const paths = settingsPaths(ctx);
  const global = readSettingsFile(paths.global);
  const project = paths.project ? readSettingsFile(paths.project) : undefined;
  const broken = [global, project].flatMap((file) => (file?.error ? [file.error] : []));
  if (broken.length > 0) {
    // The screen writes on every change, which would replace a file the user may want to repair by hand.
    report(ctx, `${broken.join("\n")}\nFix or delete the file first.`, "error");
    return;
  }
  const scoped = ctx.scopedModels.map((entry) => entry.model);
  const models = (scoped.length > 0 ? scoped : ctx.modelRegistry.getAvailable()).map((model) => `${model.provider}/${model.id}`);
  await openSettingsScreen(ctx, {
    names,
    paths,
    files: { global: global.settings, project: project?.settings },
    models: [...new Set(models)].sort(),
  });
}

function showSettings(ctx: ExtensionCommandContext, names: PersonaNames): void {
  const paths = settingsPaths(ctx);
  const global = readSettingsFile(paths.global);
  const project = paths.project ? readSettingsFile(paths.project) : undefined;
  const lines = [
    "EGM settings",
    ...formatRows(settingRows(global.settings, project?.settings, names)),
    "",
    `global   ${paths.global}`,
    `project  ${paths.project ?? `(not read: this project is not trusted. ${TRUST_HINT}.)`}`,
  ];
  report(ctx, lines.join("\n"));
  for (const file of [global, project]) if (file?.error) report(ctx, file.error, "warning");
}

function changeSettings(
  ctx: ExtensionCommandContext,
  command: Exclude<EgmCommand, { action: "open" | "show" }>,
  names: PersonaNames,
): void {
  const scope: Scope = command.scope;
  const path = settingsPaths(ctx)[scope];
  if (!path) {
    report(ctx, `Project settings need a trusted project. ${TRUST_HINT}, or drop --project.`, "error");
    return;
  }
  const file = readSettingsFile(path);
  if (file.error) {
    // Writing now would replace a file the user may want to repair by hand.
    report(ctx, `${file.error}. Fix or delete the file first.`, "error");
    return;
  }

  if (command.action === "reset") {
    writeSettingsFile(path, {});
    report(ctx, `Cleared the ${scope} EGM settings (${path}).`);
    return;
  }
  if (command.action === "unset") {
    writeSettingsFile(path, unsetSetting(file.settings, command.key, names));
    report(ctx, `Cleared ${command.key} in the ${scope} EGM settings.`);
    return;
  }

  writeSettingsFile(path, setSetting(file.settings, command.key, command.value, names));
  report(ctx, `Set ${command.key} to ${command.value} in the ${scope} EGM settings.`);
  if (command.key.endsWith(".model")) {
    const separator = command.value.indexOf("/");
    const model = ctx.modelRegistry.find(command.value.slice(0, separator), command.value.slice(separator + 1));
    if (!model) report(ctx, `${command.value} is not in this Pi's model list. It was saved as typed.`, "warning");
  }
}

export function registerSettingsCommand(pi: ExtensionAPI, deps: CommandDependencies): void {
  pi.registerCommand("egm", {
    description: "Show or change EGM settings: reviewer models, artifact directory, limits",
    getArgumentCompletions: (prefix) => completeCommand(prefix, settingKeys(personaNames(deps.bundleRoot))),
    handler: async (args, ctx) => {
      try {
        const command = parseCommand(args);
        const names = personaNames(deps.bundleRoot);
        if (command.action === "open" && ctx.mode === "tui") await openSettings(ctx, names);
        else if (command.action === "open" || command.action === "show") showSettings(ctx, names);
        else changeSettings(ctx, command, names);
      } catch (error) {
        report(ctx, (error as Error).message, "error");
      }
    },
  });
}
