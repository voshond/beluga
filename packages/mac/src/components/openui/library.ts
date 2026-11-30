import { type ComponentRenderer, type Library, type PromptOptions, createLibrary, defineComponent } from '@openuidev/react-lang';
import { openuiLibrary, openuiPromptOptions } from '@openuidev/react-ui/genui-lib';
import { FIXED_RULES, type FixedRenderers, NO_FIXED_RENDERERS, fixedParts } from './fixed.js';

/**
 * The agent UI library (docs/agent-ui.md): react-ui's openuiLibrary as is, with its table and
 * charts drawn by Beluga's views and the fixed compositions added. Node-safe: no JSX, no CSS.
 */

export const OVERRIDDEN = ['Table', 'BarChart', 'LineChart', 'AreaChart', 'PieChart'] as const;
export type OverrideRenderers = Readonly<Record<(typeof OVERRIDDEN)[number], ComponentRenderer<never>>>;

const NO_OVERRIDES: OverrideRenderers = { Table: () => null, BarChart: () => null, LineChart: () => null, AreaChart: () => null, PieChart: () => null };
const SLOTS = ['Card', 'TabItem.content', 'AccordionItem.content'];

export const buildLibrary = (fixed: FixedRenderers = NO_FIXED_RENDERERS, overrides: OverrideRenderers = NO_OVERRIDES): Library => {
  const theirs = openuiLibrary.components;
  const swap = (name: (typeof OVERRIDDEN)[number]) => {
    const base = theirs[name];
    if (!base) throw new Error(`react-ui has no ${name} to draw with Beluga's views`);
    return defineComponent({ name, props: base.props, description: base.description, component: overrides[name] as ComponentRenderer });
  };
  const parts = fixedParts(fixed);
  return openuiLibrary.extend({
    components: {
      override: OVERRIDDEN.map(swap),
      add: [...parts.leaves, ...parts.wholes.map((component) => ({ component, slots: SLOTS }))],
    },
  });
};

export const TAUGHT: ReadonlySet<string> = new Set([
  ...['Stack', 'Card', 'CardHeader', 'TextContent', 'MarkDownRenderer', 'Callout', 'Tabs', 'TabItem', 'Accordion', 'AccordionItem', 'Steps', 'StepsItem', 'Separator'],
  ...['Table', 'Col', 'BarChart', 'LineChart', 'AreaChart', 'PieChart', 'Series'],
  ...['Form', 'FormControl', 'Input', 'TextArea', 'Select', 'SelectItem', 'DatePicker', 'Slider', 'CheckBoxGroup', 'CheckBoxItem', 'RadioGroup', 'RadioItem', 'SwitchGroup', 'SwitchItem', 'Button', 'Buttons', 'Tag', 'TagBlock'],
  ...['Graph', 'GraphNode', 'GraphEdge', 'MetricTiles', 'Metric', 'NeedsYouCard', 'Choice', 'SentinelRunSummary', 'RunStep'],
]);

const removeOne = (lib: Library, name: string): Library | undefined => {
  try {
    return lib.extend?.({ components: { remove: [name] } });
  } catch {
    return undefined;
  }
};

/** remove() refuses a part while a prop still needs it, so the untaught ones go in passes. */
export const taughtLibrary = (full: Library = buildLibrary()): Library => {
  let lib = full;
  let left = Object.keys(full.components).filter((n) => !TAUGHT.has(n));
  for (let pass = 0; pass < 6 && left.length; pass++) {
    const stuck: string[] = [];
    for (const name of left) {
      const next = removeOne(lib, name);
      if (next) lib = next;
      else stuck.push(name);
    }
    left = stuck;
  }
  return lib;
};

export const PROMPT_OPTIONS: PromptOptions = {
  ...openuiPromptOptions,
  preamble: 'openui-lang is a declarative UI language. This is how to write it.',
  inlineMode: true,
  toolCalls: false,
  bindings: false,
  builtinFunctions: false,
  examples: [],
  additionalRules: [
    'Each block is drawn on its own. Always write the whole program in a block, never only the statements that changed.',
    'Actions are only @ToAssistant and @OpenUrl. There is no Query, Mutation, @Run, @Set or $variable here.',
    ...FIXED_RULES,
  ],
};

/** react-ui's group notes also teach what is off here ($state, @Set, @Count…): those notes go. */
const OFF_IN_NOTES = /@(?!ToAssistant\b|OpenUrl\b)[A-Z]\w*|\$[a-z]\w*|\b(Query|Mutation)\(|\bdata\.rows\b/;

const withoutOffNotes = (lib: Library): Library =>
  createLibrary({
    components: Object.values(lib.components),
    componentGroups: (lib.componentGroups ?? []).map((group) => ({ ...group, notes: (group.notes ?? []).filter((note) => !OFF_IN_NOTES.test(note)) })),
    ...(lib.root ? { root: lib.root } : {}),
  });

export const libraryPrompt = (): string => withoutOffNotes(taughtLibrary()).prompt(PROMPT_OPTIONS);
