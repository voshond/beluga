# Pull request settings

Each project can have its own pull request settings: how its pull requests merge, and the description template they're written in. Beluga keeps them for you, per project, outside the repository. They win over the global ones (Settings › PR instructions and the way you last merged) and over any skill's format.

## Where to set them

Project Settings › **Pull Requests** (⌘K › Project Settings…):

- **Merge method:** Last Used, Squash, Merge Commit or Rebase. It saves as you pick.
- **Description template:** the headings and parts every pull request description here follows. **Save** keeps it. **Use the Global Format** clears it. Empty means the format in your global PR instructions.
- **Your instructions:** your standing instructions for every pull request here, such as "open it as a draft". They're added after the template. Create PR's "Use these for every pull request in <project>" saves to the same place. A `prPrompt` in the project's beluga.json shows below them.

## What uses them

- **The Merge button** (the PR sheet and the branch control) merges the project's way. Its menu still picks another way for one merge, and that pick doesn't change the setting. Without a setting, it merges the way you last merged on this computer.
- **The phone's Merge** merges the project's way, else squash.
- **Create PR, and pull requests for tasks and issues** (`buildPrPrompt`) tell your agent to write the description in the template, in place of the global format. In a project with a [review guide](review-guide.md), the agent then reports its checks in its reply, not in a "## Checked" section the template has no place for.
- **Every run of yours in the project** (a worktree, or a chat in the main folder) gets a short brief with the merge method and the template. A pull request your agent opens from a chat, or with a skill, follows them too. It's the **Pull request settings** entry in Settings › Skills & instructions › Built-in instructions. A friend's, a guest's or an outside agent's run never gets it.

## Where they live

In `~/.beluga/projects.json`, under `scripts` and the project's main folder: `mergeMethod` and `prTemplate`, next to `prPrompt` (your instructions). Set them with `workbench.setPrSettings`.
