# Toolbox

Each project can have a Toolbox of named, parameterized commands — "Deploy to arch", "Run migrations", "Start dev server". You run them from the project page or the phone without starting an agent, so they cost no tokens. Agents can list, run and propose tools, and Beluga spots commands that keep repeating and offers to turn them into tools.

## Running tools

The Toolbox is the first section on a project's page. Each row shows the tool's name and its params (`{{host}}`); click the row to run it. Its terminal button runs it in a popup where you watch the live output (and can type into it, a password prompt say), or opens the run that's there. Tools with a `{{host}}` param show a dropdown of your `~/.ssh/config` hosts.

The phone lists all tools and can run them, with output shown read-only. Creating, editing and deleting tools is Mac-only.

While a tool runs, its row shows a spinner and the last line it printed, and it can't be started again. When it ends the row turns green, amber or red for a few seconds; the result and its last line stay on the row until the next run.

## Reporting a result

A tool's result comes from its exit code: 0 is ✓, anything else is ✗ with `exit N`. A script can say more by printing a line of its own:

```
::beluga status=success Deployed to arch
::beluga status=warn Deployed, but m1arch was asleep
::beluga status=fail m1arch build failed
```

The row shows the message in place of the command, with ✓, ⚠ or ✗. The last such line wins. A non-zero exit always fails: the message of a `fail` line is kept, any other report gives way to `exit N`. The line must start the output line (colors are ignored). `scripts/deploy-thin-clients.sh` ends with one.

## Creating and editing tools

Go to Project Settings › Toolbox to create, rename or delete tools.

**Personal tools** (the default) are saved to `~/.beluga/projects.json` and are only on your machine.

**Team tools** are saved to `beluga.json` in the repository. When someone else clones the repo, Beluga asks them to approve each team tool before its first run — the same flow as setup and run scripts.

## Params

Add `{{param}}` placeholders to your command. Beluga substitutes them at run time:

```
ssh {{host}}
rsync -a {{src}} {{dst}}
```

Each param has a **kind**:
- `host` — a dropdown of your `~/.ssh/config` hosts.
- `text` — free text input.
- `select` — a dropdown of fixed options, such as `claude, codex`. Set the options in the tool's editor, separated by commas.

Values are POSIX-shell-quoted on substitution, so they are safe to pass to `sh -c`.

A click on a tool with params opens a picker on its row, with one control for each `{{param}}` in the command. Run stays off until each param has a value. The daemon also refuses a run with a missing value, or with a `select` value that is not one of the options. Before BLG-153 only `host` params were asked, so a `text` param reached the command as the literal `{{name}}`.

## Prompts: asking you during a run

A tool can ask you for something in the middle of a run: a login code to paste, a choice, a yes or no. It prints a marker line, and Beluga opens a dialog on the screen you are at. That is every Mac or thin-client window, and the phone's Needs You. Nothing opens on the server machine. The first answer closes the dialog everywhere, and Beluga types the answer into the run's terminal.

```
::beluga prompt {"title":"Pick an environment","input":"select","options":["staging","prod"]}
```

| Field | What it is |
|-------|------------|
| `title` | The dialog's title (required) |
| `content` | Markdown under the title |
| `input` | `none` (OK only), `text`, `secret` (a masked field), `select` (needs `options`) or `confirm` (Yes or No). Default: `none` |
| `options` | For `select`: strings, or `{"label", "description"}` objects |
| `placeholder` | For `text` and `secret`: a hint in the empty field |
| `when` | Wait until this text shows in the output, then open the dialog |

What goes to the terminal:

| Answer | Typed into the run |
|--------|--------------------|
| A text, secret or option | The value, then Return |
| OK | Return |
| Yes or No | `y` or `n`, then Return |
| Cancel or Escape | Ctrl-C |

The dialog lists the http(s) links the run printed, and they stay up to date while it is open. It also shows the run's last lines, for something like a device code. When the run ends, its open prompts close.

A marker is a line of output, so it works through `ssh -t` and `docker exec`. A program that can't print the marker (such as `claude auth login`) gets `when`: the tool prints the marker first, and Beluga opens the dialog when that text shows. The text must be on one line of output.

```sh
printf '%s\n' '::beluga prompt {"when":"Paste code here","title":"Sign in to Claude","content":"Open the link, sign in, then paste the code.","input":"secret"}'
ssh -t {{host}} docker exec -it ai-gateway node dist/login.js {{provider}}
```

Beluga never keeps a secret's value in its state, logs or notices. The program decides whether the terminal shows what it gets: a password prompt hides it, other programs echo it.

A broken marker (bad JSON, a `select` with no options) opens a dialog that says what is wrong.

Agents open the same dialog with `prompt_user` (see Agents).

## Agents

Agents in your own runs get three tools in the `beluga_tools` MCP server:

| Tool | What it does |
|------|--------------|
| `tool_list` | Lists all Toolbox tools for the current project |
| `tool_run` | Runs a tool by name, with optional param values |
| `tool_propose` | Proposes a new tool — shows as a "Keep / Discard" card. With `replaces` (a tool's id), it proposes a new version of that tool — an "Update / Discard" card |

Your own runs also get `prompt_user` in the `beluga_prompt` server. It opens the prompt dialog with a `title`, Markdown `content` and one `input` (`none`, `text`, `secret`, `select` with `options`, or `confirm`). It waits for the answer and returns the value, `yes` or `no` for confirm, `ok` for none, or `cancelled`. Its fields follow AskUserQuestion: `title` is the header, `content` is the question, and each option has a `label` and a `description`.

`tool_propose` creates a pending proposal in Needs You. You review it on the Mac or phone and choose Keep (saves the tool), Update (changes the existing tool's name, command and params in place; a team tool stays a team tool) or Discard.

Skills work the same way: `skill_propose` and `skill_propose_change` leave a Keep / Discard or Update / Discard card for a shared skill (docs/agent-setup.md, "Skills your agents propose").

### Create or update a tool with an agent

In the Toolbox sheet, **Create with Agent** asks what the tool should do; each tool's ✨ button asks what should change about it. Ask Agent starts a project chat whose agent reads the project, works out the command and calls `tool_propose` (with `replaces` for an update). Nothing is saved until you keep the card it leaves.

## Detection

Beluga watches your agents' Bash commands. When the same command signature appears three or more times in a 14-day window, a Needs You suggestion appears:

- **Make tool** — creates a Toolbox tool immediately, and that command isn't offered again.
- **Don’t suggest** — declines it, right on the card: this command isn't suggested again in this project.

The card names the tool and the project: `Make "npx vitest run" a tool in beluga's Toolbox? (run 3×)`. **Review** in the bell shows the full command before you answer, and a click on the row opens the project. Answered asks stay in the bell's notification history. The same goes for an agent's `tool_propose` cards, where an update shows the old command and the new one.

Detection files the tool under the project, not the worktree the agent ran in: a leading `cd <worktree> &&` is dropped and the worktree's path in the rest of the command reads as the project's. It skips one-off scripts (here-documents, commands over one line or 500 characters) and commands that are already a tool. Tools an older version saved under a worktree's folder are moved to their project when Beluga starts.

The count resets when the window expires. Only your own agents' commands trigger detection.

## Sentinel

Sentinels can run Toolbox tools with the **Run a Toolbox tool** step kind. Set the tool name and optionally override its params. The step fails if the tool exits non-zero.

The paused-by-default **Toolbox scout** recipe runs weekly and proposes new tools based on patterns it finds in your project's agent history.

## Coverage

| Method | Available |
|--------|-----------|
| `toolbox.list` | Mac |
| `toolbox.create` | Mac |
| `toolbox.update` | Mac |
| `toolbox.delete` | Mac |
| `toolbox.run` | Mac + Phone |
| `toolbox.approve` | Mac |
| `toolbox.sshHosts` | Mac |
| `toolbox.dismissSuggestion` | Mac |
| `toolbox.acceptProposal` | Mac |
| `prompts.answer` | Mac + Phone |
| `prompts.cancel` | Mac + Phone |
