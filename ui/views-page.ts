// The gallery of example views (www/views/): each is the JSON the Mac could send, validated by the
// schema and drawn by the renderer, so the same code path the phone will use shows on a desktop.
import * as v from 'valibot';
import { $ } from './dom.ts';
import { View } from './view.ts';
import { renderView } from './view-render.ts';

type Pill = Extract<View, { part: 'pill' }>;
type Pose = Extract<View, { part: 'mascot' }>['pose'];

const screen = (state: Pill['state'], text: string, pose: Pose, line: Extract<View, { part: 'text' }>): View => ({
  part: 'stack',
  children: [{ part: 'pill', state, text }, { part: 'mascot', pose, size: 'large' }, line],
});

// Plain objects, parsed below as a message from the Mac would be.
const EXAMPLES: [title: string, view: unknown][] = [
  ['Ready', screen('ready', 'Ready', 'idle', { part: 'text', text: 'Ready' })],
  ['Testing', screen('testing', 'Test 2 of 3 · Jump 1 of 1', 'measuring', { part: 'text', text: 'Testing' })],
  ['Round done', screen('done', 'Done · 6 runs', 'cheer', { part: 'text', text: 'Round done' })],
  [
    'Round done · 1 failed',
    screen('failed', 'Done · 6 runs', 'worried', { part: 'text', text: 'Round done · 1 failed', tone: 'bad' }),
  ],
  [
    'Offline',
    screen('offline', 'Offline', 'sleep', {
      part: 'text',
      text: 'The Mac is not answering. This page keeps trying.',
      tone: 'muted',
    }),
  ],
  [
    'Diagnostic table',
    {
      part: 'stack',
      children: [
        { part: 'text', text: 'Start-up by arm', tone: 'muted' },
        {
          part: 'table',
          caption: 'Time to first picture and jump time by arm',
          columns: ['Arm', 'First picture (ms)', 'Jump (ms)'],
          rows: [
            ['Service Worker', 1240, 312],
            ['Plain file', 2408, 'n/a'],
            ['Hold', 980, 1507],
          ],
        },
      ],
    },
  ],
];

const gallery = $('#gallery');
for (const [title, json] of EXAMPLES) {
  const body = document.createElement('div');
  const section = document.createElement('section');
  section.append(Object.assign(document.createElement('h2'), { textContent: title }), body);
  gallery.append(section);
  renderView(v.parse(View, json), body);
}
