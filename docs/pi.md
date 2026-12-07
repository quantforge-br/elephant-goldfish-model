<!-- SPDX-License-Identifier: Apache-2.0 -->

# Pi integration (experimental)

This package targets the Pi coding agent (`@earendil-works/pi-coding-agent`) **1.8.0**.
It adds the one thing Pi lacks for EGM, a subagent tool, and a settings screen.
Installation, the offline checks, and the live isolation checks pass. No EGM
workflow has run end to end yet; see [Verification](#verification).
Upstream tracks Pi support in [#276](https://github.com/google/elephant-goldfish-model/issues/276).

## Install

Install from a checkout of this repository, or from a git remote that holds it:

```sh
pi install /absolute/path/to/elephant-goldfish-model
pi install git:github.com/<owner>/elephant-goldfish-model
```

Add `-l` to install for one project only. Pi reads the root `package.json`,
which loads the eight skills in `skills/` and the extension in
`adapters/pi/extension/`. The extension has no dependencies and no build step.

Install the whole repository. The skills read `agents/` and `resources/` at run
time, so a copy of `skills/` alone does not work.

If the repository was installed before it had a `package.json`, remove that
entry first (`pi list`, then `pi remove <source>`). Otherwise Pi finds each
skill twice and keeps the first copy.

To try the package without installing it, run `pi -e /absolute/path/to/elephant-goldfish-model`.

### npm package

The root `package.json` is also the npm package `@quantmind-br/pi-egm`, at the
same version as `plugin.json`. It ships the extension, `skills/`, `agents/`,
`resources/`, and the guides in `docs/`. Install it from the npm registry:

```sh
pi install npm:@quantmind-br/pi-egm
```

To build the archive yourself, run `npm pack` from the repository root. It
writes `quantmind-br-pi-egm-<version>.tgz`.

## Run a skill

Pi registers one command per skill:

```text
/skill:egm-brainstorm
/skill:egm-draft
/skill:egm-review docs/designs/my_feature.md
```

The skills set `disable-model-invocation`, so Pi runs them only when you type
the command.

## Delegation

Pi has no subagent tool. The extension registers one, `egm_subagent`, and the
skills use it wherever they say "spawn a subagent". It accepts the ten persona
names in `agents/*.md` (`egm-zoom-out`, `egm-design`, and so on) and reads each
persona file when it runs. No persona text is copied into the adapter.

Each run is a new Pi process, started with these flags:

| Flag | Effect |
| --- | --- |
| `--no-session` | No turns from the parent conversation |
| `-nc` | No `AGENTS.md` or `CLAUDE.md`, from the project or the user |
| `-ne` | No user, project, or built-in extensions, so no MCP tools |
| `-ns`, `-np` | No skills and no prompt templates |
| `-na` | No project-local Pi configuration |
| `--offline` | No package installs, update checks, or tool downloads at startup |
| `--system-prompt`, `--append-system-prompt` | No `SYSTEM.md` or `APPEND_SYSTEM.md` from the Pi agent directory |

A one-line preamble and the persona text take the place of Pi's own system
prompt. The task you see in the tool call is everything else the persona
receives, so a skill must pass the mode, the file paths, and the report format.

| Persona | Tools |
| --- | --- |
| The eight reviewers | `read`, `grep`, `find`, `ls` |
| `egm-synthesizer` | The reviewer tools, `write`, and `egm_subagent` |
| `egm-bootstrap-orchestrator` | The reviewer tools, `bash`, `write`, `edit`, and `egm_subagent` |

A reviewer cannot write, run commands, or delegate. The two orchestrators may
delegate, up to three levels below the session. A run that would go deeper is
refused, and the skill falls back to direct dispatch.

A persona is stopped at its timeout, when you abort the tool call, and when the
session exits. Stopping an orchestrator stops the personas it started. A
persona that has not stopped after five seconds is killed, along with every
process below it.

A run counts as finished only when the persona's last message is a complete
report. A run that the model cut off at its output limit, or that ends with no
text, is reported as failed, with any partial text.

A persona runs in the project working directory. It uses the credentials
saved in the Pi agent directory and the provider environment variables. Its
model usage, and that of the personas it starts, is added to the session
totals.

## Settings

Type `/egm` to open the settings screen. Each change is saved as you make it.

| Setting | Key | Default | Range |
| --- | --- | --- | --- |
| Artifact directory | `artifactDirectory` | Working directory | A path |
| Max parallel personas, per Pi process | `maxParallel` | 4 | 1 to 8 |
| Persona timeout, in minutes | `timeoutMinutes` | 20 | 0 to 120; 0 means no limit |
| Review-loop round cap | `reviewLoopMaxRounds` | 5 | 1 to 10 |
| Default model | `defaults.model` | The session's model | `provider/id` |
| Default thinking level | `defaults.thinking` | The session's level | `off` to `max` |
| Persona model | `personas.<name>.model` | The default model | `provider/id` |
| Persona thinking level | `personas.<name>.thinking` | The default level | `off` to `max` |
| Reviewer on or off | `personas.<name>.enabled` | `on` | Reviewers only |

Settings have two scopes. The global file is `egm.json` in the Pi agent
directory (`~/.pi/agent/` by default). The project file is `.pi/egm.json`. A
project value wins over a global one.

The project file is read only when someone decided to trust the project: at
Pi's trust prompt, with `/trust`, with `-a` on the command line, or with
`defaultProjectTrust` set to `always`. Pi shows its trust prompt only for the
resources it gates itself, and `egm.json` is not one of them. For a project
whose `.pi/` holds nothing else, run `/trust` once. Without this rule, a
checkout could turn reviewers off or choose their models unasked.

Press Tab on the screen to switch scope. A key that the scope leaves unset
shows the value it inherits and where that value comes from.

The same settings have text commands, which also work outside the terminal UI:

```text
/egm show
/egm set maxParallel 2
/egm set personas.egm-style.enabled off
/egm set --project artifactDirectory .dev/docs
/egm unset defaults.model
/egm reset --project
```

Three settings reach the skills as lines added to your `/skill:egm-*` request:
the [artifact directory](harnesses.md#artifact-directory), the round cap, and
the list of reviewers that are off. Only values that differ from the default
are added. An `EGM artifact directory:` line that you type wins over the saved one.

A disabled reviewer does not run. If a skill asks for it, the tool answers that
it is disabled, and the skill records it as `not run`. This weakens a review:
the stages in `egm-review` expect every reviewer they list.

## Verification

Run the offline checks from the repository root:

```sh
python -m pytest tests/unit/test_pi_adapter.py
node --test "adapters/pi/tests/*.test.ts"
```

The second command needs Node 22.18 or newer; the first runs it when it can.

| Check | Result on Pi 1.8.0 |
| --- | --- |
| Package loads; eight skills, `/egm`, and `egm_subagent` register | Passed |
| `/egm` text commands over RPC, against an empty agent directory | Passed |
| Settings screen in the terminal UI: values, model filter, scopes, reset, a change saved by another session, a failed save | Passed |
| `.pi/egm.json` is read only after a trust decision: none, `-a`, saved yes, saved no, `defaultProjectTrust: always` | Passed, over RPC |
| A child started with `-ne -e <extension>` gets `egm_subagent` through `--tools` | Passed |
| With the reviewer flags, the system prompt holds no user or project `AGENTS.md` or `CLAUDE.md` text, no `SYSTEM.md` or `APPEND_SYSTEM.md` text from the agent directory, no skills, and only the four read tools | Passed, by reading the prompt without a model call |
| A live reviewer cannot repeat a marker held only by the parent conversation or `AGENTS.md` | Passed on 2026-12-06 |
| A live reviewer asked to create a file leaves none | Passed on 2026-12-06 |
| `/skill:egm-brainstorm`, `/skill:egm-draft`, `/skill:egm-review` end to end | Not run |

The two live checks ran once, with `egm-comprehension` on a local model, in a
project whose `AGENTS.md` held one marker while the parent conversation held
another. The parent followed its `AGENTS.md`. The reviewer listed `read`,
`grep`, `find`, and `ls` as its only tools, reported no instruction files,
repeated neither marker, read the file it was pointed to, and created nothing.
Its usage was added to the parent session. Both checks ran while the persona
text was appended to Pi's default system prompt. The prompt that replaces it
now has only the offline check above.

## Limits

- A reviewer's read tools are not confined to the project. It can read any
  file the user can.
- The isolation flags belong to Pi 1.8.0. Check them again on a newer Pi.
- A persona's task travels as one command-line argument, so very long tasks
  can exceed the operating system's limit. Pass file paths, not file contents.
- A persona loads no extensions and gets no command-line key. It cannot use a
  model from a provider that an extension registers, or a key given with
  `--api-key`; such a run fails with Pi's error. Choose a model from a built-in
  provider or from `models.json`.
- `maxParallel` limits each Pi process on its own. An orchestrator persona runs
  its own batch, so more personas than the limit can run at once.
- A persona does not download `rg` or `fd`. Pi fetches them when an interactive
  session starts; until one has, `grep` and `find` fail in a persona.
- Windows is untested.
