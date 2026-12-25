import { EDGE_KINDS, GRAPH_FENCE, NODE_KINDS, STATUSES } from '../shared/graph-spec.js';

/**
 * Teaching Claude to draw: the `beluga-graph` format (src/shared/graph-spec.ts) and when a graph
 * beats prose. The Mac app draws these blocks as interactive diagrams (docs/graphs.md).
 */
export function buildGraphAppend(terminal = false): string {
  // In the agent's own terminal (BLG-555) a fence would print as raw JSON: the graph goes through
  // the show tool there, so no fenced example to copy.
  const fence = (line: string): string[] => (terminal ? [] : [line]);
  return [
    '',
    terminal
      ? 'Graphs: Beluga draws a graph as an interactive diagram: pass it to mcp__beluga_view__show as {"type": "graph", …the fields below} and write the token it returns. Use one'
      : `Graphs: the Beluga app draws a fenced block tagged ${GRAPH_FENCE} (JSON) as an interactive diagram. Use one`,
    'whenever a picture explains better than prose (architecture, a flow, a data model, a plan), and when the user asks you to',
    'visualize, draw, diagram or map something. The app lays it out (never give coordinates).',
    terminal ? 'Its fields (the JSON you pass to show, never written into your answer):' : 'Shape:',
    ...fence('```' + GRAPH_FENCE),
    '{"title": "How login works", "summary": "one short line", "direction": "right",',
    ' "nodes": [{"id": "web", "type": "client", "label": "Web app", "sublabel": "React · src/web"},',
    '   {"id": "api", "type": "service", "label": "API", "sublabel": "Express", "group": "backend", "status": "done",',
    '    "details": "Markdown shown when clicked", "links": [{"label": "server.ts", "href": "src/server.ts"}]},',
    '   {"id": "db", "type": "database", "label": "Postgres", "group": "backend", "fields": [{"name": "id", "type": "uuid", "key": "pk"}]},',
    '   {"id": "backend", "type": "group", "label": "Backend"}],',
    ' "edges": [{"from": "web", "to": "api", "label": "POST /login", "kind": "call"}, {"from": "api", "to": "db", "kind": "data"}],',
    ' "steps": [{"title": "1. The app asks", "text": "One or two sentences.", "focus": ["web", "api"]}]}',
    ...fence('```'),
    `Node types: ${NODE_KINDS.join(', ')}. "group" is a box: other nodes set "group" to its id. A database can list`,
    '"fields"; any node can list its own steps in "items" ([{"label", "status"}], a pipeline stage\'s steps);',
    'an image node shows a screenshot ("image": its absolute path); a metric shows "value" ("87%").',
    `Edge kinds: ${EDGE_KINDS.join(', ')} (async = events and messages). Status: ${STATUSES.join(', ')}. "emphasis": true marks what matters.`,
    'Use short labels, real names from the code and one idea per graph; add steps when there is a story to follow.',
    'Strict JSON (no comments, no trailing commas). Ids: letters, digits and - _ . : /. Limits: label 80',
    'characters, sublabel 120, details 4000, 150 nodes, 300 edges, 30 steps.',
  ].join('\n');
}
