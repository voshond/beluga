import { Suspense, lazy } from 'react';
import { Icon } from '../Icon.js';
import v from '../views/views.module.css';

/**
 * A ```beluga-ui block (docs/agent-ui.md). OpenUI and react-ui load only when a message has one,
 * so the window's first load stays as it was.
 */

export type AgentUiProps = {
  readonly code: string;
  readonly live?: boolean;
  /** A button's @ToAssistant: sends it, or puts it in the message box (the caller decides). */
  readonly onMessage: (text: string) => void;
  readonly onOpenUrl: (url: string) => void;
};

const AgentUiBlock = lazy(() => import('./AgentUiBlock.js'));

export const AgentUiDrawing = () => (
  <figure className={v.card} data-state="drawing" aria-label="Agent UI">
    <div className={v.drawing}>
      <Icon name="grid" size={14} />
      Drawing a screen…
    </div>
  </figure>
);

export const AgentUi = (props: AgentUiProps) => (
  <Suspense fallback={<AgentUiDrawing />}>
    <AgentUiBlock {...props} />
  </Suspense>
);
