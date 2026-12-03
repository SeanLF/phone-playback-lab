// The gallery of example views (www/views/): each is the JSON spec the Mac could send, checked against the catalog
// and drawn by json-render, so the same code path the phone uses shows on a desktop.
import { createRoot } from 'react-dom/client';
import { $ } from './dom.ts';
import { view } from './view-registry.tsx';
import { parseSpec } from './view-spec.ts';

const stack = (...children: string[]) => ({
  type: 'Stack',
  props: { direction: 'vertical', gap: 'md', align: 'center' },
  children,
});
const badge = (text: string, status: 'ready' | 'testing' | 'done' | 'failed' | 'offline') => ({
  type: 'Badge',
  props: { text, status },
  children: [],
});
const panda = (pose: string) => ({ type: 'Mascot', props: { pose, size: 'large' }, children: [] });
const screen = (text: string, status: 'ready' | 'testing' | 'done' | 'failed', pose: string) => ({
  root: 'screen',
  elements: { screen: stack('pill', 'panda'), pill: badge(text, status), panda: panda(pose) },
});

// Plain objects, checked below as a message from the Mac would be.
const EXAMPLES: [title: string, spec: unknown][] = [
  ['Ready', screen('Ready', 'ready', 'idle')],
  ['Testing', screen('Test 2 of 3 · Jump 1 of 1', 'testing', 'measuring')],
  ['Round done', screen('Round done · 6 tests', 'done', 'cheer')],
  ['Round done · 1 failed', screen('Round done · 1 failed', 'failed', 'worried')],
  [
    'Offline',
    {
      root: 'screen',
      elements: {
        screen: stack('pill', 'panda', 'line'),
        pill: badge('Offline', 'offline'),
        panda: panda('sleep'),
        line: {
          type: 'Text',
          props: { text: 'The Mac is not answering. This page keeps trying.', tone: 'muted' },
          children: [],
        },
      },
    },
  ],
  [
    'Diagnostic table',
    {
      root: 'card',
      elements: {
        card: {
          type: 'Card',
          props: { title: 'Start-up by arm' },
          children: ['table'],
        },
        table: {
          type: 'Table',
          props: {
            caption: 'Time to first picture and jump time by arm',
            numeric: null,
            columns: ['Arm', 'First picture (ms)', 'Jump (ms)'],
            rows: [
              ['Service Worker', 1240, 312],
              ['Plain file', 2408, 'n/a'],
              ['Hold', 980, 1507],
            ],
          },
          children: [],
        },
      },
    },
  ],
];

const gallery = $('#gallery');
for (const [title, json] of EXAMPLES) {
  const r = parseSpec(JSON.stringify(json));
  if (!r.ok) throw new Error(`${title}: ${r.why}`);
  const body = document.createElement('div');
  const section = document.createElement('section');
  section.append(Object.assign(document.createElement('h2'), { textContent: title }), body);
  gallery.append(section);
  createRoot(body).render(view(r.spec));
}
