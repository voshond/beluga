import { type ComponentRenderer, defineComponent } from '@openuidev/react-lang';
import { z } from 'zod';

/**
 * Beluga's fixed compositions (docs/agent-ui.md): things the app always shows one way. Schemas
 * only, so Node can build the prompt from them; the window passes the real renderers.
 */

const STATUS = z.enum(['todo', 'active', 'review', 'done', 'blocked', 'failed', 'idle']);

const graphNode = z.object({
  id: z.string(),
  label: z.string(),
  type: z.enum(['client', 'service', 'database', 'queue', 'storage', 'external', 'actor', 'function', 'file', 'decision', 'note', 'task']).optional(),
  sublabel: z.string().optional(),
  status: STATUS.optional(),
});
const graphEdge = z.object({ from: z.string(), to: z.string(), label: z.string().optional(), kind: z.enum(['flow', 'call', 'data', 'async', 'depends', 'blocks']).optional() });
const metric = z.object({ label: z.string(), value: z.union([z.number(), z.string()]), unit: z.string().optional(), delta: z.number().optional(), trend: z.array(z.number()).optional() });
const choice = z.object({ label: z.string(), description: z.string().optional(), tone: z.enum(['main', 'danger', 'plain']).optional() });
const runStep = z.object({ label: z.string(), status: STATUS, note: z.string().optional() });

export type GraphNodeProps = z.infer<typeof graphNode>;
export type GraphEdgeProps = z.infer<typeof graphEdge>;
export type MetricProps = z.infer<typeof metric>;
export type ChoiceProps = z.infer<typeof choice>;
export type RunStepProps = z.infer<typeof runStep>;

const leaf = <T extends z.ZodObject>(name: string, description: string, props: T) => defineComponent({ name, description, props, component: () => null });

const GraphNode = leaf('GraphNode', 'One box of a Graph. type is its shape and color.', graphNode);
const GraphEdge = leaf('GraphEdge', 'An arrow of a Graph, from one node id to another.', graphEdge);
const Metric = leaf('Metric', 'One number with its label. delta is the change (negative is down); trend is a few past values for a sparkline.', metric);
const Choice = leaf('Choice', 'One answer of a NeedsYouCard. Picking it sends its label to the agent.', choice);
const RunStep = leaf('RunStep', 'One step of a sentinel run.', runStep);

const graph = z.object({ title: z.string(), nodes: z.array(GraphNode.ref), edges: z.array(GraphEdge.ref), direction: z.enum(['right', 'down']).optional() });
const metricTiles = z.object({ items: z.array(Metric.ref) });
const needsYouCard = z.object({ title: z.string(), detail: z.string(), choices: z.array(Choice.ref), freeText: z.boolean().optional() });
const sentinelRunSummary = z.object({ name: z.string(), status: z.enum(['ok', 'failed', 'waiting', 'skipped']), when: z.string(), duration: z.string(), headline: z.string(), steps: z.array(RunStep.ref) });

export type FixedRenderers = {
  readonly Graph: ComponentRenderer<z.infer<typeof graph>>;
  readonly MetricTiles: ComponentRenderer<z.infer<typeof metricTiles>>;
  readonly NeedsYouCard: ComponentRenderer<z.infer<typeof needsYouCard>>;
  readonly SentinelRunSummary: ComponentRenderer<z.infer<typeof sentinelRunSummary>>;
};

const nothing = () => null;
export const NO_FIXED_RENDERERS: FixedRenderers = { Graph: nothing, MetricTiles: nothing, NeedsYouCard: nothing, SentinelRunSummary: nothing };

export const fixedParts = (r: FixedRenderers) => ({
  leaves: [GraphNode, GraphEdge, Metric, Choice, RunStep],
  wholes: [
    defineComponent({ name: 'Graph', description: 'An architecture, flow or pipeline diagram. Beluga lays it out; never give coordinates.', props: graph, component: r.Graph }),
    defineComponent({ name: 'MetricTiles', description: 'A row of number tiles. Use for 2 to 6 headline numbers.', props: metricTiles, component: r.MetricTiles }),
    defineComponent({ name: 'NeedsYouCard', description: 'A decision that waits for the user: a title, what it is about, and 2 to 4 choices. Use it whenever you need a decision before you go on.', props: needsYouCard, component: r.NeedsYouCard }),
    defineComponent({ name: 'SentinelRunSummary', description: 'The head of a sentinel run report: its name, how it ended, when, the one-line finding, and its steps.', props: sentinelRunSummary, component: r.SentinelRunSummary }),
  ],
});

export const FIXED_RULES = [
  'Fixed compositions (MetricTiles, NeedsYouCard, SentinelRunSummary, Graph) are how this app always shows those things. When one fits, use it. Do not rebuild it from Stack, Card and text.',
  'A decision for the user is a NeedsYouCard, never a row of loose buttons.',
  'A diagram is a Graph. Never draw one with text or nested cards.',
];
