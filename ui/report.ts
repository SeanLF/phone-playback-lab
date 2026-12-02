// Readable results for a timed test page: why it failed (if it did), headline figures, then every planned
// step (first picture, each jump) as a row from the start: waiting, measuring with its clock, or its
// time as a bar on one shared scale (a waterfall). The raw log (for the Mac) sits collapsed below.
//
// The page runs while ui/measure.ts times video on the main thread, so it stays quiet: pulses are CSS,
// the measuring clock is one text node written at most 4 times a second, and it stops the moment
// its step reports. It learns when a step starts from measure()'s own User Timing marks ("load",
// "jump N"), so measuring is untouched.
import { html, nothing, render, type TemplateResult } from 'lit-html';
import { styleMap } from 'lit-html/directives/style-map.js';
import { $ } from './dom.ts';
import type { LabEvent } from './events.ts';
import { fmtClock, fmtMs } from './format.ts';
import type { Reporter } from './measure.ts';
import { send } from './send.ts';

// The test id tools/run.ts gave this page (?r=), so the Mac never mistakes a dying page's events for
// this run's; '-' when the page was opened by hand.
const TEST = new URLSearchParams(location.search).get('r') || '-';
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
}

// A reported step: ms < 0 means no picture.
interface Result {
  ms: number;
  note: string;
}

const sk = html`<span class="sk" aria-hidden="true"></span>`;
const tile = (label: string, ms: number | null, over: boolean) =>
  html`<div><dt>${label}</dt><dd class=${ms !== null && ms < 0 ? 'bad' : nothing}>${ms === null ? (over ? '–' : sk) : fmtMs(ms)}</dd></div>`;

const bar = (ms: number, max: number) =>
  html`<span class="bar" aria-hidden="true" style=${styleMap(ms >= 0 ? { '--w': `${Math.max(2, (ms / max) * 100)}%` } : {})}></span>`;

export function createReport(seeks: number[], main: HTMLElement = $('main')): Report {
  send({ type: 'test-build', test: TEST, build: LAB_BUILD });
  let targets = seeks;
  // Index 0 is the first picture, i the i-th jump.
  const results: Result[] = [];
  const lines: string[] = [];
  let active: { index: number; since: number } | null = null;
  let end: { ok: true } | { ok: false; reason: string } | null = null;

  const name = (i: number) => (i === 0 ? 'First picture' : `Jump to ${fmtClock(targets[i - 1] ?? 0)}`);
  const waiting = (i: number) =>
    html`<tr class="waiting"><th scope="row">${name(i)}</th><td>${end ? 'Not measured' : i === results.length ? 'Next' : ''}</td></tr>`;
  const row = (i: number, max: number): TemplateResult => {
    const r = results[i];
    if (r)
      return html`<tr class="made"><th scope="row">${name(i)}${r.note ? html`<span class="note">${r.note}</span>` : nothing}${bar(r.ms, max)}</th>
        <td class=${r.ms < 0 ? 'bad' : nothing}>${fmtMs(r.ms)}</td></tr>`;
    if (active?.index === i && !end)
      return html`<tr class="measuring"><th scope="row"><i class="live" aria-hidden="true"></i>${name(i)}<span class="note now">Measuring…</span></th>
        <td><span class="elapsed" role="timer" aria-live="off"></span></td></tr>`;
    return waiting(i);
  };
  // Only what the remote's pill can't say: why the test failed.
  const state = () => (end && !end.ok ? html`<p class="state failed" role="alert">Failed: ${end.reason}</p>` : nothing);

  const view = () => {
    const jumps = results.slice(1).map((r) => r.ms);
    const ok = jumps.filter((x) => x >= 0).sort((a, b) => a - b);
    const typical = ok[Math.floor((ok.length - 1) / 2)] ?? null;
    const slowest = jumps.includes(-1) ? -1 : (ok.at(-1) ?? null);
    const max = Math.max(1000, ...results.map((r) => r.ms));
    const over = end !== null;
    return html`
      ${state()}
      <section aria-labelledby="summary-h">
        <h2 id="summary-h" class="sr">Summary</h2>
        <dl class="tiles">${tile('First picture', results[0]?.ms ?? null, over)}${tile('Typical jump', typical, over)}${tile('Slowest jump', slowest, over)}</dl>
      </section>
      <section aria-labelledby="results-h">
        <h2 id="results-h" class="sr">Steps</h2>
        <table class="results steps"><tbody>${[0, ...targets.map((_, i) => i + 1)].map((i) => row(i, max))}</tbody></table>
      </section>
      <details>
        <summary>Details</summary>
        <ol class="log" role="log" aria-live="off">${lines.map((l) => html`<li>${l}</li>`)}</ol>
      </details>
    `;
  };
  const draw = () => render(view(), main);

  // The measuring step's clock: one text node, 4 times a second, only while a step is measuring.
  let clock = 0;
  const stopClock = () => {
    clearInterval(clock);
    clock = 0;
  };
  const writeClock = () => {
    const el = main.querySelector('.elapsed');
    if (el && active) el.textContent = fmtMs(performance.now() - active.since);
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
    send(
      jump ? { type: 'step-start', test: TEST, step, jump, agoMs } : { type: 'step-start', test: TEST, step, agoMs },
    );
  };
  new PerformanceObserver((list) => {
    for (const m of list.getEntries()) {
      const j = /^jump (\d+)$/.exec(m.name);
      if (m.name === 'load') {
        begin(0, m.startTime);
        started('load', m.startTime);
      } else if (j) {
        begin(Number(j[1]), m.startTime);
        started('jump', m.startTime, Number(j[1]));
      }
    }
  }).observe({ type: 'mark', buffered: true });

  const result = (i: number, ms: number, note = '') => {
    results[i] = { ms, note };
    if (active?.index === i) {
      active = null;
      stopClock();
    }
  };
  const emit = (event: LabEvent, line: string) => {
    lines.push(line);
    draw();
    send(event);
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
    start(e) {
      targets = e.jumps;
      result(0, e.firstFrameMs ?? -1);
      emit(
        { ...e, test: TEST },
        `startup ${e.arm} firstFrameMs=${e.firstFrameMs ?? -1} duration=${e.duration.toFixed(1)} clock=${e.clock}`,
      );
    },
    seek(e) {
      const ms = e.ms ?? -1;
      result(results.length, ms, Math.abs(e.landed - e.to) > 1 ? `Landed at ${fmtClock(e.landed)}` : '');
      emit(
        { ...e, test: TEST },
        `jump to=${e.to} ms=${ms} advanceMs=${e.advanceMs ?? -1} landed=${e.landed.toFixed(2)} clock=${e.clock}`,
      );
    },
  };
}
