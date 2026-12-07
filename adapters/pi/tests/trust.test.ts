// SPDX-License-Identifier: Apache-2.0

import assert from "node:assert/strict";
import { test } from "node:test";
import { projectSettingsAllowed, type TrustFacts } from "../extension/trust.ts";

// A project whose Pi folder holds only egm.json: Pi reports it as trusted, and nobody decided that.
const undecided: TrustFacts = {
  trusted: true,
  approvedForProcess: false,
  hasGatedResources: () => false,
  savedDecision: () => null,
  defaultTrust: () => "ask",
};

test("a project that nobody decided to trust does not supply settings", () => {
  assert.equal(projectSettingsAllowed(undecided), false);
  assert.equal(projectSettingsAllowed({ ...undecided, defaultTrust: () => "never" }), false);
});

test("each kind of trust decision lets the project supply settings", () => {
  assert.equal(projectSettingsAllowed({ ...undecided, savedDecision: () => true }), true);
  assert.equal(projectSettingsAllowed({ ...undecided, hasGatedResources: () => true }), true);
  assert.equal(projectSettingsAllowed({ ...undecided, approvedForProcess: true }), true);
  assert.equal(projectSettingsAllowed({ ...undecided, defaultTrust: () => "always" }), true);
});

test("a project Pi does not trust never supplies settings", () => {
  const untrusted: TrustFacts = {
    trusted: false,
    approvedForProcess: true,
    hasGatedResources: () => true,
    savedDecision: () => true,
    defaultTrust: () => "always",
  };
  assert.equal(projectSettingsAllowed(untrusted), false);
});
