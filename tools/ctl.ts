// The lab's control plane from the shell (server/control.ts lists the procedures):
//   node tools/ctl.ts round.status
//   node tools/ctl.ts round.abort
//   node tools/ctl.ts phone.reload
//   node tools/ctl.ts phone.go '{"url":"idle.html"}'
//   node tools/ctl.ts link.set '{"delayMs":300,"jitterMs":150,"bwKbps":15000}'
// The second argument is the procedure's input as JSON. Prints the result as JSON. LAB_PORT points it at
// another server instance.
import { createORPCClient } from '@orpc/client';
import { RPCLink } from '@orpc/client/fetch';
import type { ControlClient } from '../server/control.ts';

export const control = (port = Number(process.env['LAB_PORT'] || 47099)): ControlClient =>
  createORPCClient(new RPCLink({ url: `http://127.0.0.1:${port}/ctl/rpc` }));

if (import.meta.main) {
  const [path = '', input] = process.argv.slice(2);
  // Walks the client to the named procedure.
  let at: unknown = control();
  for (const key of path.split('.')) at = (at as Record<string, unknown>)[key];
  if (!/^\w+\.\w+$/.test(path) || typeof at !== 'function')
    throw new Error('usage: node tools/ctl.ts GROUP.PROCEDURE [INPUT_JSON]  (e.g. round.status)');
  const result = await (at as (input: unknown) => Promise<unknown>)(input === undefined ? {} : JSON.parse(input));
  console.log(JSON.stringify(result, null, 2));
}
