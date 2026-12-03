import { isCompiledTemplateResult, isTemplateResult } from 'lit-html/directive-helpers.js';
import { afterEach, expect, test, vi } from 'vitest';
import { readStored } from './events.ts';
import { diag5 } from './run-diag5.fixture.ts';

const render = vi.hoisted(() => vi.fn());
vi.mock('lit-html', async (importOriginal) => ({ ...(await importOriginal<typeof import('lit-html')>()), render }));
vi.mock('./line-fill.ts', () => ({ sync: () => {} }));

// Read the generated SVG rows in order without requiring a browser in the unit test.
function markup(value: unknown): string {
  if (Array.isArray(value)) return value.map(markup).join('');
  if (isTemplateResult(value) && !isCompiledTemplateResult(value)) {
    return value.strings.reduce((out, part, i) => out + markup(value.values[i - 1]) + part);
  }
  return typeof value === 'string' || typeof value === 'number' ? String(value) : '';
}

function metroRows() {
  const page = markup(render.mock.lastCall?.[0]);
  const metro = page.match(/<svg class="metro"[\s\S]*?<\/svg>/)?.[0] ?? '';
  return [...metro.matchAll(/<g class="(?:station|stop) [^>]*data-id=([^\s>]+)[\s\S]*?<\/g>/g)].map(([row, id]) => ({
    id,
    row,
    y: Number(row.match(/class="dot"[^>]*cy=(\d+)/)?.[1]),
  }));
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

test('diag5 follows each test and clears the steps when it finishes', async () => {
  // No layout here: the label fit finds no station rows to measure.
  const main = Object.assign(new EventTarget(), { classList: { toggle: vi.fn() }, querySelectorAll: () => [] });
  const stream = new EventTarget();
  vi.useFakeTimers();
  vi.stubGlobal('document', { querySelector: (selector: string) => (selector === 'main' ? main : {}) });
  vi.stubGlobal('window', globalThis);
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false }));
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
    },
  );
  vi.stubGlobal(
    'EventSource',
    class {
      addEventListener = stream.addEventListener.bind(stream);
    },
  );
  await import('./run.ts');
  stream.dispatchEvent(new Event('open'));

  const events = readStored(diag5);
  const plan = events[0];
  expect(plan?.type).toBe('plan');
  if (plan?.type !== 'plan') throw new Error('diag5 is missing its plan');
  const stations = plan.tests.map((t) => t.test);
  expect(stations).toHaveLength(6);
  let transitions = 0;
  for (const event of events) {
    vi.setSystemTime(new Date(event.at));
    stream.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(event) }));
    if (event.type !== 'test-start' && event.type !== 'test-done') continue;

    transitions++;
    const rows = metroRows();
    const expected = stations.flatMap((id) =>
      event.type === 'test-start' && event.test === id
        ? [id, ...Array.from({ length: 6 }, (_, i) => `${id}#${i}`)]
        : [id],
    );
    expect
      .soft(
        rows.map(({ id }) => id),
        `${event.type} ${event.test}`,
      )
      .toEqual(expected);
    const positions = rows.map(({ y }) => y);
    expect.soft(positions.every((y, i) => i === 0 || y > (positions[i - 1] ?? 0))).toBe(true);
    if (event.type === 'test-done') expect.soft(markup(render.mock.lastCall?.[0])).not.toContain('Measuring');

    if (event.type === 'test-start' && event.test === stations[0]) {
      // Inspect a waiting station. The choice should expire when the active test changes.
      const click = new Event('click');
      Object.assign(click, {
        closest: () => ({ dataset: { id: stations[5] }, classList: { contains: () => true } }),
      });
      Object.defineProperty(click, 'target', { value: click });
      main.dispatchEvent(click);
      expect(metroRows().map(({ id }) => id)).toContain(`${stations[5]}#0`);
    }
  }
  expect(transitions).toBe(12);
  expect(metroRows().map(({ row }) => row.match(/class="name"[^>]*>(?:<title>[^<]*<\/title>)?([^<]+)/)?.[1])).toEqual(
    stations.map((_, i) => `Test ${i + 1} · Safari`),
  );
});
