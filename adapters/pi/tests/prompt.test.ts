// SPDX-License-Identifier: Apache-2.0

import assert from "node:assert/strict";
import { test } from "node:test";
import { resolveSettings, sanitizeSettings } from "../extension/config.ts";
import { augmentSkillInput } from "../extension/prompt.ts";

const reviewers = ["egm-design", "egm-style", "egm-zoom-out"];
const changed = resolveSettings(
  sanitizeSettings({
    artifactDirectory: ".dev/docs",
    reviewLoopMaxRounds: 3,
    personas: { "egm-style": { enabled: false }, "egm-zoom-out": { enabled: false }, "egm-design": { model: "a/one" } },
  }),
);

const directory = "EGM artifact directory: .dev/docs";
const cap = "EGM review-loop round cap: 3. Use it in place of the skill's default cap.";
const disabled =
  "EGM disabled reviewers: egm-style, egm-zoom-out. Do not spawn them; record each as not run (disabled in EGM settings).";

test("default settings add nothing", () => {
  assert.equal(augmentSkillInput("/skill:egm-review docs/design.md", resolveSettings(), reviewers), undefined);
  assert.equal(augmentSkillInput("/skill:egm-review-loop", resolveSettings(), reviewers), undefined);
});

test("only EGM skill commands are touched", () => {
  for (const text of ["review docs/design.md", "/skill:pdf report.pdf", "/egm show", "/skill:egm-review\ndocs", "/skill:egm"]) {
    assert.equal(augmentSkillInput(text, changed, reviewers), undefined, text);
  }
});

test("changed settings follow the user's request", () => {
  assert.equal(
    augmentSkillInput("/skill:egm-review docs/design.md", changed, reviewers),
    `/skill:egm-review docs/design.md\n\n${directory}\n${disabled}`,
  );
});

test("with no request, the lines follow the skill name after one space", () => {
  const expected = `/skill:egm-brainstorm ${directory}\n${disabled}`;
  assert.equal(augmentSkillInput("/skill:egm-brainstorm", changed, reviewers), expected);
  assert.equal(augmentSkillInput("/skill:egm-brainstorm ", changed, reviewers), expected);
});

test("the round cap goes only to the review loop", () => {
  assert.equal(
    augmentSkillInput("/skill:egm-review-loop docs/design.md", changed, reviewers),
    `/skill:egm-review-loop docs/design.md\n\n${directory}\n${cap}\n${disabled}`,
  );
  assert.ok(!augmentSkillInput("/skill:egm-review docs/design.md", changed, reviewers)?.includes("round cap"));
});

test("a directory typed in the request wins over the saved one", () => {
  const text = "/skill:egm-draft notes.md\negm artifact directory: scratch";
  assert.equal(augmentSkillInput(text, changed, reviewers), `${text}\n\n${disabled}`);
});
