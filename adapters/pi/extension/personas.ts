// SPDX-License-Identifier: Apache-2.0

// Reads the canonical personas in agents/*.md. Nothing here copies persona text: each run loads the file again.

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

export const SUBAGENT_TOOL = "egm_subagent";
export const READ_ONLY_TOOLS: readonly string[] = ["read", "grep", "find", "ls"];

/** What a model holding the subagent tool must know to use it. Sent to the session and to orchestrator personas. */
export const DELEGATION_GUIDELINES: readonly string[] = [
  `Use ${SUBAGENT_TOOL} whenever an EGM skill (egm-*) or persona tells you to spawn a subagent, reviewer, Goldfish ` +
    "or persona: it is this harness's subagent tool, and every persona in agents/*.md is registered under its frontmatter name.",
  `A persona started by ${SUBAGENT_TOOL} sees none of this conversation, so its task must carry the mode, ` +
    "the absolute paths of the files to read, and the report format; send independent personas together in tasks.",
];

export type PersonaKind = "reviewer" | "synthesizer" | "bootstrap";

export interface Persona {
  name: string;
  description: string;
  kind: PersonaKind;
  filePath: string;
  systemPrompt: string;
}

const ORCHESTRATORS: Readonly<Record<string, PersonaKind>> = {
  "egm-synthesizer": "synthesizer",
  "egm-bootstrap-orchestrator": "bootstrap",
};

// Mirrors the tool sets of the Claude adapters in .claude-plugin/agents/.
const TOOLS: Readonly<Record<PersonaKind, readonly string[]>> = {
  reviewer: READ_ONLY_TOOLS,
  synthesizer: [...READ_ONLY_TOOLS, "write", SUBAGENT_TOOL],
  bootstrap: [...READ_ONLY_TOOLS, "bash", "write", "edit", SUBAGENT_TOOL],
};

const FRONTMATTER = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/;

function frontmatterField(lines: string[], key: string): string | undefined {
  const index = lines.findIndex((line) => line.startsWith(`${key}:`));
  if (index === -1) return undefined;
  let value = lines[index].slice(key.length + 1).trim();
  if (/^[>|][+-]?$/.test(value)) {
    const folded: string[] = [];
    for (let i = index + 1; i < lines.length && /^\s+\S/.test(lines[i]); i++) folded.push(lines[i].trim());
    value = folded.join(" ");
  }
  return value.replace(/^(["'])(.*)\1$/, "$2") || undefined;
}

export function parsePersona(filePath: string, text: string): Persona | undefined {
  const match = FRONTMATTER.exec(text);
  if (!match) return undefined;
  const lines = match[1].split(/\r?\n/);
  const name = frontmatterField(lines, "name");
  const description = frontmatterField(lines, "description");
  if (!name || !description) return undefined;
  return {
    name,
    description,
    kind: ORCHESTRATORS[name] ?? "reviewer",
    filePath,
    systemPrompt: text.slice(match[0].length).trim(),
  };
}

export function loadPersonas(agentsDir: string): Persona[] {
  const personas: Persona[] = [];
  for (const entry of readdirSync(agentsDir).sort()) {
    if (!entry.endsWith(".md")) continue;
    const filePath = join(agentsDir, entry);
    const persona = parsePersona(filePath, readFileSync(filePath, "utf8"));
    if (persona) personas.push(persona);
  }
  return personas.sort((a, b) => a.name.localeCompare(b.name));
}

export function toolsFor(kind: PersonaKind): string[] {
  return [...TOOLS[kind]];
}

export function reviewerNames(personas: readonly Persona[]): string[] {
  return personas.filter((persona) => persona.kind === "reviewer").map((persona) => persona.name);
}
