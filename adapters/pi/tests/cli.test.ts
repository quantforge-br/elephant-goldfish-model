// SPDX-License-Identifier: Apache-2.0

import assert from "node:assert/strict";
import { test } from "node:test";
import { completeCommand, formatRows, parseCommand, USAGE } from "../extension/cli.ts";

test("no arguments opens the settings, show prints them", () => {
  assert.deepEqual(parseCommand(""), { action: "open" });
  assert.deepEqual(parseCommand("  show "), { action: "show" });
});

test("set, unset and reset default to the global scope", () => {
  assert.deepEqual(parseCommand("set maxParallel 2"), { action: "set", key: "maxParallel", value: "2", scope: "global" });
  assert.deepEqual(parseCommand("unset maxParallel"), { action: "unset", key: "maxParallel", scope: "global" });
  assert.deepEqual(parseCommand("reset"), { action: "reset", scope: "global" });
});

test("--project selects the project scope wherever it appears", () => {
  assert.equal(parseCommand("set --project maxParallel 2").action, "set");
  assert.deepEqual(parseCommand("--project set maxParallel 2"), {
    action: "set",
    key: "maxParallel",
    value: "2",
    scope: "project",
  });
  assert.deepEqual(parseCommand("reset --project"), { action: "reset", scope: "project" });
});

test("a value keeps its spaces", () => {
  assert.deepEqual(parseCommand("set artifactDirectory My Notes/egm"), {
    action: "set",
    key: "artifactDirectory",
    value: "My Notes/egm",
    scope: "global",
  });
});

test("incomplete or unknown commands show the usage", () => {
  for (const args of ["set", "set maxParallel", "unset", "unset a b", "show all", "reset now", "delete x"]) {
    assert.throws(() => parseCommand(args), { message: USAGE }, args);
  }
});

const keys = ["artifactDirectory", "maxParallel", "defaults.thinking", "personas.egm-style.enabled"];

test("completion offers actions, then keys, then values", () => {
  assert.deepEqual(completeCommand("", keys)?.map((item) => item.value), ["show", "set", "unset", "reset"]);
  assert.deepEqual(completeCommand("s", keys)?.map((item) => item.value), ["show", "set"]);
  assert.deepEqual(completeCommand("set max", keys), [{ value: "set maxParallel ", label: "maxParallel" }]);
  assert.deepEqual(completeCommand("unset per", keys), [
    { value: "unset personas.egm-style.enabled", label: "personas.egm-style.enabled" },
  ]);
  assert.deepEqual(completeCommand("set personas.egm-style.enabled o", keys)?.map((item) => item.label), ["on", "off"]);
  assert.deepEqual(completeCommand("set defaults.thinking x", keys)?.map((item) => item.label), ["xhigh"]);
});

test("completion has nothing to offer for free-form values", () => {
  assert.equal(completeCommand("set maxParallel ", keys), null);
  assert.equal(completeCommand("show ", keys), null);
  assert.equal(completeCommand("zzz", keys), null);
});

test("rows align, and persona keys appear only when a file sets them", () => {
  const lines = formatRows([
    { key: "artifactDirectory", source: "default" },
    { key: "maxParallel", value: "2", source: "project" },
    { key: "defaults.model", source: "default" },
    { key: "personas.egm-style.enabled", value: "off", source: "global" },
    { key: "personas.egm-design.enabled", value: "on", source: "default" },
  ]);
  assert.deepEqual(lines, [
    "artifactDirectory           (working directory)  default",
    "maxParallel                 2                    project",
    "defaults.model              (session)            default",
    "personas.egm-style.enabled  off                  global",
  ]);
});
