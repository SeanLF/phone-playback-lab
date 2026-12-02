// The lab's server, on 127.0.0.1:47099 (loopback only; Tailscale Serve fronts it), apps from server/lab.ts:
//   /events  typed events in (POST) and out live (GET, Server-Sent Events); server/events.ts
//   /ctl/…   the phones' control streams and the control plane (oRPC, rounds); server/control.ts
//   /…       the files in www/, Range support, bad link on video, one request event per video request; server/files.ts
// Bad-link start values: DELAY_MS, JITTER_MS, SLOW_PCT, BW_KBPS; link.set changes them live.
// LAB_PORT and LAB_CTL_PORT run a second instance beside the live one (tools/run.ts reads LAB_PORT).
import { fileURLToPath } from 'node:url';
import { serve } from '@hono/node-server';
import type { Link } from './server/files.ts';
import { lab } from './server/lab.ts';

const here = (p: string) => fileURLToPath(new URL(p, import.meta.url));
const env = (k: string) => Number(process.env[k] || 0);
const PORT = env('LAB_PORT') || 47099;
const CTL_PORT = env('LAB_CTL_PORT') || 47100;
const link: Link = {
  delayMs: env('DELAY_MS'),
  jitterMs: env('JITTER_MS'),
  slowPct: env('SLOW_PCT'),
  bwKbps: env('BW_KBPS'),
};

const { app, control } = lab({ repo: here('.'), www: here('./www/'), runs: here('./runs/'), link });

serve({ fetch: app.fetch, port: PORT, hostname: '127.0.0.1' }, () =>
  console.log(`serving www/ on 127.0.0.1:${PORT}, link ${JSON.stringify(link)}`),
);
serve({ fetch: control.fetch, port: CTL_PORT, hostname: '127.0.0.1' }, () =>
  console.log(`control routes also on 127.0.0.1:${CTL_PORT}`),
);
