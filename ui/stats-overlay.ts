// "Stats for nerds" over a video: what is playing, how much is buffered ahead, how fast bytes come, what the
// Service Worker is fetching, dropped frames and the last jump's time to picture. Top-left, monospace,
// translucent; tap or click toggles it; ?stats=1 starts it open. Styles: www/sw-stats.css.
//
// Cheap by construction: the rows are built once and only their text nodes change, at most four times a
// second and only while open; it reads video.buffered and getVideoPlaybackQuality(), never layout.
// Every browser API is feature-detected: a row the browser can't fill is left out, never shown as zero.
import { Throughput } from './load-progress.ts';
import type { SwStat } from './sw-stats-protocol.ts';

const TICK_MS = 250;

type Row = 'video' | 'audio' | 'ahead' | 'speed' | 'ttfb' | 'fetching' | 'dropped' | 'jump';
const LABELS: Record<Row, string> = {
  video: 'Video',
  audio: 'Audio',
  ahead: 'Buffered ahead',
  speed: 'Download now',
  ttfb: 'Last TTFB',
  fetching: 'Fetching',
  dropped: 'Dropped frames',
  jump: 'Last jump',
};

const mb = (n: number) => (n / 1e6).toFixed(1);
const int = new Intl.NumberFormat('en');

/** Seconds buffered from currentTime to the end of the range holding it (0 when it sits in none). */
export function bufferedAhead(ranges: TimeRanges, t: number): number {
  for (let i = 0; i < ranges.length; i++)
    if (ranges.start(i) <= t + 0.05 && t < ranges.end(i)) return Math.max(0, ranges.end(i) - t);
  return 0;
}

export interface StatsOverlay {
  /** One message from the Service Worker. */
  feed(m: SwStat): void;
  /** The last jump's time to picture, when the page measures it itself (e.g. ui/measure.ts). */
  noteJump(ms: number): void;
  readonly el: HTMLElement;
}

export function mountStatsOverlay(v: HTMLVideoElement, host: HTMLElement, open = false): StatsOverlay {
  const el = document.createElement('div');
  el.className = 'sw-stats';
  el.setAttribute('role', 'button');
  el.tabIndex = 0;
  el.setAttribute('aria-label', 'Playback statistics');
  const chip = document.createElement('span');
  chip.className = 'chip';
  chip.textContent = 'Stats';
  const dl = document.createElement('dl');
  dl.className = 'rows';
  const cells = {} as Record<Row, { dt: HTMLElement; dd: HTMLElement; text: Text }>;
  for (const k of Object.keys(LABELS) as Row[]) {
    const dt = document.createElement('dt');
    dt.textContent = LABELS[k];
    const dd = document.createElement('dd');
    const text = document.createTextNode('');
    dd.append(text);
    dt.hidden = true;
    dd.hidden = true;
    dl.append(dt, dd);
    cells[k] = { dt, dd, text };
  }
  el.append(chip, dl);
  host.append(el);

  // Only what the Service Worker said; the element's own APIs are read on each tick.
  const s = {
    video: null as string | null,
    audio: null as string | null,
    size: null as string | null,
    ttfb: null as number | null,
    seg: null as number | null,
    bytes: [] as number[],
    held: new Map<number, number>(),
    jumpMs: null as number | null,
  };
  const speed = new Throughput();

  const set = (k: Row, value: string | null) => {
    const c = cells[k];
    const hide = value === null;
    if (c.dd.hidden !== hide) {
      c.dt.hidden = hide;
      c.dd.hidden = hide;
    }
    if (value !== null && c.text.data !== value) c.text.data = value;
  };
  const quality = typeof v.getVideoPlaybackQuality === 'function';
  // Codec from the Service Worker, size as decoded (the element) or else as demuxed.
  const videoLine = () => {
    const size = v.videoWidth ? `${v.videoWidth}×${v.videoHeight}` : s.size;
    const parts = [s.video, size].filter(Boolean);
    return parts.length ? parts.join(' ') : null;
  };
  const fetchingLine = () => {
    if (s.seg === null) return null;
    const total = s.bytes[s.seg];
    if (total === undefined) return `seg ${s.seg}`;
    return `seg ${s.seg} · ${mb(Math.min(total, s.held.get(s.seg) ?? 0))} / ${mb(total)} MB`;
  };
  const paint = () => {
    set('video', videoLine());
    set('audio', s.audio);
    set('ahead', `${bufferedAhead(v.buffered, v.currentTime).toFixed(1)} s`);
    set('speed', speed.rate === null ? null : `${((speed.rate * 8) / 1000).toFixed(1)} Mbit/s`);
    set('ttfb', s.ttfb === null ? null : `${Math.round(s.ttfb)} ms`);
    set('fetching', fetchingLine());
    if (quality) {
      const q = v.getVideoPlaybackQuality();
      set('dropped', `${int.format(q.droppedVideoFrames)} of ${int.format(q.totalVideoFrames)}`);
    }
    set('jump', s.jumpMs === null ? null : `${int.format(Math.round(s.jumpMs))} ms to picture`);
  };

  let tick: ReturnType<typeof setInterval> | undefined;
  const toggle = (on: boolean) => {
    el.classList.toggle('open', on);
    el.setAttribute('aria-expanded', String(on));
    clearInterval(tick);
    tick = undefined;
    if (on) {
      paint();
      tick = setInterval(() => {
        if (!document.hidden) paint();
      }, TICK_MS);
    }
  };
  el.addEventListener('click', () => toggle(!el.classList.contains('open')));
  el.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    e.preventDefault();
    toggle(!el.classList.contains('open'));
  });
  toggle(open);
  measureJumps(v, (ms) => {
    s.jumpMs = ms;
  });

  return {
    el,
    noteJump(ms) {
      s.jumpMs = ms;
    },
    feed(m) {
      switch (m.type) {
        case 'plan':
          s.bytes = m.bytes;
          return;
        case 'segment-request':
          s.seg = m.seg;
          return;
        case 'bytes':
          s.held.set(m.seg, m.bytesSoFar);
          speed.add(m.seg, m.bytesSoFar, m.at);
          return;
        case 'request-timing':
          s.ttfb = m.ttfbMs;
          return;
        case 'media-info':
          s.video = m.videoCodec;
          s.audio = m.audioCodec;
          s.size = m.width && m.height ? `${m.width}×${m.height}` : null;
          return;
        case 'segment-ready':
          return;
      }
    },
  };
}

// Jump to first new frame, where requestVideoFrameCallback exists (Safari 15.4+, Chrome, Firefox 132+):
// 'seeking' to the first frame presented after 'seeked'. Without it the row stays out unless noteJump() fills it.
function measureJumps(v: HTMLVideoElement, done: (ms: number) => void): void {
  if (typeof v.requestVideoFrameCallback !== 'function') return;
  let t0: number | null = null;
  v.addEventListener('seeking', () => {
    t0 = performance.now();
  });
  v.addEventListener('seeked', () => {
    if (t0 === null) return;
    const from = t0;
    t0 = null;
    v.requestVideoFrameCallback((now, meta) => done((meta.presentationTime || now) - from));
  });
}
