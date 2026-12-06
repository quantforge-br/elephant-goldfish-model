// SPDX-License-Identifier: Apache-2.0

// The egm_subagent tool: Pi's subagent tool for EGM skills.

import {
  DEFAULT_MAX_BYTES,
  DEFAULT_MAX_LINES,
  type ExtensionAPI,
  formatSize,
  getAgentDir,
  truncateHead,
} from "@earendil-works/pi-coding-agent";
import { Text } from "@earendil-works/pi-tui";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Type } from "typebox";
import { effectivePersona, SETTINGS_ENV } from "./config.ts";
import { loadPersonas, type Persona, SUBAGENT_TOOL } from "./personas.ts";
import {
  buildChildArgs,
  currentDepth,
  DEPTH_ENV,
  MAX_DEPTH,
  piInvocation,
  runChild,
  type RunStatus,
  Semaphore,
} from "./runner.ts";
import { loadSettings } from "./store.ts";

const MAX_TASKS = 16;

const taskSchema = Type.Object({
  agent: Type.String({ description: "Persona name from agents/*.md frontmatter, for example egm-zoom-out" }),
  task: Type.String({ description: "Complete instructions for the persona. It sees nothing else of this conversation." }),
});

const parameters = Type.Object({
  agent: Type.Optional(Type.String({ description: "Persona name for a single run, for example egm-zoom-out" })),
  task: Type.Optional(Type.String({ description: "Instructions for the single run. Requires agent." })),
  tasks: Type.Optional(
    Type.Array(taskSchema, { description: `Parallel runs, at most ${MAX_TASKS}. Use instead of agent and task.` }),
  ),
});

interface RunSummary {
  agent: string;
  status: RunStatus | "running" | "queued" | "disabled";
  model?: string;
  turns: number;
  durationMs: number;
  error?: string;
}

interface SubagentDetails {
  runs: RunSummary[];
}

interface RunReport {
  summary: RunSummary;
  text: string;
}

export interface ToolDependencies {
  /** Root of the EGM checkout: the directory holding agents/, skills/ and resources/. */
  bundleRoot: string;
  /** This extension's entry file. */
  extensionEntry: string;
}

type UsageRecord = Parameters<ExtensionAPI["appendUsage"]>[0];

function formatDuration(ms: number): string {
  const seconds = Math.round(ms / 1000);
  return seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m${String(seconds % 60).padStart(2, "0")}s`;
}

function describeRun(run: RunSummary): string {
  const parts = [run.agent, run.status];
  if (run.model) parts.push(run.model);
  if (run.turns > 0) parts.push(`${run.turns} turn${run.turns === 1 ? "" : "s"}`);
  if (run.durationMs > 0) parts.push(formatDuration(run.durationMs));
  return parts.join(" · ");
}

function limitOutput(output: string): string {
  const truncation = truncateHead(output, { maxLines: DEFAULT_MAX_LINES, maxBytes: DEFAULT_MAX_BYTES });
  if (!truncation.truncated) return output;
  const fullOutputPath = join(mkdtempSync(join(tmpdir(), "egm-subagent-")), "output.md");
  writeFileSync(fullOutputPath, output);
  return (
    `${truncation.content}\n\n[Output truncated: ${truncation.outputLines} of ${truncation.totalLines} lines ` +
    `(${formatSize(truncation.outputBytes)} of ${formatSize(truncation.totalBytes)}). ` +
    `Full output saved to: ${fullOutputPath}]`
  );
}

export function registerSubagentTool(pi: ExtensionAPI, deps: ToolDependencies): void {
  const agentsDir = join(deps.bundleRoot, "agents");
  const semaphore = new Semaphore(1);

  pi.registerTool<typeof parameters, SubagentDetails>({
    name: SUBAGENT_TOOL,
    label: "EGM subagent",
    description:
      "Run EGM personas (the reviewers, egm-synthesizer, egm-bootstrap-orchestrator) defined in the EGM agents/ folder. " +
      "Each run is a new Pi process with no conversation history, no AGENTS.md or CLAUDE.md, and no user extensions " +
      "or skills. Reviewers can only read files. Pass agent and task for one run, or tasks for parallel runs. " +
      `Output is limited to ${DEFAULT_MAX_LINES} lines or ${formatSize(DEFAULT_MAX_BYTES)}.`,
    promptSnippet: "Run EGM reviewer and orchestrator personas in fresh, isolated Pi processes",
    promptGuidelines: [
      `Use ${SUBAGENT_TOOL} whenever an EGM skill (egm-*) tells you to spawn a subagent, reviewer, Goldfish or persona: ` +
        "it is this harness's subagent tool, and every persona in agents/*.md is registered under its frontmatter name.",
      `A persona started by ${SUBAGENT_TOOL} sees none of this conversation, so its task must carry the mode, ` +
        "the absolute paths of the files to read, and the report format; send independent personas together in tasks.",
    ],
    parameters,

    async execute(_toolCallId, params, signal, onUpdate, ctx) {
      const single = params.agent !== undefined || params.task !== undefined;
      if (single === (params.tasks !== undefined)) throw new Error("Pass either agent and task, or tasks.");
      if (single && (!params.agent || !params.task)) throw new Error("A single run needs both agent and task.");
      const items = params.tasks ?? [{ agent: params.agent as string, task: params.task as string }];
      if (items.length === 0) throw new Error("tasks is empty.");
      if (items.length > MAX_TASKS) throw new Error(`At most ${MAX_TASKS} tasks per call; split the rest into another call.`);

      const depth = currentDepth();
      if (depth >= MAX_DEPTH) {
        throw new Error(`EGM subagents nest at most ${MAX_DEPTH} levels. Do this work directly instead of delegating.`);
      }

      const personas = new Map(loadPersonas(agentsDir).map((persona) => [persona.name, persona]));
      const unknown = items.map((item) => item.agent).filter((name) => !personas.has(name));
      if (unknown.length > 0) {
        throw new Error(`Unknown persona: ${unknown.join(", ")}. Available: ${[...personas.keys()].join(", ")}.`);
      }

      const { settings } = loadSettings(ctx);
      semaphore.setLimit(settings.maxParallel);
      const sessionModel = ctx.model ? `${ctx.model.provider}/${ctx.model.id}` : undefined;
      const sessionThinking = pi.getThinkingLevel();
      const childEnv = {
        ...process.env,
        [DEPTH_ENV]: String(depth + 1),
        [SETTINGS_ENV]: JSON.stringify(settings),
      };

      const summaries: RunSummary[] = items.map((item) => ({ agent: item.agent, status: "queued", turns: 0, durationMs: 0 }));
      const emitUpdate = () => {
        onUpdate?.({
          content: [{ type: "text", text: summaries.map(describeRun).join("\n") }],
          details: { runs: summaries.map((summary) => ({ ...summary })) },
        });
      };

      const runOne = async (index: number): Promise<RunReport> => {
        const summary = summaries[index];
        const persona = personas.get(items[index].agent) as Persona;
        const choice = effectivePersona(settings, persona.name, persona.kind === "reviewer");
        if (!choice.enabled) {
          summary.status = "disabled";
          emitUpdate();
          return {
            summary,
            text: `Reviewer ${persona.name} is disabled in EGM settings. Record it as not run (disabled by user configuration).`,
          };
        }

        summary.model = choice.model ?? sessionModel;
        const scratchDir = mkdtempSync(join(tmpdir(), "egm-persona-"));
        try {
          if (signal?.aborted) {
            summary.status = "aborted";
            return { summary, text: "Aborted before it started." };
          }
          const promptFile = join(scratchDir, "persona.md");
          writeFileSync(promptFile, persona.systemPrompt, { encoding: "utf8", mode: 0o600 });
          const invocation = piInvocation(
            buildChildArgs({
              persona,
              task: items[index].task,
              bundleRoot: deps.bundleRoot,
              promptFile,
              extensionEntry: deps.extensionEntry,
              agentDir: getAgentDir(),
              childDepth: depth + 1,
              model: summary.model,
              thinking: choice.thinking ?? sessionThinking,
            }),
          );

          const startedAt = Date.now();
          summary.status = "running";
          emitUpdate();
          const outcome = await runChild({
            ...invocation,
            cwd: ctx.cwd,
            env: childEnv,
            timeoutMs: settings.timeoutMinutes * 60_000,
            signal,
            onProgress: (collector) => {
              if (collector.turns === summary.turns) return;
              summary.turns = collector.turns;
              summary.durationMs = Date.now() - startedAt;
              emitUpdate();
            },
          });

          const { collector } = outcome;
          summary.status = outcome.status;
          summary.turns = collector.turns;
          summary.durationMs = Date.now() - startedAt;
          summary.model = collector.model && collector.provider ? `${collector.provider}/${collector.model}` : summary.model;
          if (collector.usage && collector.provider && collector.model) {
            pi.appendUsage({
              kind: "subagent",
              provider: collector.provider,
              model: collector.model,
              usage: collector.usage as unknown as UsageRecord["usage"],
              note: persona.name,
            });
          }
          emitUpdate();

          if (outcome.status === "completed") {
            return { summary, text: collector.finalText || "(the persona returned no text)" };
          }
          summary.error = outcome.errorMessage;
          const stderrTail = outcome.stderr.trim().split("\n").slice(-10).join("\n");
          const partial = collector.finalText ? `\n\nPartial output:\n${collector.finalText}` : "";
          return {
            summary,
            text: `${persona.name} did not finish: ${outcome.errorMessage ?? outcome.status}.${stderrTail ? `\n${stderrTail}` : ""}${partial}`,
          };
        } finally {
          rmSync(scratchDir, { recursive: true, force: true });
        }
      };

      emitUpdate();
      const reports = await Promise.all(items.map((_item, index) => semaphore.run(() => runOne(index))));

      const failed = reports.filter((report) => report.summary.status !== "completed" && report.summary.status !== "disabled");
      const output =
        reports.length === 1
          ? reports[0].text
          : reports.map((report) => `## ${report.summary.agent} (${report.summary.status})\n\n${report.text}`).join("\n\n");
      return {
        content: [{ type: "text", text: limitOutput(output) }],
        details: { runs: reports.map((report) => report.summary) },
        isError: failed.length > 0 ? true : undefined,
      };
    },

    renderCall(args, theme, context) {
      const text = (context.lastComponent as Text | undefined) ?? new Text("", 0, 0);
      const names = args.tasks?.map((item) => item?.agent ?? "").filter(Boolean) ?? (args.agent ? [args.agent] : []);
      text.setText(theme.fg("toolTitle", theme.bold(`${SUBAGENT_TOOL} `)) + theme.fg("muted", names.join(", ")));
      return text;
    },

    renderResult(result, { expanded }, theme) {
      const lines = (result.details?.runs ?? []).map((run) => {
        const color = run.status === "completed" ? "success" : run.status === "running" || run.status === "queued" ? "warning" : "error";
        return theme.fg(run.status === "disabled" ? "muted" : color, describeRun(run));
      });
      if (expanded) {
        for (const block of result.content) if (block.type === "text") lines.push("", block.text);
      }
      return new Text(lines.join("\n"), 0, 0);
    },
  });
}
