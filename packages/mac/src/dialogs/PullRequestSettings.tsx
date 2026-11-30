import { useState } from 'react';
import type { MergeMethod } from '@beluga/workspaces/pr.js';
import { TextArea } from '../components/FormSheet.js';
import { Button, Segmented } from '../components/ui.js';
import { useApi, useApp } from '../lib/beluga.js';
import { MERGE_METHODS } from '../lib/pr-checks.js';
import { Group, Row } from './settings-controls.js';
import r from './review-guide.module.css';

type MethodChoice = MergeMethod | 'last';

const SHORT: Record<MergeMethod, string> = { squash: 'Squash', merge: 'Merge Commit', rebase: 'Rebase' };

const METHOD_OPTIONS: ReadonlyArray<{ value: MethodChoice; label: string; hint: string }> = [
  { value: 'last', label: 'Last Used', hint: 'The way you last merged on this computer' },
  ...MERGE_METHODS.map((m) => ({ value: m.method, label: SHORT[m.method], hint: m.hint })),
];

const TEMPLATE_PLACEHOLDER = '## What\n2 to 4 bullets on what changed.\n\n## Why\nOne or two sentences on the problem it solves.';

/**
 * A project's own pull request settings, kept in Beluga per project and never in the repository: how
 * they merge (the Merge buttons, the phone and your agent use it) and the description template every
 * pull request your agent writes there follows, in place of the global format. Below them, your own
 * standing instructions (Create PR's "Use these for every pull request") and beluga.json's.
 */
export function PullRequestSettings({ projectId }: { projectId: string }) {
  const api = useApi();
  const scripts = useApp((st) => st.projects.find((p) => p.id === projectId)?.scripts);
  const savedTemplate = scripts?.prTemplate ?? '';
  const savedInstructions = scripts?.yourPrPrompt ?? '';
  const [template, setTemplate] = useState(savedTemplate);
  const [instructions, setInstructions] = useState(savedInstructions);
  const method: MethodChoice = scripts?.mergeMethod ?? 'last';

  const handleMethod = (next: MethodChoice): void => void api.workbench.setPrSettings(projectId, { mergeMethod: next === 'last' ? null : next });
  const handleSaveTemplate = (): void => void api.workbench.setPrSettings(projectId, { prTemplate: template });
  const handleClearTemplate = (): void => {
    setTemplate('');
    void api.workbench.setPrSettings(projectId, { prTemplate: '' });
  };
  const handleSaveInstructions = (): void => void api.workbench.setPrInstructions(projectId, instructions);

  return (
    <>
      <Group title="Merging">
        <Row label="Merge method" detail="The Merge button, the phone and your agent merge this project’s pull requests this way. Last Used keeps the way you last merged.">
          <Segmented label="Merge method" value={method} options={METHOD_OPTIONS} onChange={handleMethod} radio size="small" />
        </Row>
      </Group>
      <Group title="Description template">
        <Row label={savedTemplate ? 'This project’s template' : 'Global format'} detail="Every pull request your agent writes here follows it, from Create PR or from a chat, in place of the global format and any skill’s. Empty: the global format. Kept in Beluga, never in the repository." />
        <div className={r.prompt}>
          <TextArea value={template} onChange={setTemplate} mono rows={10} placeholder={TEMPLATE_PLACEHOLDER} aria-label="The description template for this project’s pull requests" />
          <div className={r.actions}>
            <Button variant="quiet" onClick={() => void api.workbench.editPrPrompt()}>
              Global PR Instructions…
            </Button>
            {savedTemplate ? <Button onClick={handleClearTemplate}>Use the Global Format</Button> : null}
            <Button disabled={template.trim() === savedTemplate} onClick={handleSaveTemplate}>
              Save
            </Button>
          </div>
        </div>
      </Group>
      <Group title="Your instructions">
        <Row label="For every pull request here" detail="Added after the template, e.g. “open it as a draft” or “add screenshots”. Create PR’s “Use these for every pull request” saves here too." />
        <div className={r.prompt}>
          <TextArea value={instructions} onChange={setInstructions} rows={4} placeholder="None" aria-label="Your instructions for every pull request in this project" />
          <div className={r.actions}>
            <Button disabled={instructions.trim() === savedInstructions} onClick={handleSaveInstructions}>
              Save
            </Button>
          </div>
        </div>
        {scripts?.prPrompt ? <Row label="From beluga.json" detail={scripts.prPrompt} /> : null}
      </Group>
    </>
  );
}
