import { describe, expect, it } from 'vitest';
import { Store, initialState } from '../src/core/store.js';
import { addLinks, answerFits, linksIn, parsePromptMarker, ttyAnswer } from '../src/core/prompts/model.js';
import { PromptService } from '../src/core/prompts/service.js';
import { watchToolPrompts } from '../src/core/toolbox/prompts.js';
import { promptItems } from '../src/companion/prompt-needs.js';
import { allNeeds } from '../src/companion/needs-you.js';
import { createPromptToolDefs } from '../src/agent/prompt-tools.js';
import type { PtyExit } from '../src/terminal/pty-host.js';

const setup = () => {
  const store = new Store(initialState('room'));
  return { store, prompts: new PromptService({ store, now: () => 1000 }) };
};

/** A PTY that takes output from the test and keeps what Beluga typed into it. */
const fakePty = () => {
  const data: Array<(d: string) => void> = [];
  const exits: Array<(exit: PtyExit) => void> = [];
  const typed: string[] = [];
  const pty = {
    running: true,
    onData: (fn: (d: string) => void) => (data.push(fn), () => undefined),
    onExit: (fn: (exit: PtyExit) => void) => (exits.push(fn), () => undefined),
    write: (d: string) => void typed.push(d),
  };
  return {
    pty,
    typed,
    print: (d: string) => data.forEach((fn) => fn(d)),
    exit: () => {
      pty.running = false;
      exits.forEach((fn) => fn({ code: 0 }));
    },
  };
};

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('parsePromptMarker', () => {
  it('reads a flat marker into a prompt', () => {
    expect(parsePromptMarker('::beluga prompt {"title":"Pick one","input":"select","options":["claude",{"label":"codex","description":"OpenAI"}]}')).toEqual({
      spec: { title: 'Pick one', content: '', input: { type: 'select', options: [{ label: 'claude' }, { label: 'codex', description: 'OpenAI' }] } },
    });
  });

  it('defaults to OK only and keeps `when`', () => {
    expect(parsePromptMarker('\x1b[32m::beluga prompt {"title":"Go","when":"Paste code"}\x1b[0m\r')).toEqual({ spec: { title: 'Go', content: '', input: { type: 'none' } }, when: 'Paste code' });
  });

  it('says what is wrong with a broken one', () => {
    expect(parsePromptMarker('::beluga prompt {nope}')).toEqual({ error: 'The prompt marker is not valid JSON.' });
    expect(parsePromptMarker('::beluga prompt {"title":"x","input":"select"}')).toEqual({ error: 'A select prompt needs options.' });
  });

  it('skips lines that are not a marker', () => {
    expect(parsePromptMarker('echo ::beluga prompt {"title":"x"}')).toBeUndefined();
    expect(parsePromptMarker('::beluga status=success done')).toBeUndefined();
  });
});

describe('links and answers', () => {
  it('finds links in output, an OSC 8 hyperlink included', () => {
    const line = 'visit:\r\n\x1b]8;;https://claude.ai/oauth/authorize?a=1\x07https://claude.ai/oauth/authorize?a=1\x1b]8;;\x07.';
    expect(linksIn(line)).toEqual(['https://claude.ai/oauth/authorize?a=1']);
  });

  it('keeps each link once, newest last', () => {
    expect(addLinks(['https://a', 'https://b'], ['https://a', 'https://c'])).toEqual(['https://b', 'https://a', 'https://c']);
  });

  it('types the answer the way a terminal program reads it', () => {
    expect(ttyAnswer({ type: 'text' }, { kind: 'value', value: 'abc' })).toBe('abc\r');
    expect(ttyAnswer({ type: 'none' }, { kind: 'value', value: '' })).toBe('\r');
    expect(ttyAnswer({ type: 'confirm' }, { kind: 'value', value: 'no' })).toBe('n\r');
    expect(ttyAnswer({ type: 'secret' }, { kind: 'cancelled' })).toBe('\x03');
  });

  it('takes only an option for a select, yes or no for a confirm', () => {
    expect(answerFits({ type: 'select', options: [{ label: 'claude' }] }, 'codex')).toBe(false);
    expect(answerFits({ type: 'confirm' }, 'yes')).toBe(true);
    expect(answerFits({ type: 'confirm' }, 'maybe')).toBe(false);
  });
});

describe('PromptService', () => {
  it('puts a prompt in the state and answers with the value', async () => {
    const { store, prompts } = setup();
    const asked = prompts.ask({ title: 'Code?', content: '', input: { type: 'secret' } }, { kind: 'agent', channel: 'ws:1', agent: 'your Claude' });
    expect(store.getState().prompts.map((p) => p.id)).toEqual([asked.id]);
    prompts.answer(asked.id, 's3cret');
    await expect(asked.answer).resolves.toEqual({ kind: 'value', value: 's3cret' });
    expect(store.getState().prompts).toEqual([]);
    expect(JSON.stringify(store.getState())).not.toContain('s3cret');
  });

  it('cancels, and refuses an answer once it is closed or one that does not fit', async () => {
    const { prompts } = setup();
    const asked = prompts.ask({ title: 'Which?', content: '', input: { type: 'select', options: [{ label: 'a' }] } }, { kind: 'agent', channel: 'ws:1', agent: 'your Claude' });
    expect(() => prompts.answer(asked.id, 'b')).toThrow('not one of the choices');
    prompts.cancel(asked.id);
    await expect(asked.answer).resolves.toEqual({ kind: 'cancelled' });
    expect(() => prompts.answer(asked.id, 'a')).toThrow('already answered');
  });
});

describe('watchToolPrompts', () => {
  const origin = { termKey: 'toolbox:p:t', tool: 'Re-login gateway' };

  it('opens a marker prompt and types the answer into the run', async () => {
    const { store, prompts } = setup();
    const run = fakePty();
    watchToolPrompts(run.pty, prompts, origin);
    run.print('::beluga prompt {"title":"Name?","input":"text"}\r\n');
    const [prompt] = store.getState().prompts;
    expect(prompt).toMatchObject({ title: 'Name?', origin: { kind: 'tool', ...origin } });
    prompts.answer(prompt!.id, 'mia');
    await settle();
    expect(run.typed).toEqual(['mia\r']);
  });

  it('waits for `when`, then shows the links and the last lines', async () => {
    const { store, prompts } = setup();
    const run = fakePty();
    watchToolPrompts(run.pty, prompts, origin);
    run.print('::beluga prompt {"when":"Paste code here","title":"Sign in","input":"secret"}\r\n');
    run.print('If the browser didn\'t open, visit:\r\n\x1b]8;;https://claude.ai/oauth/x\x07https://claude.ai/oauth/x\x1b]8;;\x07\r\n');
    expect(store.getState().prompts).toEqual([]);
    run.print('Paste code here if prompted > ');
    const [prompt] = store.getState().prompts;
    expect(prompt?.links).toEqual(['https://claude.ai/oauth/x']);
    expect(prompt?.output).toContain('Paste code here if prompted >');
    prompts.answer(prompt!.id, 'code#123');
    await settle();
    expect(run.typed).toEqual(['code#123\r']);
  });

  it('keeps an open prompt up to date with new links', () => {
    const { store, prompts } = setup();
    const run = fakePty();
    watchToolPrompts(run.pty, prompts, origin);
    run.print('::beluga prompt {"when":"Enter this one-time code","title":"Codex"}\r\n2. Enter this one-time code\r\n');
    run.print('   https://auth.openai.com/codex/device\r\n');
    expect(store.getState().prompts[0]?.links).toEqual(['https://auth.openai.com/codex/device']);
  });

  it('cancels its open prompts when the run ends, typing nothing', async () => {
    const { store, prompts } = setup();
    const run = fakePty();
    watchToolPrompts(run.pty, prompts, origin);
    run.print('::beluga prompt {"title":"OK?","input":"confirm"}\n');
    run.exit();
    await settle();
    expect(store.getState().prompts).toEqual([]);
    expect(run.typed).toEqual([]);
  });

  it('shows a broken marker as a dialog that says so', () => {
    const { store, prompts } = setup();
    const run = fakePty();
    watchToolPrompts(run.pty, prompts, origin);
    run.print('::beluga prompt {"title":"x","input":"select"}\n');
    expect(store.getState().prompts[0]).toMatchObject({ title: 'A prompt from this tool is broken', content: 'A select prompt needs options.' });
  });
});

describe('promptItems', () => {
  it('is a Needs You card for each input, a secret masked', () => {
    const { store, prompts } = setup();
    const agent = { kind: 'agent' as const, channel: 'ws:1', agent: 'your Claude' };
    prompts.ask({ title: 'Code', content: 'Paste it', input: { type: 'secret' } }, agent);
    prompts.ask({ title: 'Which', content: '', input: { type: 'select', options: [{ label: 'claude' }, { label: 'codex' }] } }, agent);
    prompts.ask({ title: 'Sure?', content: '', input: { type: 'confirm' } }, agent);
    const [secret, select, confirm] = promptItems(store.getState().prompts);
    expect(secret).toMatchObject({ kind: 'question', secret: true, freeText: true, from: 'your Claude', answer: { method: 'prompts.answer', slot: [1], text: true } });
    expect(select?.choices?.map((c) => c.label)).toEqual(['claude', 'codex']);
    expect(confirm?.actions.map((a) => a.label)).toEqual(['Yes', 'No', 'Cancel']);
    expect(allNeeds(store.getState()).filter((n) => n.id.startsWith('prompt:'))).toHaveLength(3);
  });
});

describe('prompt_user', () => {
  it('asks and answers with the value, ok, or cancelled', async () => {
    const answers = [{ kind: 'value' as const, value: 'yes' }, { kind: 'value' as const, value: '' }, { kind: 'cancelled' as const }];
    const [def] = createPromptToolDefs({ ask: () => Promise.resolve(answers.shift()!) });
    const text = async (args: Record<string, string>) => ((await def!.handler({ content: '', ...args } as never, {})).content[0] as { text: string }).text;
    expect(await text({ title: 'Deploy?', input: 'confirm' })).toBe('yes');
    expect(await text({ title: 'Read this', input: 'none' })).toBe('ok');
    expect(await text({ title: 'Name', input: 'text' })).toBe('cancelled');
  });

  it('refuses a select with no options', async () => {
    const [def] = createPromptToolDefs({ ask: () => Promise.resolve({ kind: 'cancelled' }) });
    const result = await def!.handler({ title: 'Pick', content: '', input: 'select' } as never, {});
    expect(result.isError).toBe(true);
  });
});

describe('the Mac dialog’s rules', () => {
  it('labels Submit by the input and sends what each means', async () => {
    const { submitLabelOf, canSubmitPrompt, submitValueOf } = await import('../packages/mac/src/dialogs/prompt-model.js');
    const select = { type: 'select' as const, options: [{ label: 'claude' }] };
    expect([submitLabelOf({ type: 'none' }), submitLabelOf({ type: 'confirm' }), submitLabelOf(select)]).toEqual(['OK', 'Yes', 'Submit']);
    expect(canSubmitPrompt(select, '')).toBe(false);
    expect(canSubmitPrompt(select, 'claude')).toBe(true);
    expect(canSubmitPrompt({ type: 'text' }, '')).toBe(true);
    expect([submitValueOf({ type: 'none' }, 'x'), submitValueOf({ type: 'confirm' }, ''), submitValueOf({ type: 'secret' }, 'pw')]).toEqual(['', 'yes', 'pw']);
  });
});
