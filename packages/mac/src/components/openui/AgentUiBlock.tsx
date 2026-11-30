import '@openuidev/react-ui/layered/styles/index.css';
import './openui-theme.css';
import './openui-type.css';
import { type ActionEvent, BuiltinActionType, Renderer, createParser } from '@openuidev/react-lang';
import { memo, useMemo } from 'react';
import { type AgentUiFormState, agentUiFormLines, agentUiLink, agentUiMessage } from '@beluga/shared/agent-ui.js';
import { CodeLines } from '../markdown/CodeLines.js';
import { t } from '../../i18n/index.js';
import { FIXED_RENDERERS } from './fixed-parts.js';
import { buildLibrary } from './library.js';
import { VIEW_RENDERERS } from './view-parts.js';
import { AgentUiDrawing, type AgentUiProps } from './AgentUi.js';
import v from '../views/views.module.css';
import o from './openui.module.css';

const library = buildLibrary(FIXED_RENDERERS, VIEW_RENDERERS);
const parser = createParser(library.toJSONSchema());

const problemOf = (meta: ReturnType<typeof parser.parse>['meta']): string => {
  const first = meta.errors[0];
  if (first) return `${first.component}${first.path}: ${first.message}`;
  if (meta.unresolved.length) return `${meta.unresolved.join(', ')} ${meta.unresolved.length === 1 ? 'is' : 'are'} never defined`;
  return 'there is no root = … statement';
};

function AgentUiBlock({ code, live = false, onMessage, onOpenUrl }: AgentUiProps) {
  const parsed = useMemo(() => parser.parse(code), [code]);

  const handleAction = (event: ActionEvent): void => {
    if (event.type === BuiltinActionType.OpenUrl) {
      const url = agentUiLink(event.params.url);
      if (url) onOpenUrl(url);
      return;
    }
    if (event.type !== BuiltinActionType.ContinueConversation) return;
    const fields = agentUiFormLines(event.formState as AgentUiFormState | undefined, event.formName);
    const message = agentUiMessage([event.humanFriendlyMessage, fields].filter(Boolean).join('\n\n'));
    if (message) onMessage(message);
  };

  if (live && (parsed.meta.incomplete || !parsed.root)) return <AgentUiDrawing />;
  if (!parsed.root) {
    return (
      <figure className={v.cardError} data-state="error">
        <figcaption>
          {t('Can’t show this:')} {problemOf(parsed.meta)}
        </figcaption>
        <CodeLines text={code} />
      </figure>
    );
  }
  const dropped = live ? [] : parsed.meta.errors;
  return (
    <div className={o.block} data-agent-ui="">
      <div className={o.surface} translate="no">
        <Renderer response={code} library={library} isStreaming={live} toolProvider={null} onAction={handleAction} />
      </div>
      {dropped.length ? (
        <div className={o.warnings} role="note">
          {t('Left out:')} {dropped.map((e) => `${e.component}${e.path} (${e.message})`).join('; ')}
        </div>
      ) : null}
    </div>
  );
}

// The chat hands new callbacks on every render; only the block's text and liveness redraw it.
export default memo(AgentUiBlock, (a, b) => a.code === b.code && a.live === b.live);
