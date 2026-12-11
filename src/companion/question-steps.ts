import { type AskedQuestion, type Picked, SKIPPED_ANSWER, chosenOf, isSettled, isSkipped, questionAt, writtenAnswer } from '../shared/question-group.js';
import { runAskIn } from '../core/run-ask.js';
import type { NeedStep, NeedsYou } from './protocol.js';
import { plainLine } from './strip.js';

/**
 * An agent's questions as a needs-you item says them: the one to answer now, and (asked several at
 * once, 1.64) the ones you can go back to. Browser-safe: needs-you.ts and the phone's demo use it.
 */

const clip = (s: string, max: number): string => (s.length > max ? `${s.slice(0, max - 1)}…` : s);

/** The commands in a question's code blocks, for the detail: a run card's commands are only there. */
const commandsIn = (markdown: string): string =>
  [...markdown.matchAll(/^(`{3,}|~{3,})[^\n]*\n([\s\S]*?)(?:^\1[ \t]*$|(?![\s\S]))/gm)]
    .map((m) => m[2]!.trimEnd())
    .filter(Boolean)
    .join('\n\n');

type Asks = { readonly qid: string; readonly questions: readonly AskedQuestion[]; readonly picked: Picked };

/** `inWords`: an answer with its image links as words ("📎 image 1"). */
export function questionSteps(q: Asks, inWords: (answer: string) => string = (answer) => answer): Omit<NeedStep, 'picked' | 'given' | 'images' | 'skipped'> & Pick<NeedsYou, 'group'> {
  const { questions, picked } = q;
  // Each question you can be at (from the first), then sending the group: the last is where you are.
  const steps = questions.slice(0, questionAt(questions, picked) + 1).map((x) => questionStep(q, x, inWords));
  if (questions.length > 1 && isSettled(questions, picked)) steps.push(sendStep(q, inWords));
  const { picked: _picked, given: _given, images: _images, skipped: _skipped, ...now } = steps.at(-1)!;
  return { ...now, ...(questions.length > 1 ? { group: { of: questions.length, steps } } : {}) };
}

/** One question, with your answer so far. Asked alone, its answer is sent; in a group it's kept until you send them all. */
function questionStep({ qid, questions, picked }: Asks, x: AskedQuestion, inWords: (answer: string) => string): NeedStep {
  const alone = questions.length === 1;
  const few = alone && !x.multiSelect && x.options.length > 0 && x.options.length <= 3;
  const later = questions.slice(questions.indexOf(x) + 1);
  const chosen = [...chosenOf(picked, x)];
  const own = writtenAnswer(picked, x);
  const given = own === undefined ? undefined : inWords(own);
  // A run card (run_for_me): where it runs leads, since the commands are only in the detail.
  const run = alone && x.options.length === 0 ? runAskIn(x.question) : undefined;
  const why = run ? x.question.slice(0, Math.max(0, x.question.lastIndexOf('\n\nRun'))) : x.question;
  const title = plainLine(why || x.question, 500);
  const detail = [commandsIn(x.question), ...later.map((r) => plainLine(r.question, 1000))].filter(Boolean).join('\n');
  const taken = { join: ', ', text: true, picks: x.options.length > 0 };
  const send = (answer: string) => [qid, { kind: 'answers', answers: { [x.question]: answer } }];
  return {
    title: clip(run ? `Run ${run.on ? `on ${run.on}` : 'this'}: ${title}` : title, 500),
    ...(detail ? { detail: clip(detail, 64_000) } : {}),
    choices: x.options.slice(0, 12).map((o) => ({ label: clip(o.label, 200), ...(o.description ? { description: clip(o.description, 1000) } : {}) })),
    multi: x.multiSelect,
    freeText: true,
    actions: [
      // One question with a few options: a button each (the phone sends the rest, multi-select or words, itself).
      ...(few ? x.options.map((o) => ({ label: clip(o.label, 40), tone: 'plain' as const, method: 'questions.answer', args: send(o.label) })) : []),
      ...(alone ? [] : [{ label: 'Skip', tone: 'danger' as const, method: 'questions.pick', args: [qid, x.question, SKIPPED_ANSWER] }]),
      { label: alone ? 'Skip' : 'Skip all', tone: 'danger', method: 'questions.answer', args: [qid, { kind: 'skip' }] },
    ],
    // Several picks (joined with ", " as the Mac does) or your own words go where `slot` says.
    answer: alone
      ? { method: 'questions.answer', args: send(''), slot: [1, 'answers', x.question], ...taken, label: 'Send' }
      : { method: 'questions.pick', args: [qid, x.question, ''], slot: [2], ...taken, label: 'Next' },
    ...(chosen.length ? { picked: chosen.map((label) => clip(label, 200)) } : {}),
    ...(given !== undefined ? { given: clip(given, 4000), ...(given !== own ? { images: true } : {}) } : {}),
    ...(isSkipped(picked, x.question) ? { skipped: true } : {}),
  };
}

/** Every question of the group has an answer or was skipped: your answers, to read once more and send. */
function sendStep({ qid, questions, picked }: Asks, inWords: (answer: string) => string): NeedStep {
  const answers = Object.fromEntries(questions.map((x) => [x.question, picked[x.question]!]));
  const said = (x: AskedQuestion): string => (isSkipped(picked, x.question) ? 'Skipped' : inWords(answers[x.question]!));
  return {
    title: `Send your ${questions.length} answers?`,
    detail: clip(questions.map((x) => `${plainLine(x.question, 1000)} → ${plainLine(said(x), 4000)}`).join('\n'), 64_000),
    actions: [{ label: 'Send', tone: 'main', method: 'questions.answer', args: [qid, { kind: 'answers', answers }] }],
  };
}
