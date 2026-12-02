// sws/index.html: the Service Worker test (ui/sws.ts) as a page of its own, in the remote's iframe or
// opened by hand. Its video is freed when the test ends or, if the remote moves on first, when the page goes.
import { $ } from './dom.ts';
import { run } from './sws.ts';

const test = run($('main'), new URLSearchParams(location.search));
document.title = test.title;
addEventListener('pagehide', () => test.stop(), { once: true });
