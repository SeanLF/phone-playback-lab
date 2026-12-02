// Accepts requests only for this Mac's own names: loopback, and its Tailscale name (read once at
// startup, so it isn't written in the repo). Stops DNS rebinding, where a hostile site points its
// own domain at 127.0.0.1 and the browser then treats our server as that site's origin.
import { execFileSync } from 'node:child_process';
import type { MiddlewareHandler } from 'hono';

function tailscaleName(): string | null {
  try {
    const status = JSON.parse(execFileSync('tailscale', ['status', '--json'], { encoding: 'utf8', timeout: 3000 })) as {
      Self?: { DNSName?: string };
    };
    return status.Self?.DNSName?.replace(/\.$/, '') ?? null;
  } catch {
    return null;
  }
}

export function allowedHosts(): MiddlewareHandler {
  const names = new Set(['127.0.0.1', 'localhost', '[::1]']);
  const ts = tailscaleName();
  if (ts) names.add(ts);
  console.log(`accepting hosts: ${[...names].join(', ')}`);
  return async (c, next) => {
    const host = (c.req.header('host') ?? '').replace(/:\d+$/, '').toLowerCase();
    if (!names.has(host)) return c.text('unknown host\n', 421);
    await next();
  };
}
