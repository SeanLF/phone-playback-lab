// The Mac gets the measurements and debug log. The phone's pill shows progress (ui/pill.ts).
import type { LabEvent } from './events.ts';
import type { Reporter } from './measure.ts';
import { send } from './send.ts';

// The page sources this page was built from (rolldown.config.ts); sent first, so the Mac can tell a
// stale page (an old build, or one Safari kept in its cache) from the round's.
declare const LAB_BUILD: string;

export interface Report extends Reporter {
  log(line: string): void;
  done(): void;
  fail(reason: string): void;
  // Once unmounted, silence the report and stop measure() when it next reports a result.
  close(): void;
}

// test: the test id the runner gave the page (?r=); '-' when the page was opened by hand.
// off: parts of the page to switch off (offParts, ui/test-media.ts): 'marks' the observer of timing marks (so no
// step-start beacons).
export function createReport(test: string, off: ReadonlySet<string> = new Set()): Report {
  const TEST = test || '-';
  // Timing marks from before this report belong to an earlier frameless test in the same document.
  const since = performance.now();
  let closed = false;
  const post = (event: LabEvent) => {
    if (!closed) send(event);
  };
  post({ type: 'test-build', test: TEST, build: LAB_BUILD });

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
        started('load', m.startTime);
      } else if (j) {
        started('jump', m.startTime, Number(j[1]));
      }
    }
  });
  if (!off.has('marks')) marks.observe({ type: 'mark', buffered: true });

  const stopped = () => {
    if (closed) throw new Error('The test was stopped.');
  };
  return {
    log(line) {
      post({ type: 'debug', src: 'page', test: TEST, line });
    },
    done() {
      post({ type: 'test-done', test: TEST });
    },
    fail(reason) {
      post({ type: 'test-failed', test: TEST, reason: reason.slice(0, 300) });
    },
    close() {
      closed = true;
      marks.disconnect();
    },
    start(e) {
      stopped();
      post({ ...e, test: TEST });
    },
    seek(e) {
      stopped();
      post({ ...e, test: TEST });
    },
    decode(e) {
      stopped();
      post({ ...e, test: TEST });
    },
  };
}
