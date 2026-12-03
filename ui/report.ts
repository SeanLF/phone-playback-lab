// Readable results for a timed test page: why it failed (if it did), headline figures, then every planned
// step (first picture, each jump) as a row from the start, with a placeholder, a clock while measuring,
// or a result on a fixed scale. The raw log (for the Mac) sits collapsed below.
//
// The page runs while ui/measure.ts times video on the main thread, so it stays quiet: pulses are CSS,
// the measuring clock is one text node written at most 4 times a second, blank for a step's first half
// second, and it stops the moment its step reports. It learns when a step starts from measure()'s own User Timing marks ("load",
// "jump N"), so measuring is untouched.
import { html, nothing, render } from 'lit-html';
import { styleMap } from 'lit-html/directives/style-map.js';
import { $ } from './dom.ts';
import type { LabEvent } from './events.ts';
import { fmtClock, fmtMs } from './format.ts';
import type { Reporter } from './measure.ts';
import { send } from './send.ts';

// The page sources this page was built from (rolldown.config.ts); sent first, so the Mac can tell a
// stale page (an old build, or one Safari kept in its cache) from the round's.
declare const LAB_BUILD: string;

export interface Report extends Reporter {
  // A note for the Mac's debug log and the page's details list; not a result.
  log(line: string): void;
  // Every jump is done.
  done(): void;
  // The test can't go on; jumps not yet made count as failed, with this reason.
  fail(reason: string): void;
  // The test is gone from the screen (the remote unmounted it): from now on the report sends and shows
  // nothing, as a page replaced by the next one would, and a result reported to it throws, so the test's
  // measure() stops at its next step instead of marking jumps beside the next test in the same document.
  close(): void;
}

// A reported step: ms < 0 means no picture.
interface Result {
  ms: number;
  note: string;
}

const sk = html`<span class="sk" aria-hidden="true"></span><span class="sr">Pending</span>`;
const tile = (label: string, ms: number | null, over: boolean) =>
  html`<div><dt>${label}</dt><dd class=${ms !== null && ms < 0 ? 'bad' : nothing}>${ms === null ? (over ? '–' : sk) : fmtMs(ms)}</dd></div>`;

const BAR_LIMIT_MS = 2_000;
const CLOCK_AFTER_MS = 500;
const barWidth = (ms: number) => `${Math.max(0, Math.min(100, (ms / BAR_LIMIT_MS) * 100))}%`;

function stepContent(result: Result | undefined, measuring: boolean, pending: boolean) {
  if (result) return { state: 'made', note: result.note, value: fmtMs(result.ms) };
  if (measuring)
    return {
      state: 'measuring',
      note: 'Measuring…',
      value: html`<span class="elapsed" role="timer" aria-live="off"></span>`,
    };
  if (pending) return { state: 'waiting', note: '', value: sk };
  return { state: 'unmeasured', note: '', value: 'Not measured' };
}

// test: the test id the runner gave the page (?r=), so the Mac never mistakes a dying page's events for
// this run's; '-' when the page was opened by hand.
export function createReport(seeks: number[], test: string, main: HTMLElement = $('main')): Report {
  const TEST = test || '-';
  // Timing marks from before this report belong to an earlier test in the same document (ui/remote.ts
  // runs tests without an iframe one after another).
  const since = performance.now();
  let closed = false;
  const post = (event: LabEvent) => {
    if (!closed) send(event);
  };
  post({ type: 'test-build', test: TEST, build: LAB_BUILD });
  let targets = seeks;
  // Index 0 is the first picture, i the i-th jump.
  const results: Result[] = [];
  const lines: string[] = [];
  let active: { index: number; since: number } | null = null;
  let end: { ok: true } | { ok: false; reason: string } | null = null;

  const row = (label: string, index: number | null) => {
    const r = results[index ?? -1];
    const { state, note, value } = stepContent(r, active?.index === index && !end, index !== null && !end);
    const ms = r?.ms ?? -1;
    return html`<tr class=${state}>
      <th scope="row"><span class="step-name">${label}</span>
        <span class="note">${note}</span>
        <span class="track" aria-hidden="true"><span class="bar" ?data-capped=${ms > BAR_LIMIT_MS}
          style=${styleMap({ '--w': barWidth(ms) })}></span></span>
      </th>
      <td class=${r && ms < 0 ? 'bad' : nothing}>${value}</td>
    </tr>`;
  };
  // Only what the remote's pill can't say: why the test failed.
  const state = () => (end && !end.ok ? html`<p class="state failed" role="alert">Failed: ${end.reason}</p>` : nothing);

  const view = () => {
    const jumps = results.slice(1).map((r) => r.ms);
    const ok = jumps.filter((x) => x >= 0).sort((a, b) => a - b);
    const typical = ok[Math.floor((ok.length - 1) / 2)] ?? null;
    const slowest = jumps.includes(-1) ? -1 : (ok.at(-1) ?? null);
    const over = end !== null;
    // When the duration rules out requested jumps, leave their slots in place as not measured.
    const planned = targets.length < seeks.length ? seeks : targets;
    let jump = 1;
    const rows = planned.map((target) =>
      row(`Jump to ${fmtClock(target)}`, target === targets[jump - 1] ? jump++ : null),
    );
    return html`
      ${state()}
      <section aria-labelledby="summary-h">
        <h2 id="summary-h" class="sr">Summary</h2>
        <dl class="tiles">${tile('First picture', results[0]?.ms ?? null, over)}${tile('Typical jump', typical, over)}${tile('Slowest jump', slowest, over)}</dl>
      </section>
      <section aria-labelledby="results-h">
        <h2 id="results-h" class="sr">Steps</h2>
        <table class="results steps">
          <caption>Bars top out at ${fmtMs(BAR_LIMIT_MS)}</caption>
          <colgroup><col><col class="step-value"></colgroup>
          <tbody>${row('First picture', 0)}${rows}</tbody>
        </table>
      </section>
      <details>
        <summary>Details</summary>
        <ol class="log" role="log" aria-live="off">${lines.map((l) => html`<li>${l}</li>`)}</ol>
      </details>
    `;
  };
  const draw = () => render(view(), main);

  // The measuring step's clock: one text node, 4 times a second, only while a step is measuring. Blank
  // until the step has run CLOCK_AFTER_MS: on Wi-Fi a step often ends within 250 ms, and a number written
  // at its start would sit there frozen near 0 ms until the result.
  let clock = 0;
  const stopClock = () => {
    clearInterval(clock);
    clock = 0;
  };
  const writeClock = () => {
    const el = main.querySelector('.elapsed');
    if (!el || !active) return;
    const ms = performance.now() - active.since;
    el.textContent = ms < CLOCK_AFTER_MS ? '' : fmtMs(ms);
  };
  const begin = (index: number, since: number) => {
    if (end || results[index]) return;
    active = { index, since };
    draw();
    writeClock();
    stopClock();
    clock = window.setInterval(writeClock, 250);
  };
  // Each timer's start also goes to the Mac, so its live clock counts from the same moment.
  const started = (step: 'load' | 'jump', at: number, jump?: number) => {
    const agoMs = Math.max(0, Math.round(performance.now() - at));
    post(
      jump ? { type: 'step-start', test: TEST, step, jump, agoMs } : { type: 'step-start', test: TEST, step, agoMs },
    );
  };
  const marks = new PerformanceObserver((list) => {
    for (const m of list.getEntries()) {
      if (m.startTime < since) continue;
      const j = /^jump (\d+)$/.exec(m.name);
      if (m.name === 'load') {
        begin(0, m.startTime);
        started('load', m.startTime);
      } else if (j) {
        begin(Number(j[1]), m.startTime);
        started('jump', m.startTime, Number(j[1]));
      }
    }
  });
  marks.observe({ type: 'mark', buffered: true });

  const result = (i: number, ms: number, note = '') => {
    results[i] = { ms, note };
    if (active?.index === i) {
      active = null;
      stopClock();
    }
  };
  const emit = (event: LabEvent, line: string) => {
    if (closed) return;
    lines.push(line);
    draw();
    post(event);
  };
  const stopped = () => {
    if (closed) throw new Error('The test was stopped.');
  };
  const finish = (e: NonNullable<typeof end>) => {
    end = e;
    active = null;
    stopClock();
  };
  draw();
  return {
    log(line) {
      emit({ type: 'debug', src: 'page', test: TEST, line }, line);
    },
    done() {
      finish({ ok: true });
      emit({ type: 'test-done', test: TEST }, 'Done');
    },
    fail(reason) {
      const text = reason.slice(0, 300);
      finish({ ok: false, reason: text });
      emit({ type: 'test-failed', test: TEST, reason: text }, `Failed: ${text}`);
    },
    close() {
      closed = true;
      active = null;
      stopClock();
      marks.disconnect();
    },
    start(e) {
      stopped();
      targets = e.jumps;
      result(0, e.firstFrameMs ?? -1);
      emit(
        { ...e, test: TEST },
        `startup ${e.arm} firstFrameMs=${e.firstFrameMs ?? -1} duration=${e.duration.toFixed(1)} clock=${e.clock}`,
      );
    },
    seek(e) {
      stopped();
      // No frame callback but the drawn video changed: show that time and say where it came from (#29).
      const fallback = e.ms === null && e.canvasMs != null;
      const ms = e.ms ?? e.canvasMs ?? -1;
      const landed = Math.abs(e.landed - e.to) > 1 ? `Landed at ${fmtClock(e.landed)}` : '';
      result(results.length, ms, fallback ? 'From the video drawn, no frame callback' : landed);
      emit(
        { ...e, test: TEST },
        `jump to=${e.to} ms=${e.ms ?? -1} canvasMs=${e.canvasMs ?? -1} advanceMs=${e.advanceMs ?? -1} landed=${e.landed.toFixed(2)} clock=${e.clock}`,
      );
    },
  };
}
