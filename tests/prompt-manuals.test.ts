import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { createBoardToolDefs } from '../src/agent/board-tools.js';
import { PREVIEW_FORMAT, buildPreviewAppend } from '../src/agent/preview-prompt.js';
import { createPreviewTools } from '../src/agent/preview-tools.js';
import { createPlanTools } from '../src/agent/plan-tools.js';
import type { ToolSuite } from '../src/agent/tool-kit.js';
import type { BoardTools, PlanTools, PreviewTools } from '../src/agent/types.js';
import { VIEW_FORMAT, buildViewAppend } from '../src/agent/view-prompt.js';
import { ViewShelf, createViewTools } from '../src/agent/view-tools.js';
import { definePrompt } from '../src/core/board/prompt.js';

/** The long formats sit on the tools' arguments, not in every run's prompt; and no agent is asked for an estimate. */

const schemaOf = (tools: ToolSuite['tools'], name: string): string => JSON.stringify(z.toJSONSchema(z.object(tools.find((t) => t.name === name)!.inputSchema)));

const quoted = (text: string): string => JSON.stringify(text).slice(1, -1);

describe('formats on the tools', () => {
  it('the show tool carries the view format, and the prompt does not', () => {
    expect(schemaOf(createViewTools(new ViewShelf(), '/tmp').tools, 'show')).toContain(quoted(VIEW_FORMAT));
    expect(buildViewAppend()).not.toContain(VIEW_FORMAT);
    expect(buildViewAppend()).toContain('mcp__beluga_view__show');
  });

  it('check_preview carries the preview format, and the prompt does not', () => {
    expect(schemaOf(createPreviewTools({} as PreviewTools).tools, 'check_preview')).toContain(quoted(PREVIEW_FORMAT));
    expect(buildPreviewAppend()).not.toContain(PREVIEW_FORMAT);
    expect(buildPreviewAppend()).toContain('mcp__beluga_preview__check_preview');
  });
});

describe('estimates', () => {
  it('no board or plan tool takes one, and planning does not ask for one', () => {
    const tools = [...createBoardToolDefs({} as BoardTools), ...createPlanTools({} as PlanTools).tools];
    for (const t of tools) expect(`${t.description}${schemaOf(tools, t.name)}`, t.name).not.toMatch(/estimate/i);
    expect(definePrompt(false)).not.toMatch(/estimate/i);
  });
});
