// SPDX-License-Identifier: Apache-2.0

// The /egm settings screen. Every change is written to the active scope's file as it is made.

import { type ExtensionCommandContext, getSelectListTheme, getSettingsListTheme } from "@earendil-works/pi-coding-agent";
import {
  type Component,
  decodePrintableKey,
  Input,
  matchesKey,
  type SelectItem,
  SelectList,
  type SettingItem,
  SettingsList,
  truncateToWidth,
} from "@earendil-works/pi-tui";
import {
  type EgmSettings,
  getSetting,
  NUMBER_SETTINGS,
  type NumberSetting,
  type PersonaNames,
  readSettingsFile,
  type Scope,
  setSetting,
  THINKING_LEVELS,
  unsetSetting,
  writeSettingsFile,
} from "./config.ts";
import { displayValue, inheritedLabel, personaSummary, type ScopeFiles } from "./labels.ts";
import type { SettingsPaths } from "./store.ts";
import { TRUST_HINT } from "./trust.ts";

const TIMEOUT_CHOICES = ["5", "10", "20", "30", "45", "60", "90", "120", "0"];
const MAX_VISIBLE_MODELS = 12;
const RESET_ID = "reset";

export interface SettingsScreenOptions {
  names: PersonaNames;
  paths: SettingsPaths;
  files: ScopeFiles;
  /** Models to offer, as `provider/id`. */
  models: readonly string[];
}

type Done = (selectedValue?: string) => void;

function range(key: NumberSetting): string[] {
  const { min, max } = NUMBER_SETTINGS[key];
  return Array.from({ length: max - min + 1 }, (_unused, index) => String(min + index));
}

export async function openSettingsScreen(ctx: ExtensionCommandContext, options: SettingsScreenOptions): Promise<void> {
  const { names, paths } = options;
  const files: ScopeFiles = { ...options.files };

  await ctx.ui.custom<void>((tui, theme, _keybindings, done) => {
    let scope: Scope = "global";
    let openSubmenus = 0;
    let stale = false;
    let selectedId: string | undefined;
    // Shown text -> stored text for the cycling rows of the list being displayed. Absent means "unset".
    let storedValues = new Map<string, string>();
    let list: SettingsList;

    const scopeSettings = () => files[scope] ?? {};
    const inherited = (key: string) => inheritedLabel(files, scope, key, names);
    const shown = (key: string) => {
      const value = getSetting(scopeSettings(), key, names);
      return value === undefined ? inherited(key) : displayValue(key, value);
    };

    // Another Pi session may have saved since this screen read the file, so a change is applied to what is on disk.
    const onDisk = (): EgmSettings => {
      const file = readSettingsFile(paths[scope] as string);
      if (file.error) throw new Error(`${file.error}. Fix or delete the file first.`);
      return file.settings;
    };

    /** Returns false, after telling the user, when nothing was saved. */
    const save = (change: (current: EgmSettings) => EgmSettings): boolean => {
      try {
        const next = change(onDisk());
        writeSettingsFile(paths[scope] as string, next);
        files[scope] = next;
        stale = true;
        return true;
      } catch (error) {
        ctx.ui.notify((error as Error).message, "error");
        return false;
      }
    };

    const store = (key: string, value: string | undefined): boolean =>
      save((current) => (value === undefined ? unsetSetting(current, key, names) : setSetting(current, key, value, names)));

    // A list shows the new choice before it is saved; a failed save puts the saved one back.
    const storeCycled = (owner: SettingsList, key: string, value: string): void => {
      if (!store(key, storedValues.get(`${key}\n${value}`))) owner.updateValue(key, shown(key));
    };

    // Wraps a submenu so the screen knows one is open and leaves the list alone until it closes.
    const submenu = (build: (done: Done) => Component): SettingItem["submenu"] => {
      return (_currentValue, close) => {
        openSubmenus++;
        return build((selectedValue) => {
          openSubmenus--;
          close(selectedValue);
        });
      };
    };

    // `hint` is for children that print no key help of their own.
    const titled = (title: string, child: Component, hint?: string): Component => ({
      render: (width) => [
        truncateToWidth(theme.fg("accent", theme.bold(title)), width),
        "",
        ...child.render(width),
        ...(hint ? ["", truncateToWidth(theme.fg("dim", hint), width)] : []),
      ],
      invalidate: () => child.invalidate(),
      handleInput: (data) => child.handleInput?.(data),
    });

    const cycleRow = (key: string, label: string, description: string, choices: readonly string[]): SettingItem => {
      const unset = inherited(key);
      const current = getSetting(scopeSettings(), key, names);
      const stored = current !== undefined && !choices.includes(current) ? [...choices, current] : choices;
      for (const choice of stored) storedValues.set(`${key}\n${displayValue(key, choice)}`, choice);
      return {
        id: key,
        label,
        description,
        currentValue: shown(key),
        values: [unset, ...stored.map((choice) => displayValue(key, choice))],
      };
    };

    const modelMenu = (key: string, title: string, close: Done): Component => {
      const unset = inherited(key);
      const current = getSetting(scopeSettings(), key, names);
      const offered = current && !options.models.includes(current) ? [current, ...options.models] : options.models;
      const all: SelectItem[] = [
        { value: "", label: unset, description: "Do not set a model here" },
        ...offered.map((model) => ({ value: model, label: model })),
      ];
      let query = "";
      let picker: SelectList;
      const build = () => {
        const matches = all.filter((item) => item.label.toLowerCase().includes(query.toLowerCase()));
        picker = new SelectList(matches, Math.min(Math.max(matches.length, 1), MAX_VISIBLE_MODELS), getSelectListTheme());
        const index = matches.findIndex((item) => item.value === (current ?? ""));
        if (query === "" && index > 0) picker.setSelectedIndex(index);
        picker.onSelect = (item) => {
          close(store(key, item.value || undefined) ? item.value || unset : undefined);
        };
        picker.onCancel = () => close();
      };
      build();
      return {
        render: (width) => [
          truncateToWidth(theme.fg("accent", theme.bold(title)), width),
          truncateToWidth(theme.fg("dim", query ? `filter: ${query}` : "type to filter"), width),
          "",
          ...picker.render(width),
        ],
        invalidate: () => picker.invalidate(),
        handleInput: (data) => {
          const typed = decodePrintableKey(data) ?? (data.length === 1 && data >= " " && data !== "\x7f" ? data : undefined);
          if (matchesKey(data, "backspace")) {
            query = query.slice(0, -1);
            build();
          } else if (typed !== undefined) {
            query += typed;
            build();
          } else {
            picker.handleInput(data);
          }
        },
      };
    };

    const modelRow = (key: string, label: string, description: string): SettingItem => ({
      id: key,
      label,
      description,
      currentValue: shown(key),
      submenu: submenu((close) => modelMenu(key, label, close)),
    });

    const directoryMenu = (key: string, close: Done): Component => {
      const input = new Input({ prompt: "> ", placeholder: "leave empty for the working directory" });
      input.setValue(getSetting(scopeSettings(), key, names) ?? "");
      input.focused = true;
      input.onSubmit = (value) => {
        const directory = value.trim();
        close(store(key, directory || undefined) ? directory || inherited(key) : undefined);
      };
      input.onEscape = () => close();
      return titled("Artifact directory", input, "enter saves · escape cancels");
    };

    const personaMenu = (name: string, close: Done): Component => {
      const isReviewer = names.reviewers.includes(name);
      const items: SettingItem[] = [
        modelRow(`personas.${name}.model`, "Model", "Model this persona runs on"),
        cycleRow(`personas.${name}.thinking`, "Thinking", "Thinking level this persona runs with", THINKING_LEVELS),
      ];
      if (isReviewer) {
        items.unshift(
          cycleRow(`personas.${name}.enabled`, "Enabled", "A disabled reviewer is recorded as not run", ["on", "off"]),
        );
      }
      const personaList = new SettingsList(
        items,
        items.length,
        getSettingsListTheme(),
        (id, value) => {
          if (!id.endsWith(".model")) storeCycled(personaList, id, value);
        },
        () => close(personaSummary(files, name, isReviewer)),
      );
      return titled(name, personaList);
    };

    const resetMenu = (close: Done): Component => {
      const picker = new SelectList(
        [
          { value: "cancel", label: "Cancel" },
          { value: RESET_ID, label: `Clear ${scope} settings` },
        ],
        2,
        getSelectListTheme(),
      );
      picker.onSelect = (item) => {
        if (item.value === RESET_ID) save(() => ({}));
        close("");
      };
      picker.onCancel = () => close();
      return titled(`Reset ${scope} settings`, picker, "enter selects · escape cancels");
    };

    const buildList = (): void => {
      storedValues = new Map();
      const items: SettingItem[] = [
        {
          id: "artifactDirectory",
          label: "Artifact directory",
          description: "Where skills write briefs, drafts and reports",
          currentValue: shown("artifactDirectory"),
          submenu: submenu((close) => directoryMenu("artifactDirectory", close)),
        },
        cycleRow("maxParallel", "Max parallel personas", "Personas one Pi process runs at the same time", range("maxParallel")),
        cycleRow("timeoutMinutes", "Persona timeout", "A persona still running after this long is stopped", TIMEOUT_CHOICES),
        cycleRow("reviewLoopMaxRounds", "Review-loop round cap", "Rounds egm-review-loop runs before it stops", range("reviewLoopMaxRounds")),
        modelRow("defaults.model", "Default model", "Model for personas that set none"),
        cycleRow("defaults.thinking", "Default thinking", "Thinking level for personas that set none", THINKING_LEVELS),
        ...names.all.map(
          (name): SettingItem => ({
            id: `persona:${name}`,
            label: name,
            description: "Model, thinking level and on/off switch of this persona",
            currentValue: personaSummary(files, name, names.reviewers.includes(name)),
            submenu: submenu((close) => personaMenu(name, close)),
          }),
        ),
        {
          id: RESET_ID,
          label: `Reset ${scope} settings`,
          description: "Clear everything this scope sets",
          currentValue: "",
          submenu: submenu(resetMenu),
        },
      ];
      list = new SettingsList(
        items,
        Math.min(items.length, 18),
        getSettingsListTheme(),
        (id, value) => {
          selectedId = id;
          // Rows with a submenu store their own value before it closes.
          if (id in NUMBER_SETTINGS || id === "defaults.thinking") storeCycled(list, id, value);
        },
        () => done(),
      );
      if (selectedId) list.selectItem(selectedId);
      stale = false;
    };
    buildList();

    return {
      get capturesViewportInput() {
        return list.capturesViewportInput;
      },
      render(width: number) {
        const other = scope === "global" ? "project" : "global";
        const scopeHint = paths.project ? `tab edits the ${other} scope` : "the project scope needs a trusted project: run /trust";
        const header = [
          theme.fg("accent", theme.bold("EGM settings")) + theme.fg("muted", ` · ${scope} scope`),
          theme.fg("dim", String(paths[scope])),
          "",
        ];
        const footer = [theme.fg("dim", `  ${scopeHint}`)];
        const body = list.render(width);
        return openSubmenus > 0 ? body : [...header, ...body, ...footer].map((line) => truncateToWidth(line, width));
      },
      invalidate() {
        list.invalidate();
      },
      handleInput(data: string) {
        if (openSubmenus === 0 && matchesKey(data, "tab")) {
          if (paths.project) {
            scope = scope === "global" ? "project" : "global";
            files[scope] ??= {};
            buildList();
          } else {
            ctx.ui.notify(`Project settings need a trusted project. ${TRUST_HINT}.`, "warning");
          }
        } else {
          list.handleInput(data);
          // Labels of other rows depend on what just changed; rebuild once no submenu is using the list.
          if (stale && openSubmenus === 0) buildList();
        }
        tui.requestRender();
      },
    };
  });
}
