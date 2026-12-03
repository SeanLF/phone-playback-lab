// sws/listen/: a file through the Service Worker, as the test page plays it, for a person to listen to (#15: does
// sound through the worker stall?). Sound on, native controls, nothing measured, nothing reported, never stopped by
// the page. Same query as the test page for the file and variant:
//   ?src=media/FILE&seg=2&exact=1&tail=exact&index=early
import { $ } from './dom.ts';
import { playlist, workerControls } from './sws.ts';

const q = new URLSearchParams(location.search);
const v = document.createElement('video');
for (const [k, value] of Object.entries({ 'aria-label': 'Video', playsinline: '', controls: '' }))
  v.setAttribute(k, value);
v.muted = false;
const player = document.createElement('div');
player.className = 'player';
player.append(v);
$('main').append(player);

if (await workerControls(() => false)) v.src = playlist(q);
