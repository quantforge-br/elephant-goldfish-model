// SPDX-License-Identifier: Apache-2.0

import assert from "node:assert/strict";
import { test } from "node:test";
import { sanitizeSettings } from "../extension/config.ts";
import { displayValue, inheritedLabel, personaSummary, type ScopeFiles } from "../extension/labels.ts";

const names = { all: ["egm-design", "egm-style", "egm-synthesizer"], reviewers: ["egm-design", "egm-style"] };

test("the timeout reads as minutes, and zero as no limit", () => {
  assert.equal(displayValue("timeoutMinutes", "20"), "20 min");
  assert.equal(displayValue("timeoutMinutes", "0"), "no limit");
  assert.equal(displayValue("maxParallel", "4"), "4");
});

test("the global scope inherits only built-in values", () => {
  const files: ScopeFiles = { global: sanitizeSettings({ maxParallel: 2 }), project: sanitizeSettings({ maxParallel: 6 }) };
  assert.equal(inheritedLabel(files, "global", "maxParallel", names), "4 · default");
  assert.equal(inheritedLabel(files, "global", "timeoutMinutes", names), "20 min · default");
  assert.equal(inheritedLabel(files, "global", "artifactDirectory", names), "working directory");
  assert.equal(inheritedLabel(files, "global", "defaults.model", names), "session model");
  assert.equal(inheritedLabel(files, "global", "defaults.thinking", names), "session thinking");
  assert.equal(inheritedLabel(files, "global", "personas.egm-style.enabled", names), "on · default");
});

test("the project scope inherits what the global file sets", () => {
  const files: ScopeFiles = {
    global: sanitizeSettings({ maxParallel: 2, artifactDirectory: "notes", personas: { "egm-style": { enabled: false } } }),
    project: {},
  };
  assert.equal(inheritedLabel(files, "project", "maxParallel", names), "2 · global");
  assert.equal(inheritedLabel(files, "project", "artifactDirectory", names), "notes · global");
  assert.equal(inheritedLabel(files, "project", "personas.egm-style.enabled", names), "off · global");
  assert.equal(inheritedLabel(files, "project", "reviewLoopMaxRounds", names), "5 · default");
});

test("a persona with no model of its own shows the default it will take", () => {
  const files: ScopeFiles = {
    global: sanitizeSettings({ defaults: { model: "a/one" }, personas: { "egm-style": { model: "a/two" } } }),
    project: sanitizeSettings({ defaults: { thinking: "low" } }),
  };
  assert.equal(inheritedLabel(files, "global", "personas.egm-design.model", names), "a/one · defaults");
  assert.equal(inheritedLabel(files, "global", "personas.egm-design.thinking", names), "session thinking");
  assert.equal(inheritedLabel(files, "project", "personas.egm-design.thinking", names), "low · defaults");
  assert.equal(inheritedLabel(files, "project", "personas.egm-style.model", names), "a/two · global");
});

test("a persona row sums up what it will run with", () => {
  const files: ScopeFiles = {
    global: sanitizeSettings({ defaults: { model: "a/one" }, personas: { "egm-style": { enabled: false } } }),
    project: sanitizeSettings({ personas: { "egm-style": { thinking: "low" } } }),
  };
  assert.equal(personaSummary(files, "egm-style", true), "off · a/one · low");
  assert.equal(personaSummary(files, "egm-design", true), "on · a/one · session thinking");
  assert.equal(personaSummary(files, "egm-synthesizer", false), "a/one · session thinking");
  assert.equal(personaSummary({ global: {} }, "egm-design", true), "on · session model · session thinking");
});
