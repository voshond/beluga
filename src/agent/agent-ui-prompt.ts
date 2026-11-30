import { AGENT_UI_FENCE, OPENUI_FENCE } from '../shared/agent-ui.js';
import { AGENT_UI_LIBRARY_PROMPT } from './agent-ui-library.generated.js';

/** Agent UI (Settings › Experimental, docs/agent-ui.md): how to write a block, then the library. */
export function buildAgentUiAppend(): string {
  return (
    `\n\nAgent UI (an experimental feature the user turned on): in any answer or report you can draw a small interactive screen in a \`\`\`${AGENT_UI_FENCE} fenced block (\`\`\`${OPENUI_FENCE} works too), written in openui-lang as taught below. ` +
    'The Beluga app draws it in its own look, between the prose around it. Use one when cards, tabs, a form or a decision say more than words; plain answers stay plain. ' +
    'Buttons can do two things only. @ToAssistant("…") sends that message to you as the user’s next message (on someone else’s answer it only fills their message box). @OpenUrl("https://…") opens a link through Beluga. ' +
    'Tables, charts and graphs in a block are drawn by the same views as beluga-view and beluga-graph. For a live source or controls, keep using a beluga-view block.\n\n' +
    AGENT_UI_LIBRARY_PROMPT
  );
}
