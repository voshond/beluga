/**
 * Experimental features (Settings › Experimental): early work that's off until you turn it on,
 * except the ones in DEFAULT_ON, which are on until you turn them off. One list for the daemon (what Claude is told, what the API allows) and the screens (the pane
 * that explains each one). Browser-safe: data only.
 */

export const EXPERIMENTS = ['previews', 'routing', 'openui'] as const;
export type Experiment = (typeof EXPERIMENTS)[number];

/** Experiments that are on by default: the switch stays, as an off switch. */
export const DEFAULT_ON: readonly Experiment[] = [];

/** How the list says "off" for an experiment that is on by default ("-<id>"). */
const offMark = (id: Experiment): string => `-${id}`;

export interface ExperimentInfo {
  readonly id: Experiment;
  readonly title: string;
  /** One sentence: what it is. */
  readonly summary: string;
  /** What changes in Beluga while it's on, a line each. */
  readonly changes: readonly string[];
  /** What it costs this computer, in plain words. */
  readonly cost: string;
  /** Other words people would search Settings with. */
  readonly keywords: string;
}

export const EXPERIMENT_INFO: Readonly<Record<Experiment, ExperimentInfo>> = {
  previews: {
    id: 'previews',
    title: 'Live previews',
    summary: 'See the React components and web pages your agent builds, drawn live in the chat, and play with them there.',
    changes: [
      'Your agent can show a component it made or changed as a live preview in its answer: React, Vue or Svelte, a web page, or your own dev server.',
      'Props are filled in from the component’s own types, and you can change each one beside it. What you change is kept.',
      'Components look as in your app: its global styles, fonts and Tailwind come along, in a monorepo’s app too. Next.js, Vite, common providers (a router, React Query) and your app’s own providers, with sample data, work by themselves.',
      'Whole pages draw too: server components, with their database and backend answered by sample data. Nothing is reached.',
      'Your agent can show a component in use, with state and sample data, written in the answer itself; nothing is added to your project.',
      'Each preview can pin hover and focus, switch to a dark canvas or a phone’s width, check accessibility and save a picture.',
      'Component files in Files get a Preview view. The preview follows the file: save it and the drawing updates in place.',
    ],
    keywords: 'preview component react render storybook page html props live',
    cost: 'Each preview is built on this computer when it scrolls into view, which takes a moment of CPU and some memory. Previews from earlier in a chat rest as their last picture (kept in the worktree’s scratch folder) until you show them live. Beluga lets them go when you look away, and while this is off nothing of it runs at all.',
  },
  routing: {
    id: 'routing',
    title: 'Routed task runs',
    summary: 'Each task’s agent picks its model from the task’s size and orchestrates: it plans and reviews, and hands the legwork to smaller models.',
    changes: [
      'A task’s agent is sized from its estimate, acceptance criteria and labels: small tasks run on Sonnet, bigger ones on Opus. On Codex, the same sizes pick its default and frontier models.',
      'It cuts the task into steps and hands them to helpers on smaller models: a scout reads the code, a builder makes a step, a checker runs the checks against the criteria.',
      'It keeps what needs judgment for itself: design decisions, questions for you, the task board and the commit.',
      'A model you picked for the conversation or the agent always wins. Claude Code and Codex agents are routed; other agents run as before. Plan milestones keep their own head agent and checkers.',
    ],
    keywords: 'model routing orchestrator auto model haiku sonnet opus subagents cost workers',
    cost: 'Nothing extra runs on this computer: the same Claude Code or Codex runs the helpers. Most of the work moves to smaller models, so a task usually uses less of your plan, though a big task’s orchestrator runs on the most capable model.',
  },
  openui: {
    id: 'openui',
    title: 'Agent UI',
    summary: 'Your agent can draw small interactive screens in its answers and reports: cards, tabs, forms, decisions, tables, charts and diagrams.',
    changes: [
      'Your agent learns OpenUI Lang and can put a beluga-ui block in any answer or report. Beluga draws it in its own look.',
      'Tables, charts and diagrams in it are Beluga’s own views and graphs. Decisions, number tiles and sentinel run summaries always look the same.',
      'A button on your own agent’s answer sends its message at once. On someone else’s answer it puts the message in your message box. Links open as any other link does.',
      'Agent UI can only send a message or open a link. It never runs a tool.',
    ],
    keywords: 'openui agent ui generative ui cards forms buttons interactive blocks',
    cost: 'Each of your agent’s runs reads about 7,000 more tokens of instructions, so it uses a little more of your plan. The window loads about 2.6 MB more the first time it draws a block.',
  },
};

/**
 * Whether an experiment is on in the saved list (unknown ids from a newer Beluga are kept, never on).
 * One that is on by default is on unless the list has its off mark.
 */
export function experimentOn(enabled: readonly string[] | undefined, id: Experiment): boolean {
  if (DEFAULT_ON.includes(id)) return !enabled?.includes(offMark(id));
  return Boolean(enabled?.includes(id));
}

/** A live check of one experiment, for the daemon to hand to the code it gates (reads the prefs at each call). */
export function experimentGate(enabled: () => readonly string[] | undefined, id: Experiment): () => boolean {
  return () => experimentOn(enabled(), id);
}

/** The list with `id` turned on or off (a new list; order kept). */
export function withExperiment(enabled: readonly string[], id: Experiment, on: boolean): string[] {
  const rest = enabled.filter((e) => e !== id && e !== offMark(id));
  if (DEFAULT_ON.includes(id)) return on ? rest : [...rest, offMark(id)];
  return on ? [...rest, id] : rest;
}
