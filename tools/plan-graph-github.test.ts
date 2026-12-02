import { describe, expect, it } from 'vitest';
import { findPlan } from './plan-graph-github.ts';

const issue = (n: number, title: string, viewerDidAuthor: boolean, isPinned = false) => ({
  id: `I${n}`,
  number: n,
  title,
  state: 'OPEN' as const,
  isPinned,
  viewerDidAuthor,
  blockedBy: { nodes: [], pageInfo: { hasNextPage: false, endCursor: null } },
});

describe('findPlan', () => {
  it('never picks a Plan issue someone else opened, even a pinned one', () => {
    expect(findPlan([issue(1, 'Plan', false, true)])).toBeUndefined();
    expect(findPlan([issue(1, 'Plan', false, true), issue(2, 'Plan', true)])?.number).toBe(2);
  });
});
