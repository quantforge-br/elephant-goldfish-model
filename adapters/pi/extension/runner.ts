// SPDX-License-Identifier: Apache-2.0

// Runs one persona in a new Pi process. ISOLATION_FLAGS and the replaced system prompt are what make a reviewer a
// Goldfish: the process gets no parent turns, no instruction files, and none of the user's extensions, skills,
// templates or system prompt.

import { execFile, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { basename } from "node:path";
import { DELEGATION_GUIDELINES, type Persona, SUBAGENT_TOOL, toolsFor } from "./personas.ts";

export const DEPTH_ENV = "EGM_PI_DEPTH";
/** egm-bootstrap nests sub-orchestrators at most this deep. */
export const MAX_DEPTH = 3;

export const ISOLATION_FLAGS: readonly string[] = [
  "--no-session", // no parent conversation
  "-ne", // no discovered, configured or built-in extensions (so no MCP tools either)
  "-ns", // no skills
  "-np", // no prompt templates
  "-nc", // no AGENTS.md or CLAUDE.md
  "-na", // no project-local configuration
  "--offline", // no package installs, update checks or downloads while the persona starts
];

const KILL_GRACE_MS = 5000;
const PROCESS_LIST_TIMEOUT_MS = 2000;
/** How long output may keep arriving after Pi has exited. */
const STDIO_DRAIN_MS = 1000;

type PersonaProcess = ReturnType<typeof spawn>;
const RUNNING_KEY = Symbol.for("egm.pi.runningPersonas");

/**
 * Personas this process started that have not exited. A persona left behind keeps calling its model, so they are
 * stopped when this process exits. An orchestrator persona runs the same hook, which is how stopping it stops the
 * personas it started. The set lives on globalThis so a reloaded extension adds no second hook.
 */
function runningPersonas(): Set<PersonaProcess> {
  const store = globalThis as { [RUNNING_KEY]?: Set<PersonaProcess> };
  let running = store[RUNNING_KEY];
  if (!running) {
    const started = new Set<PersonaProcess>();
    process.on("exit", () => {
      for (const proc of started) proc.kill("SIGTERM");
    });
    store[RUNNING_KEY] = running = started;
  }
  return running;
}

/** The processes below `root` in a listing with one "pid ppid" pair per line. */
export function descendantPids(root: number, listing: string): number[] {
  const children = new Map<number, number[]>();
  for (const line of listing.split("\n")) {
    const match = /^\s*(\d+)\s+(\d+)\s*$/.exec(line);
    if (!match) continue;
    const parent = Number(match[2]);
    children.set(parent, [...(children.get(parent) ?? []), Number(match[1])]);
  }
  const seen = new Set([root]);
  const found: number[] = [];
  for (let next = 0, queue = [root]; next < queue.length; next++) {
    for (const pid of children.get(queue[next]) ?? []) {
      if (seen.has(pid)) continue;
      seen.add(pid);
      found.push(pid);
      queue.push(pid);
    }
  }
  return found;
}

/**
 * Kills a persona that ignored SIGTERM, and every process below it. A killed persona never runs its exit hook, so
 * the personas it started would keep calling their models. Where `ps` is missing, only the persona is killed.
 */
export function killTree(proc: PersonaProcess): void {
  const root = proc.pid;
  if (root === undefined) return;
  // The listing comes first: once the persona is dead, its children no longer name it as their parent.
  execFile("ps", ["-A", "-o", "pid=,ppid="], { timeout: PROCESS_LIST_TIMEOUT_MS }, (_error, listing) => {
    proc.kill("SIGKILL");
    for (const pid of descendantPids(root, String(listing ?? ""))) {
      try {
        process.kill(pid, "SIGKILL");
      } catch {
        // It exited on its own.
      }
    }
  });
}

export function currentDepth(env: NodeJS.ProcessEnv = process.env): number {
  const depth = Number.parseInt(env[DEPTH_ENV] ?? "0", 10);
  return Number.isInteger(depth) && depth > 0 ? depth : 0;
}

/** Tools for a persona that will run at `childDepth`. At the depth limit an orchestrator loses delegation. */
export function childTools(persona: Persona, childDepth: number): string[] {
  const tools = toolsFor(persona.kind);
  return childDepth >= MAX_DEPTH ? tools.filter((tool) => tool !== SUBAGENT_TOOL) : tools;
}

export function buildTaskPrompt(bundleRoot: string, task: string): string {
  return (
    `EGM bundle root: ${bundleRoot}. ` +
    "Resolve agents/, resources/, and docs/ against this root. " +
    "Resolve user files and outputs against the project working directory.\n\n" +
    `Task: ${task}`
  );
}

/**
 * The text that takes the place of Pi's system prompt. Naming one keeps Pi from using a SYSTEM.md in the agent
 * directory, and it drops Pi's tool guidelines, so a persona that delegates gets the delegation ones here.
 */
export function buildBasePrompt(tools: readonly string[]): string {
  const lines = ["You are one Elephant-Goldfish Model persona running in a fresh process. Your role and instructions follow."];
  if (tools.includes(SUBAGENT_TOOL)) lines.push(...DELEGATION_GUIDELINES);
  return lines.join("\n");
}

export interface ChildSpec {
  persona: Persona;
  task: string;
  bundleRoot: string;
  /** File holding the persona text, passed to --append-system-prompt. */
  promptFile: string;
  /** This extension's entry file, loaded in children that may delegate. */
  extensionEntry: string;
  agentDir: string;
  childDepth: number;
  model?: string;
  thinking?: string;
}

export function buildChildArgs(spec: ChildSpec): string[] {
  const tools = childTools(spec.persona, spec.childDepth);
  const args = ["--mode", "json", "-p", ...ISOLATION_FLAGS, "--agent-dir", spec.agentDir];
  if (tools.includes(SUBAGENT_TOOL)) args.push("-e", spec.extensionEntry);
  args.push("--tools", tools.join(","));
  if (spec.model) args.push("--model", spec.model);
  if (spec.thinking) args.push("--thinking", spec.thinking);
  // Naming both prompts also keeps Pi from adding an APPEND_SYSTEM.md of the agent directory.
  args.push("--system-prompt", buildBasePrompt(tools), "--append-system-prompt", spec.promptFile);
  args.push(buildTaskPrompt(spec.bundleRoot, spec.task));
  return args;
}

function addNumbers(target: Record<string, unknown>, source: Record<string, unknown>): void {
  for (const [key, value] of Object.entries(source)) {
    if (typeof value === "number") {
      target[key] = (typeof target[key] === "number" ? (target[key] as number) : 0) + value;
    } else if (typeof value === "object" && value !== null) {
      if (typeof target[key] !== "object" || target[key] === null) target[key] = {};
      addNumbers(target[key] as Record<string, unknown>, value as Record<string, unknown>);
    }
  }
}

/** Usage that the persona recorded for a persona it started. */
export interface NestedUsage {
  provider: string;
  model: string;
  usage: Record<string, unknown>;
  note?: string;
}

/** Reads the JSONL event stream of `pi --mode json` and keeps what the caller reports. */
export class JsonlCollector {
  turns = 0;
  /** Text of the last assistant message that had any. */
  finalText = "";
  /** Text of the last assistant message, empty when it had none. */
  lastText = "";
  provider: string | undefined;
  model: string | undefined;
  stopReason: string | undefined;
  errorMessage: string | undefined;
  /** Sum of every assistant message's usage; undefined until one arrives. */
  usage: Record<string, unknown> | undefined;
  /** One entry per persona run below this one, however deep. Not part of `usage`. */
  nestedUsage: NestedUsage[] = [];
  private buffer = "";

  push(chunk: string): void {
    const lines = chunk.split("\n");
    lines[0] = this.buffer + lines[0];
    this.buffer = lines.pop() ?? "";
    for (const line of lines) this.processLine(line);
  }

  end(): void {
    const rest = this.buffer;
    this.buffer = "";
    this.processLine(rest);
  }

  private processLine(line: string): void {
    if (!line.trim()) return;
    let event: { type?: unknown; message?: Record<string, unknown>; entry?: Record<string, unknown> } | null;
    try {
      event = JSON.parse(line);
    } catch {
      return;
    }
    if (typeof event !== "object" || event === null) return;
    if (event.type === "entry_appended") {
      // An orchestrator persona records the usage of the personas it starts as session entries.
      const entry = event.entry;
      if (typeof entry !== "object" || entry === null || entry.type !== "usage") return;
      if (typeof entry.provider !== "string" || typeof entry.model !== "string") return;
      if (typeof entry.usage !== "object" || entry.usage === null) return;
      this.nestedUsage.push({
        provider: entry.provider,
        model: entry.model,
        usage: entry.usage as Record<string, unknown>,
        note: typeof entry.note === "string" ? entry.note : undefined,
      });
      return;
    }
    const message = event.message;
    if (event.type !== "message_end" || typeof message !== "object" || message === null || message.role !== "assistant") return;

    this.turns++;
    if (typeof message.provider === "string") this.provider = message.provider;
    if (typeof message.model === "string") this.model = message.model;
    this.stopReason = typeof message.stopReason === "string" ? message.stopReason : undefined;
    this.errorMessage = typeof message.errorMessage === "string" ? message.errorMessage : undefined;
    if (typeof message.usage === "object" && message.usage !== null) {
      this.usage ??= {};
      addNumbers(this.usage, message.usage as Record<string, unknown>);
    }
    const blocks = Array.isArray(message.content) ? message.content : [];
    const text = blocks
      .flatMap((block) => (block?.type === "text" && typeof block.text === "string" ? [block.text] : []))
      .join("\n")
      .trim();
    this.lastText = text;
    if (text) this.finalText = text;
  }
}

/** Why a run that Pi ended with exit code 0 still has no usable report, or undefined when it has one. */
export function incompleteReason(collector: JsonlCollector): string | undefined {
  if (collector.turns === 0) return "Pi produced no assistant message";
  if (collector.stopReason === "error") return collector.errorMessage ?? "The model request failed";
  if (collector.stopReason === "length") return "The model reached its output limit, so the report is incomplete";
  if (collector.stopReason !== "stop") return `The run ended before the persona finished (${collector.stopReason ?? "no stop reason"})`;
  return collector.lastText ? undefined : "The persona ended without a report";
}

/** Runs at most `limit` tasks at once; the rest wait in order. */
export class Semaphore {
  private active = 0;
  private readonly waiting: Array<() => void> = [];
  private limit: number;

  constructor(limit: number) {
    this.limit = Math.max(1, limit);
  }

  setLimit(limit: number): void {
    this.limit = Math.max(1, limit);
    this.drain();
  }

  async run<T>(task: () => Promise<T>): Promise<T> {
    if (this.active >= this.limit) await new Promise<void>((resolve) => this.waiting.push(resolve));
    else this.active++;
    try {
      return await task();
    } finally {
      this.active--;
      this.drain();
    }
  }

  private drain(): void {
    while (this.active < this.limit && this.waiting.length > 0) {
      this.active++;
      this.waiting.shift()?.();
    }
  }
}

/** How to start another Pi like the one that is running. */
export function piInvocation(args: string[]): { command: string; args: string[] } {
  const script = process.argv[1];
  // A Bun-compiled pi reports a virtual entry script; it is its own executable.
  const isBunVirtualScript =
    script !== undefined && (script.startsWith("/$bunfs/root/") || /^[A-Za-z]:[\\/]~BUN[\\/]root[\\/]/.test(script));
  if (script && !isBunVirtualScript && existsSync(script)) return { command: process.execPath, args: [script, ...args] };
  const isGenericRuntime = /^(node|bun)(\.exe)?$/.test(basename(process.execPath).toLowerCase());
  return isGenericRuntime ? { command: "pi", args } : { command: process.execPath, args };
}

export type RunStatus = "completed" | "failed" | "aborted" | "timeout";

export interface RunOptions {
  command: string;
  args: string[];
  cwd: string;
  env: NodeJS.ProcessEnv;
  /** 0 means no limit. */
  timeoutMs: number;
  signal?: AbortSignal;
  onProgress?: (collector: JsonlCollector) => void;
}

export interface RunOutcome {
  status: RunStatus;
  exitCode: number | null;
  stderr: string;
  collector: JsonlCollector;
  errorMessage?: string;
}

export function runChild(options: RunOptions): Promise<RunOutcome> {
  const collector = new JsonlCollector();
  return new Promise<RunOutcome>((resolve) => {
    let stderr = "";
    let stopped: "aborted" | "timeout" | undefined;
    let settled = false;
    let killTimer: ReturnType<typeof setTimeout> | undefined;
    let timeoutTimer: ReturnType<typeof setTimeout> | undefined;
    let drainTimer: ReturnType<typeof setTimeout> | undefined;
    const running = runningPersonas();

    const finish = (outcome: Omit<RunOutcome, "stderr" | "collector">) => {
      if (settled) return;
      settled = true;
      clearTimeout(killTimer);
      clearTimeout(timeoutTimer);
      clearTimeout(drainTimer);
      options.signal?.removeEventListener("abort", onAbort);
      resolve({ ...outcome, stderr, collector });
    };

    let proc: ReturnType<typeof spawn>;
    try {
      proc = spawn(options.command, options.args, {
        cwd: options.cwd,
        env: options.env,
        shell: false,
        // Print mode waits for piped stdin to end, so the child gets none.
        stdio: ["ignore", "pipe", "pipe"],
      });
    } catch (error) {
      finish({ status: "failed", exitCode: null, errorMessage: `Could not start Pi: ${(error as Error).message}` });
      return;
    }
    running.add(proc);

    const stop = (reason: "aborted" | "timeout") => {
      if (settled || stopped || proc.exitCode !== null || proc.signalCode !== null) return;
      stopped = reason;
      proc.kill("SIGTERM");
      killTimer = setTimeout(() => killTree(proc), KILL_GRACE_MS);
    };
    const onAbort = () => stop("aborted");

    // Decoding per stream, not per chunk, keeps a character that spans two chunks whole.
    proc.stdout?.setEncoding("utf8");
    proc.stderr?.setEncoding("utf8");
    proc.stdout?.on("data", (data: string) => {
      collector.push(data);
      options.onProgress?.(collector);
    });
    proc.stderr?.on("data", (data: string) => {
      stderr += data;
    });
    proc.on("error", (error) => {
      running.delete(proc);
      finish({ status: "failed", exitCode: null, errorMessage: `Could not start Pi: ${error.message}` });
    });
    const settle = (code: number | null, terminationSignal: NodeJS.Signals | null) => {
      if (settled) return;
      collector.end();
      if (stopped === "timeout") {
        finish({ status: "timeout", exitCode: code, errorMessage: "Stopped at the reviewer timeout" });
      } else if (stopped === "aborted" || collector.stopReason === "aborted") {
        finish({ status: "aborted", exitCode: code, errorMessage: "Aborted" });
      } else if (terminationSignal) {
        finish({ status: "failed", exitCode: code, errorMessage: `Pi was terminated by ${terminationSignal}` });
      } else if (code !== 0) {
        finish({ status: "failed", exitCode: code, errorMessage: collector.errorMessage ?? `Pi exited with code ${code}` });
      } else {
        // JSON mode exits with code 0 after a failed or truncated model response too.
        const reason = incompleteReason(collector);
        finish(reason ? { status: "failed", exitCode: code, errorMessage: reason } : { status: "completed", exitCode: code });
      }
    };
    proc.on("close", settle);
    proc.on("exit", (code, terminationSignal) => {
      running.delete(proc);
      // `close` waits for the output pipes, which a process that outlives Pi can hold open.
      drainTimer = setTimeout(() => {
        proc.stdout?.destroy();
        proc.stderr?.destroy();
        settle(code, terminationSignal);
      }, STDIO_DRAIN_MS);
    });

    if (options.timeoutMs > 0) timeoutTimer = setTimeout(() => stop("timeout"), options.timeoutMs);
    if (options.signal?.aborted) onAbort();
    else options.signal?.addEventListener("abort", onAbort, { once: true });
  });
}
