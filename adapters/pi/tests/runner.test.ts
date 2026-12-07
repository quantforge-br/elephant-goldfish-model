// SPDX-License-Identifier: Apache-2.0

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { type Persona, type PersonaKind, SUBAGENT_TOOL } from "../extension/personas.ts";
import {
  buildChildArgs,
  type ChildSpec,
  childTools,
  currentDepth,
  DEPTH_ENV,
  descendantPids,
  incompleteReason,
  ISOLATION_FLAGS,
  JsonlCollector,
  killTree,
  MAX_DEPTH,
  runChild,
  Semaphore,
} from "../extension/runner.ts";

function persona(kind: PersonaKind): Persona {
  return { name: `egm-${kind}`, description: "d", kind, filePath: `/egm/agents/${kind}.md`, systemPrompt: "Persona" };
}

function spec(kind: PersonaKind, overrides: Partial<ChildSpec> = {}): ChildSpec {
  return {
    persona: persona(kind),
    task: "Mode: REVIEW. Read /work/design.md.",
    bundleRoot: "/egm",
    promptFile: "/tmp/persona.md",
    extensionEntry: "/egm/adapters/pi/extension/index.ts",
    agentDir: "/home/user/.pi/agent",
    childDepth: 1,
    ...overrides,
  };
}

function toolList(args: string[]): string[] {
  return args[args.indexOf("--tools") + 1].split(",");
}

test("a reviewer runs isolated, read-only and without this extension", () => {
  const args = buildChildArgs(spec("reviewer", { model: "anthropic/claude-sonnet-5-5", thinking: "low" }));
  assert.deepEqual(args.slice(0, 3), ["--mode", "json", "-p"]);
  for (const flag of ["--no-session", "-ne", "-ns", "-np", "-nc", "-na", "--offline"]) assert.ok(args.includes(flag), flag);
  assert.deepEqual(toolList(args), ["read", "grep", "find", "ls"]);
  assert.ok(!args.includes("-e"));
  assert.equal(args[args.indexOf("--model") + 1], "anthropic/claude-sonnet-5-5");
  assert.equal(args[args.indexOf("--thinking") + 1], "low");
  assert.equal(args[args.indexOf("--append-system-prompt") + 1], "/tmp/persona.md");
  // A named system prompt keeps Pi from loading the user's SYSTEM.md; a reviewer's says nothing about delegation.
  const base = args[args.indexOf("--system-prompt") + 1];
  assert.match(base, /^You are one Elephant-Goldfish Model persona/);
  assert.ok(!base.includes(SUBAGENT_TOOL));
  assert.equal(args[args.indexOf("--agent-dir") + 1], "/home/user/.pi/agent");
});

test("the task carries the bundle root and comes last", () => {
  const args = buildChildArgs(spec("reviewer"));
  const prompt = args.at(-1) ?? "";
  assert.ok(prompt.startsWith("EGM bundle root: /egm. "));
  assert.ok(prompt.endsWith("Task: Mode: REVIEW. Read /work/design.md."));
  assert.ok(!args.includes("--model"));
  assert.ok(!args.includes("--thinking"));
});

test("orchestrators keep the isolation flags and load this extension to delegate", () => {
  for (const kind of ["synthesizer", "bootstrap"] as const) {
    const args = buildChildArgs(spec(kind));
    for (const flag of ISOLATION_FLAGS) assert.ok(args.includes(flag), flag);
    assert.equal(args[args.indexOf("-e") + 1], "/egm/adapters/pi/extension/index.ts");
    assert.ok(toolList(args).includes(SUBAGENT_TOOL));
    assert.ok(args[args.indexOf("--system-prompt") + 1].includes(`Use ${SUBAGENT_TOOL} whenever`));
  }
  assert.ok(!toolList(buildChildArgs(spec("synthesizer"))).includes("bash"));
  assert.ok(toolList(buildChildArgs(spec("bootstrap"))).includes("edit"));
});

test("an orchestrator at the depth limit cannot delegate", () => {
  const args = buildChildArgs(spec("bootstrap", { childDepth: MAX_DEPTH }));
  assert.ok(!toolList(args).includes(SUBAGENT_TOOL));
  assert.ok(!args.includes("-e"));
  assert.ok(!args[args.indexOf("--system-prompt") + 1].includes(SUBAGENT_TOOL));
  assert.deepEqual(childTools(persona("reviewer"), MAX_DEPTH), ["read", "grep", "find", "ls"]);
});

test("depth comes from the environment and defaults to the top level", () => {
  assert.equal(currentDepth({}), 0);
  assert.equal(currentDepth({ [DEPTH_ENV]: "2" }), 2);
  assert.equal(currentDepth({ [DEPTH_ENV]: "-1" }), 0);
  assert.equal(currentDepth({ [DEPTH_ENV]: "abc" }), 0);
});

function assistantEvent(text: string, usage: object, extra: object = {}): string {
  return JSON.stringify({
    type: "message_end",
    message: {
      role: "assistant",
      provider: "anthropic",
      model: "claude-sonnet-5-5",
      content: [{ type: "thinking", thinking: "..." }, ...(text ? [{ type: "text", text }] : [])],
      usage,
      stopReason: "stop",
      ...extra,
    },
  });
}

test("the collector keeps the last assistant text and sums usage across split chunks", () => {
  const collector = new JsonlCollector();
  const stream = [
    JSON.stringify({ type: "message_end", message: { role: "user", content: [{ type: "text", text: "Task" }] } }),
    assistantEvent("Reading files.", { input: 10, output: 5, cost: { total: 0.25 } }),
    "not json",
    assistantEvent("", { input: 1, output: 1, cost: { total: 0.25 } }),
    assistantEvent("Final report", { input: 4, output: 2, cost: { total: 0.5 } }),
  ].join("\n");
  const middle = Math.floor(stream.length / 2);
  collector.push(stream.slice(0, middle));
  collector.push(stream.slice(middle));
  collector.end();

  assert.equal(collector.turns, 3);
  assert.equal(collector.finalText, "Final report");
  assert.equal(collector.lastText, "Final report");
  assert.equal(collector.provider, "anthropic");
  assert.equal(collector.model, "claude-sonnet-5-5");
  assert.equal(collector.stopReason, "stop");
  assert.deepEqual(collector.usage, { input: 15, output: 8, cost: { total: 1 } });
});

function collect(...lines: string[]): JsonlCollector {
  const collector = new JsonlCollector();
  collector.push(`${lines.join("\n")}\n`);
  collector.end();
  return collector;
}

test("the collector skips lines that are not event objects", () => {
  const collector = collect("null", "42", '"text"', "[]", '{"type":"message_end","message":null}', assistantEvent("Report", {}));
  assert.equal(collector.turns, 1);
  assert.equal(collector.finalText, "Report");
});

test("the collector keeps the usage an orchestrator recorded for its personas", () => {
  const usageEntry = (extra: object) => JSON.stringify({ type: "entry_appended", entry: { type: "usage", kind: "subagent", ...extra } });
  const collector = collect(
    usageEntry({ provider: "openai", model: "gpt-6.2-sol", usage: { input: 7, output: 3 }, note: "egm-zoom-out" }),
    usageEntry({ provider: "anthropic", model: "claude-opus-5-5", usage: { input: 2 } }),
    usageEntry({ provider: "anthropic", usage: { input: 9 } }),
    JSON.stringify({ type: "entry_appended", entry: { type: "custom", customType: "note" } }),
    assistantEvent("Report", { input: 1, output: 1 }),
  );
  assert.deepEqual(collector.nestedUsage, [
    { provider: "openai", model: "gpt-6.2-sol", usage: { input: 7, output: 3 }, note: "egm-zoom-out" },
    { provider: "anthropic", model: "claude-opus-5-5", usage: { input: 2 }, note: undefined },
  ]);
  // The persona's own usage stays separate, so nothing is counted twice.
  assert.deepEqual(collector.usage, { input: 1, output: 1 });
});

test("only a run that ends on a stop with text has a report", () => {
  assert.equal(incompleteReason(collect(assistantEvent("Report", {}))), undefined);
  assert.match(incompleteReason(collect()) ?? "", /no assistant message/);
  assert.match(incompleteReason(collect(assistantEvent("Half a rep", {}, { stopReason: "length" }))) ?? "", /output limit/);
  assert.match(incompleteReason(collect(assistantEvent("Reading.", {}, { stopReason: "toolUse" }))) ?? "", /toolUse/);
  // Earlier commentary is not the report of a run whose last message is empty.
  const silent = collect(assistantEvent("I'll read the design.", {}, { stopReason: "toolUse" }), assistantEvent("", {}));
  assert.equal(silent.finalText, "I'll read the design.");
  assert.match(incompleteReason(silent) ?? "", /without a report/);
});

test("the semaphore never runs more tasks than its limit", async () => {
  const semaphore = new Semaphore(2);
  let active = 0;
  let peak = 0;
  const order: number[] = [];
  await Promise.all(
    [0, 1, 2, 3, 4].map((id) =>
      semaphore.run(async () => {
        active++;
        peak = Math.max(peak, active);
        await new Promise((resolve) => setTimeout(resolve, 5));
        order.push(id);
        active--;
      }),
    ),
  );
  assert.equal(peak, 2);
  assert.deepEqual(order, [0, 1, 2, 3, 4]);
});

const node = process.execPath;
const baseRun = { command: node, cwd: process.cwd(), env: process.env, timeoutMs: 0 };

test("a child that exits cleanly completes with its final text", async () => {
  const script = `console.log(${JSON.stringify(assistantEvent("Report", { input: 1 }))})`;
  const outcome = await runChild({ ...baseRun, args: ["-e", script] });
  assert.equal(outcome.status, "completed");
  assert.equal(outcome.collector.finalText, "Report");
});

test("a failing child reports its exit code and stderr", async () => {
  const outcome = await runChild({ ...baseRun, args: ["-e", "console.error('no auth'); process.exit(3)"] });
  assert.equal(outcome.status, "failed");
  assert.equal(outcome.exitCode, 3);
  assert.match(outcome.stderr, /no auth/);
  assert.match(outcome.errorMessage ?? "", /code 3/);
});

test("a child that reports a model error fails even with exit code 0", async () => {
  const event = assistantEvent("", {}, { stopReason: "error", errorMessage: "overloaded" });
  const outcome = await runChild({ ...baseRun, args: ["-e", `console.log(${JSON.stringify(event)})`] });
  assert.equal(outcome.status, "failed");
  assert.equal(outcome.errorMessage, "overloaded");
});

test("a truncated or silent child fails even with exit code 0", async () => {
  const truncated = assistantEvent("Half a rep", {}, { stopReason: "length" });
  const outcome = await runChild({ ...baseRun, args: ["-e", `console.log(${JSON.stringify(truncated)})`] });
  assert.equal(outcome.status, "failed");
  assert.match(outcome.errorMessage ?? "", /output limit/);
  assert.equal(outcome.collector.finalText, "Half a rep");

  const silent = await runChild({ ...baseRun, args: ["-e", ""] });
  assert.equal(silent.status, "failed");
  assert.match(silent.errorMessage ?? "", /no assistant message/);
});

test("a character split across two output chunks stays whole", async () => {
  const script = `
    const bytes = Buffer.from(${JSON.stringify(assistantEvent("revisão concluída", {}))} + "\\n");
    const cut = bytes.indexOf(0xc3) + 1;
    process.stdout.write(bytes.subarray(0, cut), () => setTimeout(() => process.stdout.write(bytes.subarray(cut)), 50));
  `;
  const outcome = await runChild({ ...baseRun, args: ["-e", script] });
  assert.equal(outcome.status, "completed");
  assert.equal(outcome.collector.finalText, "revisão concluída");
});

test("a child is stopped at the timeout and on abort", async () => {
  const sleep = ["-e", "setTimeout(() => {}, 60000)"];
  const timedOut = await runChild({ ...baseRun, args: sleep, timeoutMs: 100 });
  assert.equal(timedOut.status, "timeout");

  const controller = new AbortController();
  setTimeout(() => controller.abort(), 100);
  const aborted = await runChild({ ...baseRun, args: sleep, signal: controller.signal });
  assert.equal(aborted.status, "aborted");
});

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

test("stopping a persona stops the personas it started", async () => {
  const scratch = mkdtempSync(join(tmpdir(), "egm-runner-test-"));
  try {
    const pidFile = join(scratch, "pid");
    const runner = fileURLToPath(new URL("../extension/runner.ts", import.meta.url));
    // The middle process stands in for an orchestrator persona: like Pi, it exits when it is told to stop.
    const leaf = `require("node:fs").writeFileSync(${JSON.stringify(pidFile)}, String(process.pid)); setTimeout(() => {}, 60000)`;
    const middle = `
      process.on("SIGTERM", () => process.exit(143));
      import(${JSON.stringify(runner)}).then(({ runChild }) =>
        runChild({ command: process.execPath, args: ["-e", ${JSON.stringify(leaf)}], cwd: process.cwd(), env: process.env, timeoutMs: 0 }));
    `;
    const outcome = await runChild({ ...baseRun, args: ["-e", middle], timeoutMs: 1500 });
    assert.equal(outcome.status, "timeout");
    const leafPid = Number(readFileSync(pidFile, "utf8"));
    for (let waited = 0; waited < 3000 && isAlive(leafPid); waited += 50) await new Promise((resolve) => setTimeout(resolve, 50));
    assert.ok(!isAlive(leafPid), "the nested persona is still running");
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});

test("the process tree below a persona is read from a pid and parent listing", () => {
  const listing = ["    1     0", "  100     1", "  200   100", "  201   100", "  300   200", "  400     1", "PID PPID", ""].join("\n");
  assert.deepEqual(descendantPids(100, listing), [200, 201, 300]);
  assert.deepEqual(descendantPids(300, listing), []);
  assert.deepEqual(descendantPids(100, ""), []);
  // Some systems list process 0 as its own parent.
  assert.deepEqual(descendantPids(0, "0 0\n1 0\n2 1"), [1, 2]);
});

test("killing a persona that ignores SIGTERM kills the personas it started", { skip: process.platform === "win32" }, async () => {
  const scratch = mkdtempSync(join(tmpdir(), "egm-runner-test-"));
  try {
    const pidFile = join(scratch, "pid");
    const leaf = `require("node:fs").writeFileSync(${JSON.stringify(pidFile)}, String(process.pid)); setTimeout(() => {}, 60000)`;
    // The middle process stands in for a stuck orchestrator persona: it never stops its own personas.
    const middle = `
      process.on("SIGTERM", () => {});
      require("node:child_process").spawn(process.execPath, ["-e", ${JSON.stringify(leaf)}], { stdio: "ignore" });
      setTimeout(() => {}, 60000);
    `;
    const proc = spawn(node, ["-e", middle], { stdio: "ignore" });
    const exited = once(proc, "exit");
    for (let waited = 0; waited < 5000 && !existsSync(pidFile); waited += 50) await new Promise((resolve) => setTimeout(resolve, 50));
    const leafPid = Number(readFileSync(pidFile, "utf8"));
    proc.kill("SIGTERM");
    await new Promise((resolve) => setTimeout(resolve, 200));
    assert.ok(isAlive(leafPid) && proc.exitCode === null && proc.signalCode === null, "SIGTERM alone ended the tree");

    killTree(proc);
    assert.deepEqual((await exited)[1], "SIGKILL");
    for (let waited = 0; waited < 3000 && isAlive(leafPid); waited += 50) await new Promise((resolve) => setTimeout(resolve, 50));
    assert.ok(!isAlive(leafPid), "the nested persona is still running");
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});

test("a run ends even when a leftover process holds its output open", async () => {
  const script = `
    require("node:child_process").spawn(process.execPath, ["-e", "setTimeout(() => {}, 4000)"], { stdio: "inherit", detached: true }).unref();
    console.log(${JSON.stringify(assistantEvent("Report", {}))});
  `;
  const startedAt = Date.now();
  const outcome = await runChild({ ...baseRun, args: ["-e", script] });
  assert.equal(outcome.status, "completed");
  assert.equal(outcome.collector.finalText, "Report");
  assert.ok(Date.now() - startedAt < 3000, "the run waited for the leftover process");
});

test("a command that cannot start fails without throwing", async () => {
  const outcome = await runChild({ ...baseRun, command: "/nonexistent/egm-pi-binary", args: [] });
  assert.equal(outcome.status, "failed");
  assert.match(outcome.errorMessage ?? "", /Could not start Pi/);
});
