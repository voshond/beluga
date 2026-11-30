# Agent UI (experimental)

Your agent can draw a small interactive screen in an answer or a report: cards, tabs, a form, a
decision, tables, charts and diagrams. It writes the screen in [OpenUI Lang](https://github.com/thesysdev/openui),
and the Mac app draws it in Beluga's look. It is off until you turn it on in
**Settings › Experimental › Agent UI** (`openui` in `src/shared/experiments.ts`). The spike that
chose this design is BLG-154; this feature is BLG-156.

## What your agent writes

A fenced block named `beluga-ui`. OpenUI's own inline mode names it `openui-lang`, and Beluga draws
that name the same (`src/shared/agent-ui.ts`):

````
```beluga-ui
root = Stack([ask])
ask = NeedsYouCard("Migrate the database?", "The schema changed in #147.", [now, later])
now = Choice("Migrate in place now", "About 2 minutes of downtime")
later = Choice("Wait for the weekend")
```
````

Each block stands alone. The agent writes the whole program in every block, never only the
statements that changed.

## The library

The window renders with react-ui's `openuiLibrary` as is, extended in
`packages/mac/src/components/openui/library.ts`:

- `Table`, `BarChart`, `LineChart`, `AreaChart` and `PieChart` keep react-ui's props, but Beluga's
  `ViewBlock` draws them (`view-parts.tsx`). They sort, search, export and turn into a chart as any
  `beluga-view` does.
- Fixed compositions (`fixed.ts`, `fixed-parts.tsx`) are things Beluga always shows one way.
  The agent gives data only:
  - `Graph` is drawn by Beluga's ELK `GraphBlock`. A diagram is always a `Graph`, never text.
  - `MetricTiles` is the stats view.
  - `NeedsYouCard` is a decision with 2 to 4 choices, and an optional answer of your own.
  - `SentinelRunSummary` is the head of a sentinel run report.
- They can go in a `Card`, a `TabItem`'s content and an `AccordionItem`'s content, as well as in
  the root `Stack`.

All 91 parts render. The prompt teaches a chosen set of 48 (`TAUGHT`): layout, text, tables and
charts, form fields, buttons, tags and the fixed compositions. That costs about 7,000 input tokens
per run (the spike measured 7,182). Parts it does not teach still draw when an agent writes them.

## Actions

UI an agent writes can do two things only:

| Action | On your own agent's answer | On anyone else's answer, or in a document |
|---|---|---|
| `@ToAssistant("…")`, a `NeedsYouCard` choice | sends the message at once | puts the message in your message box |
| `@OpenUrl("https://…")` | opens through Beluga's link opener | the same |

- A button in a `Form` sends what you filled in under its message, one `field: value` line each.
- A message never starts with `/`, so a button can't run a Beluga command.
- `@OpenUrl` opens `http` and `https` links only.
- The renderer gets no `toolProvider`, so `Query`, `Mutation` and `@Run` never run. The prompt
  turns them off, with `$variables` and the built-in functions.

## How it is drawn

- `AgentUi.tsx` is the small part the chat (`chat/Markdown.tsx`) and the document reader
  (`components/markdown/MarkdownDoc.tsx`) load. It loads `AgentUiBlock.tsx`, which holds OpenUI
  and react-ui (about 1.6 MB), the first time a block shows. The window's first load stays the same.
- While the agent still writes the block, it shows "Drawing a screen…". A block that does not parse
  shows what is wrong and its source, as a `beluga-view` does. Parts the parser had to leave out
  are listed under the drawing.
- The look comes from Beluga's tokens only, with no `ThemeProvider`. `openui-theme.css` maps
  react-ui's `--openui-*` variables to `tokens.css`, so light, dark and every Beluga theme follow.
  `openui-type.css` sets react-ui's font shorthands to Beluga's font at a 13px base. react-ui's own
  styles load from its layered build, inside `@layer openui`, so every Beluga style wins over them.
- What the agent wrote is never translated (`translate="no"`). Beluga's own words around it are.

## The prompt

The daemon imports no React. `scripts/agent-ui-prompt.ts` builds the taught library's prompt in
Node and writes it to `src/agent/agent-ui-library.generated.ts`. `src/agent/agent-ui-prompt.ts`
puts Beluga's rules in front of it. Your own runs get it while Agent UI is on, never the terminal
view. After you change the library or update `@openuidev/*`, run:

```sh
npm run prompt:agent-ui
```

`tests/agent-ui.test.ts` fails while the checked-in file is out of date.

The prompt uses OpenUI's inline mode with `toolCalls`, `bindings` and `builtinFunctions` off.
react-ui's group notes that teach switched-off features (`@Set`, `@Count`, `$state`, query
results) are dropped.

## No telemetry

- `@openuidev/lang-core` has a `postinstall` script that sends an install event to PostHog. Beluga
  stops it in two ways:
  - `packages/mac/package.json` denies it in `allowScripts` (npm 12 skips dependency
    install scripts that are not allowed; older npm ignores the field).
  - `OPENUI_TELEMETRY_DISABLED=1` is set in every workflow and script that installs packages, and
    in the worktree setup command.
- `tests/agent-ui.test.ts` fails when a workflow or script installs packages without the flag.
- lang-core's runtime telemetry never runs in a browser window, is opt-in in Node, and Beluga's
  content security policy blocks its host.
- In development, `react-lang` loads OpenUI's inspector from a CDN. `vite.config.ts` aliases
  `@openuidev/devtools` to `components/openui/no-devtools.ts`, in development and in the build.

## Phone

The phone shows a block as a code chip (`src/companion/strip.ts`). Drawing it natively is BLG-158.

## Updating react-ui

react-ui is 0.x and can break on a minor update. After an update:

1. Run `npm run prompt:agent-ui` and read the diff of the generated prompt.
2. Check that the overridden parts' props still match `view-parts.tsx`.
3. Check `openui-type.css` against react-ui's `openui-defaults.css`.
4. Draw a dashboard, a form and a `NeedsYouCard` in light and dark.
