// SPDX-License-Identifier: Apache-2.0

import assert from "node:assert/strict";
import { dirname, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { loadPersonas, parsePersona, reviewerNames, SUBAGENT_TOOL, toolsFor } from "../extension/personas.ts";

const agentsDir = resolve(dirname(fileURLToPath(import.meta.url)), "../../../agents");

test("every canonical persona loads with its frontmatter name", () => {
  const personas = loadPersonas(agentsDir);
  assert.equal(personas.length, 10);
  for (const persona of personas) {
    assert.match(persona.name, /^egm-[a-z-]+$/);
    assert.ok(persona.description.length > 0);
    assert.ok(persona.systemPrompt.startsWith("#"), `${persona.name} keeps its body without frontmatter`);
    assert.ok(!persona.systemPrompt.includes("license: Apache-2.0"));
  }
});

test("only the synthesizer and the bootstrap orchestrator are not reviewers", () => {
  const personas = loadPersonas(agentsDir);
  const kinds = Object.fromEntries(personas.map((persona) => [persona.name, persona.kind]));
  assert.equal(kinds["egm-synthesizer"], "synthesizer");
  assert.equal(kinds["egm-bootstrap-orchestrator"], "bootstrap");
  assert.equal(reviewerNames(personas).length, 8);
  assert.ok(reviewerNames(personas).includes("egm-design"));
});

test("reviewers get read-only tools and cannot delegate", () => {
  assert.deepEqual(toolsFor("reviewer"), ["read", "grep", "find", "ls"]);
  assert.deepEqual(toolsFor("synthesizer"), ["read", "grep", "find", "ls", "write", SUBAGENT_TOOL]);
  assert.deepEqual(toolsFor("bootstrap"), ["read", "grep", "find", "ls", "bash", "write", "edit", SUBAGENT_TOOL]);
});

test("a file without name and description is not a persona", () => {
  assert.equal(parsePersona("x.md", "# No frontmatter\n"), undefined);
  assert.equal(parsePersona("x.md", "---\nname: egm-x\n---\nBody\n"), undefined);
});

test("folded and quoted frontmatter values are read", () => {
  const persona = parsePersona("x.md", '---\nname: "egm-x"\ndescription: >-\n  First line\n  second line.\n---\n\nBody\n');
  assert.deepEqual(persona, {
    name: "egm-x",
    description: "First line second line.",
    kind: "reviewer",
    filePath: "x.md",
    systemPrompt: "Body",
  });
});
