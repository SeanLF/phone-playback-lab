import { expect, test } from 'vitest';
import { ctlRoutes } from './ctl.ts';
import type { Link } from './files.ts';

const post = (link: Link, q: string) => ctlRoutes(link).request(`/link?${q}`, { method: 'POST' });

test('sets the link from the query; keys left out go back to 0', async () => {
  const link: Link = { delayMs: 9, jitterMs: 9, slowPct: 9, bwKbps: 9 };
  expect((await post(link, 'delayMs=300&bwKbps=15000')).status).toBe(200);
  expect(link).toEqual({ delayMs: 300, jitterMs: 0, slowPct: 0, bwKbps: 15000 });
});

test('a rejected request changes nothing', async () => {
  const link: Link = { delayMs: 1, jitterMs: 2, slowPct: 3, bwKbps: 4 };
  for (const q of ['delayMs=300&slowPct=500', 'bwKbps=Infinity', 'delayMs=-1', 'jitterMs=abc']) {
    expect((await post(link, q)).status).toBe(400);
    expect(link).toEqual({ delayMs: 1, jitterMs: 2, slowPct: 3, bwKbps: 4 });
  }
});
