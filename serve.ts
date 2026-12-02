// The lab's server, one Hono app on 127.0.0.1:47099 (loopback only; Tailscale Serve fronts it):
//   /events  typed events in (POST) and out live (GET, Server-Sent Events); server/events.ts
//   /ctl/…   the phone's remote control and the bad-link switch; server/ctl.ts
//   /…       the files in www/, Range support, bad link on video, one request event per video request; server/files.ts
// Bad-link start values: DELAY_MS, JITTER_MS, SLOW_PCT, BW_KBPS; POST /ctl/link changes them live.
// LAB_PORT and LAB_CTL_PORT run a second instance beside the live one (tools/run.ts reads LAB_PORT).
import { fileURLToPath } from 'node:url';
import { serve } from '@hono/node-server';
import { Hono } from 'hono';
import { ctlRoutes } from './server/ctl.ts';
import { eventRoutes } from './server/events.ts';
import { fileRoutes, type Link } from './server/files.ts';
import { allowedHosts } from './server/hosts.ts';

const here = (p: string) => fileURLToPath(new URL(p, import.meta.url));
const env = (k: string) => Number(process.env[k] || 0);
const PORT = env('LAB_PORT') || 47099;
// Tailscale Serve maps /ctl to this port; it answers the control routes, with or without the prefix.
const CTL_PORT = env('LAB_CTL_PORT') || 47100;
const link: Link = {
  delayMs: env('DELAY_MS'),
  jitterMs: env('JITTER_MS'),
  slowPct: env('SLOW_PCT'),
  bwKbps: env('BW_KBPS'),
};

const ctl = ctlRoutes(link);
const hosts = allowedHosts();
const app = new Hono();
app.use('*', hosts);
const events = eventRoutes(here('./runs/events.jsonl'));
app.route('/', events.app);
app.route('/ctl', ctl);
app.route('/', fileRoutes(here('./www/'), link, events.record));

const ctlOnly = new Hono();
ctlOnly.use('*', hosts);
ctlOnly.route('/ctl', ctl);
ctlOnly.route('/', ctl);

serve({ fetch: app.fetch, port: PORT, hostname: '127.0.0.1' }, () =>
  console.log(`serving www/ on 127.0.0.1:${PORT}, link ${JSON.stringify(link)}`),
);
serve({ fetch: ctlOnly.fetch, port: CTL_PORT, hostname: '127.0.0.1' }, () =>
  console.log(`control routes also on 127.0.0.1:${CTL_PORT}`),
);
