import { describe, expect, it } from 'vitest';
import { computeWaves, type Issue, renderPlan } from './plan-graph-model.ts';

function issue(number: number, blockedBy: number[] = []): Issue {
  return { number, title: `Issue ${number}`, state: 'OPEN', blockedBy, statusColor: null };
}

describe('computeWaves', () => {
  it('uses the deepest open blocker and omits closed issues', () => {
    const closed = { ...issue(6, [4]), state: 'CLOSED' } as const;
    const issues = [issue(5, [6]), issue(4, [1, 3, 6]), issue(3, [2]), issue(2, [1]), closed, issue(1)];
    expect(computeWaves(issues).map(({ number, wave, blockedBy }) => [number, wave, blockedBy])).toEqual([
      [1, 1, []],
      [5, 1, []],
      [2, 2, [1]],
      [3, 3, [2]],
      [4, 4, [1, 3]],
    ]);
  });

  it('handles waves beyond the pre-existing options', () => {
    const issues = [issue(1), issue(2, [1]), issue(3, [2]), issue(4, [3]), issue(5, [4])];
    expect(computeWaves(issues).at(-1)?.wave).toBe(5);
  });

  it('identifies an open cycle whose waves cannot be computed', () => {
    expect(() => computeWaves([issue(1, [2]), issue(2, [1])])).toThrow('#1 → #2 → #1');
  });
});

describe('renderPlan', () => {
  it('renders waves, Project status colors, safe labels and arrows from blocker to blocked', () => {
    const issues = [
      { ...issue(2, [1]), title: 'Handle "quotes", `code` & <tags> #35;\n```', statusColor: 'YELLOW' },
      { ...issue(1), title: 'Start here', statusColor: 'BLUE' },
      { ...issue(3), state: 'CLOSED' } as const,
    ];
    const body = renderPlan(computeWaves(issues));
    expect(body).toBe(renderPlan(computeWaves(issues.toReversed())));
    expect(body).toContain('subgraph wave1["Wave 1"]\n    i1["#1 Start here"]\n  end');
    expect(body).toContain(
      'subgraph wave2["Wave 2"]\n    i2["#2 Handle #34;quotes#34;, #96;code#96; #38; #60;tags#62; #35;35; #96;#96;#96;"]',
    );
    expect(body).toContain('i1 --> i2');
    expect(body).toContain('style i1 fill:#bfdbfe');
    expect(body).toContain('style i2 fill:#fef08a');
    expect(body).not.toContain('i3');
  });

  it('gives an empty plan a valid issue body', () => {
    expect(renderPlan(computeWaves([]))).toBe('No open issues.\n');
  });
});
