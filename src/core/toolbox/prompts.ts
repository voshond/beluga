import type { PtyProcess } from '../../terminal/index.js';
import { toolTrailLine } from '../../workspaces/toolbox.js';
import { type PromptSpec, addLinks, linksIn, parsePromptMarker, plainOutput, ttyAnswer } from '../prompts/model.js';
import type { PromptService } from '../prompts/service.js';

type Pty = Pick<PtyProcess, 'onData' | 'onExit' | 'write' | 'running'>;

const OUTPUT_LINES = 8;

/**
 * A Toolbox run's prompts (BLG-153). A `::beluga prompt {json}` line opens one, or arms it until
 * its `when` text shows in the output. The dialog lists the links the run printed and its last
 * lines; the answer goes to the run's terminal as typed input, and the run ending cancels it.
 */
export function watchToolPrompts(pty: Pty, prompts: PromptService, origin: { readonly termKey: string; readonly tool: string }): void {
  let pending = '';
  let links: string[] = [];
  let lines: string[] = [];
  const armed: Array<{ readonly spec: PromptSpec; readonly when: string }> = [];
  const open = new Set<string>();

  const output = (): string[] => {
    const now = toolTrailLine(pending);
    return (now ? [...lines, now] : lines).slice(-OUTPUT_LINES);
  };

  const ask = (spec: PromptSpec): void => {
    const asked = prompts.ask(spec, { kind: 'tool', ...origin }, { links, output: output() });
    open.add(asked.id);
    void asked.answer.then((answer) => {
      open.delete(asked.id);
      if (pty.running) pty.write(ttyAnswer(spec.input, answer));
    });
  };

  const fire = (text: string): void => {
    const plain = plainOutput(text);
    for (const a of [...armed]) {
      if (!plain.includes(a.when)) continue;
      armed.splice(armed.indexOf(a), 1);
      ask(a.spec);
    }
  };

  const read = (line: string): void => {
    const marker = parsePromptMarker(line);
    if (marker && 'error' in marker) return ask({ title: 'A prompt from this tool is broken', content: marker.error, input: { type: 'none' } });
    if (marker?.when) return void armed.push({ spec: marker.spec, when: marker.when });
    if (marker) return ask(marker.spec);
    links = addLinks(links, linksIn(line));
    const shown = toolTrailLine(line);
    if (shown) lines = [...lines, shown].slice(-OUTPUT_LINES);
    fire(line);
  };

  pty.onData((data) => {
    const before = { links, lines, pending };
    const split = (pending + data).split(/\r?\n/);
    pending = (split.pop() ?? '').slice(-4096);
    split.forEach(read);
    links = addLinks(links, linksIn(pending));
    fire(pending);
    const changed = before.links !== links || before.lines !== lines || before.pending !== pending;
    if (changed) for (const id of open) prompts.update(id, { links, output: output() });
  });

  pty.onExit(() => {
    for (const id of [...open]) prompts.cancel(id);
  });
}
