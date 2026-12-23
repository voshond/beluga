import { describe, expect, it } from 'vitest';
import { planPlace } from '../packages/mac/src/layout/project-rows.js';

describe('where a plan’s row goes (BLG-20)', () => {
  const groups = [
    { name: 'Calendar', projects: [{ id: 'api' }, { id: 'cal' }, { id: 'desk' }] },
    { name: 'Other', projects: [{ id: 'web' }] },
  ];

  it('a one-repo plan: under its project, even in a group', () => {
    expect(planPlace({ projectId: 'api' }, groups)).toEqual({ project: 'api' });
    expect(planPlace({ projectId: 'api', repos: ['api'] }, groups)).toEqual({ project: 'api' });
  });

  it('a plan across repos all in one group: under the group', () => {
    expect(planPlace({ projectId: 'cal', repos: ['cal', 'api', 'desk'] }, groups)).toEqual({ group: 'Calendar' });
  });

  it('its repos in different groups, or one not in any: under its primary', () => {
    expect(planPlace({ projectId: 'api', repos: ['api', 'web'] }, groups)).toEqual({ project: 'api' });
    expect(planPlace({ projectId: 'api', repos: ['api', 'loose'] }, groups)).toEqual({ project: 'api' });
    expect(planPlace({ projectId: 'api', repos: ['api', 'cal'] }, [])).toEqual({ project: 'api' });
  });
});
