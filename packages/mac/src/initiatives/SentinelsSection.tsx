import type { InitiativeView } from '@beluga/core/initiatives/model.js';
import { type ActionItem } from '../components/SpecMenu.js';
import { Button, Empty } from '../components/ui.js';
import { useActions } from '../lib/actions.js';
import { useClock } from '../lib/window-active.js';
import { Latest, WatchRow } from '../sentinel/SentinelRows.js';
import { useSentinelActions, useSentinelState } from '../sentinel/use-sentinel.js';
import { PickMenu } from '../tasks/PickMenu.js';
import { ROLE_LABEL, latestRunsOf, sentinelsOf } from './initiative-sentinels.js';
import { Section } from './InitiativeParts.js';
import { useInitiativeActions } from './use-initiatives.js';

/** An initiative's sentinels (its check-in, follow-ups, success, and the ones you link): their rows and what came back, as Sentinel's page shows them. */
export const SentinelsSection = ({ item }: { item: InitiativeView }) => {
  const a = useInitiativeActions();
  const sa = useSentinelActions();
  const actions = useActions();
  const state = useSentinelState();
  const now = useClock(true, 30_000);
  const shown = sentinelsOf(item, state);
  const own = new Set((item.sentinels ?? []).filter((x) => x.role !== 'linked').map((x) => x.id));
  const linked = (item.sentinels ?? []).filter((x) => x.role === 'linked').map((x) => x.id);
  const choices = state.items.filter((x) => !own.has(x.id)).map((x) => ({ value: x.id, label: x.name }));
  const link = (id: string, on: boolean): Promise<void | undefined> => a.act(() => a.api.linkSentinel(item.slug, id, on));
  const handlePick = (id: string): void => void link(id, !linked.includes(id));
  const handleNew = (): void => actions.run({ type: 'view', view: { kind: 'sentinel', making: true, forInitiative: item.slug } });
  const unlink = (id: string): ActionItem[] => [{ label: 'Unlink From Initiative', icon: 'x', separate: true, onSelect: () => void link(id, false) }];
  if (!state.enabled) return <Empty icon="sentinel" title="Sentinels need the Beluga app" detail="Open the Beluga app to run them." />;
  const aside = (
    <>
      <PickMenu<string> label="Link a sentinel" choices={choices} chosen={linked} onPick={handlePick} multiple actions={[{ label: 'New Sentinel…', icon: 'plus', onSelect: handleNew }]} align="end">
        <Button size="small" variant="quiet" icon="link">
          Link Sentinel…
        </Button>
      </PickMenu>
      <Button size="small" icon="plus" onClick={handleNew}>
        New Sentinel…
      </Button>
    </>
  );
  return (
    <>
      <Section title="Sentinels" aside={aside}>
        {shown.length ? (
          <div role="table" aria-label={`Sentinels of ${item.name}`}>
            {shown.map(({ sentinel, role }) => (
              <WatchRow key={sentinel.id} item={sentinel} state={state} now={now} a={sa} badge={ROLE_LABEL[role]} {...(role === 'linked' ? { extra: unlink(sentinel.id) } : {})} />
            ))}
          </div>
        ) : (
          <Empty icon="sentinel" title="No sentinels yet" detail="Make one for this initiative, or link one you have. Its runs and reports show here." />
        )}
      </Section>
      <Latest latest={latestRunsOf(shown, state)} now={now} a={sa} />
    </>
  );
};
