/** Agent UI blocks (docs/agent-ui.md): OpenUI Lang an agent writes in a fence. Browser-safe. */

export const AGENT_UI_FENCE = 'beluga-ui';
/** OpenUI's own inline-mode fence, drawn the same. */
export const OPENUI_FENCE = 'openui-lang';

export const isAgentUiFence = (lang: string | undefined): boolean => lang === AGENT_UI_FENCE || lang === OPENUI_FENCE;

/** What a button may send: never a /command. */
export const agentUiMessage = (text: string): string => text.trim().replace(/^\/+\s*/, '');

type FieldState = { readonly value?: string | number | boolean | readonly (string | number)[] | null };
export type AgentUiFormState = Readonly<Record<string, Readonly<Record<string, FieldState>> | string | number | boolean | null>>;

const fieldText = (value: FieldState['value']): string => (Array.isArray(value) ? value.join(', ') : String(value ?? '')).trim();

/** What the user filled in a form, as lines under the message it sends. */
export const agentUiFormLines = (state: AgentUiFormState | undefined, form: string | undefined): string => {
  const fields = form ? state?.[form] : undefined;
  if (!fields || typeof fields !== 'object') return '';
  return Object.entries(fields)
    .map(([name, field]) => [name, fieldText(field?.value)] as const)
    .filter(([, text]) => text)
    .map(([name, text]) => `${name}: ${text}`)
    .join('\n');
};

export const agentUiLink =(url: unknown): string | undefined => (typeof url === 'string' && /^https?:\/\/\S+$/i.test(url.trim()) ? url.trim() : undefined);
