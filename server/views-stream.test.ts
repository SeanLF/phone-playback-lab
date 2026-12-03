// The Mac describes the phone's screens as views on the control stream: one when it connects, one at each
// change as a round runs (server/screens.ts), seen here through the fake remote.
import { afterEach, describe, expect, it } from 'vitest';
import { parseView, type View } from '../ui/view.ts';
import { round, start, stopAll, until } from './lab-harness.ts';

afterEach(stopAll);

type Words = Extract<View, { part: 'pill' | 'text' }>;
// A screen's pill text, panda pose and line.
const words = (json: string) => {
  const r = parseView(json);
  if (!r.ok || r.view.part !== 'stack') throw new Error(`not a screen: ${json}`);
  return r.view.children.map((c) => ('pose' in c ? c.pose : (c as Words).text));
};
const READY = ['Ready', 'idle', 'Ready'];
const DONE = ['Done · 1 runs', 'cheer', 'Round done'];

describe('the view event', () => {
  it('sends the Ready screen when a phone connects', async () => {
    const l = await start();
    const f = await l.phone();
    await until(
      async () => f.views,
      (v) => v.length > 0,
    );
    expect(words(f.views[0] ?? '')).toEqual(READY);
  });

  it('follows a round: planned, running, done', async () => {
    const l = await start();
    const f = await l.phone();
    const [error] = await round(l, ['sws/index.html?fake=300']);
    expect(error).toBeNull();
    await until(
      async () => f.views,
      (v) => v.some((j) => words(j)[0] === DONE[0]),
    );
    const seen = f.views.map(words);
    expect(seen[0]).toEqual(READY);
    expect(seen).toContainEqual(['1 tests planned', 'measuring', 'Testing']);
    expect(seen.at(-1)).toEqual(DONE);
    // Each push is a change: no screen is sent twice in a row.
    for (const [i, s] of seen.entries()) if (i) expect(s).not.toEqual(seen[i - 1]);
  });

  it('sends a phone that connects later the screen as it is then', async () => {
    const l = await start();
    const first = await l.phone();
    await round(l, ['sws/index.html?fake=300']);
    await until(
      async () => first.views,
      (v) => v.some((j) => words(j)[0] === DONE[0]),
    );
    const late = await l.phone('awake', { id: 'second' });
    await until(
      async () => late.views,
      (v) => v.length > 0,
    );
    expect(words(late.views[0] ?? '')).toEqual(DONE);
  });
});
