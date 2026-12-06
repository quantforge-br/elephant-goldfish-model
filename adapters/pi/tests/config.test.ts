// SPDX-License-Identifier: Apache-2.0

import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  effectivePersona,
  readSettingsFile,
  resolveSettings,
  sanitizeSettings,
  SETTINGS_ENV,
  settingsFromEnv,
} from "../extension/config.ts";

test("defaults apply when no file sets anything", () => {
  assert.deepEqual(resolveSettings(), {
    maxParallel: 4,
    timeoutMinutes: 20,
    reviewLoopMaxRounds: 5,
    defaults: {},
    personas: {},
  });
});

test("unknown keys and invalid values are dropped, numbers are clamped", () => {
  const settings = sanitizeSettings({
    artifactDirectory: "  .dev/docs ",
    maxParallel: 99,
    timeoutMinutes: -3,
    reviewLoopMaxRounds: "7",
    defaults: { model: "anthropic/claude-sonnet-5-5", thinking: "extreme" },
    personas: {
      "egm-style": { enabled: false, thinking: "low", colour: "red" },
      "egm-design": "fast",
      "egm-structural": {},
    },
    theme: "dark",
  });
  assert.deepEqual(settings, {
    artifactDirectory: ".dev/docs",
    maxParallel: 8,
    timeoutMinutes: 0,
    defaults: { model: "anthropic/claude-sonnet-5-5" },
    personas: { "egm-style": { enabled: false, thinking: "low" } },
  });
  assert.deepEqual(sanitizeSettings([1, 2]), {});
  assert.deepEqual(sanitizeSettings(null), {});
});

test("project settings win over global ones, persona fields merge", () => {
  const global = sanitizeSettings({
    artifactDirectory: "notes",
    maxParallel: 2,
    defaults: { model: "a/one", thinking: "low" },
    personas: { "egm-style": { model: "a/two", thinking: "high" }, "egm-design": { enabled: false } },
  });
  const project = sanitizeSettings({
    maxParallel: 6,
    defaults: { thinking: "medium" },
    personas: { "egm-style": { thinking: "off" } },
  });
  const resolved = resolveSettings(global, project);
  assert.equal(resolved.artifactDirectory, "notes");
  assert.equal(resolved.maxParallel, 6);
  assert.deepEqual(resolved.defaults, { model: "a/one", thinking: "medium" });
  assert.deepEqual(resolved.personas["egm-style"], { model: "a/two", thinking: "off" });
  assert.deepEqual(resolved.personas["egm-design"], { enabled: false });
});

test("a persona falls back to the defaults, and only reviewers can be disabled", () => {
  const resolved = resolveSettings(
    sanitizeSettings({
      defaults: { model: "a/one", thinking: "low" },
      personas: {
        "egm-style": { enabled: false, model: "a/two" },
        "egm-synthesizer": { enabled: false },
      },
    }),
  );
  assert.deepEqual(effectivePersona(resolved, "egm-style", true), { enabled: false, model: "a/two", thinking: "low" });
  assert.deepEqual(effectivePersona(resolved, "egm-synthesizer", false), { enabled: true, model: "a/one", thinking: "low" });
  assert.deepEqual(effectivePersona(resolveSettings(), "egm-design", true), {
    enabled: true,
    model: undefined,
    thinking: undefined,
  });
});

test("a missing file is empty, a malformed one reports an error", () => {
  const dir = mkdtempSync(join(tmpdir(), "egm-config-"));
  try {
    assert.deepEqual(readSettingsFile(join(dir, "missing.json")), { settings: {} });

    const broken = join(dir, "broken.json");
    writeFileSync(broken, "{ not json");
    const result = readSettingsFile(broken);
    assert.deepEqual(result.settings, {});
    assert.match(result.error ?? "", /broken\.json/);

    const valid = join(dir, "egm.json");
    writeFileSync(valid, JSON.stringify({ maxParallel: 3 }));
    assert.deepEqual(readSettingsFile(valid), { settings: { maxParallel: 3 } });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a child process takes the settings its parent resolved", () => {
  const parent = resolveSettings(sanitizeSettings({ maxParallel: 2, personas: { "egm-style": { enabled: false } } }));
  assert.deepEqual(settingsFromEnv({ [SETTINGS_ENV]: JSON.stringify(parent) }), parent);
  assert.equal(settingsFromEnv({}), undefined);
  assert.equal(settingsFromEnv({ [SETTINGS_ENV]: "{" }), undefined);
});
