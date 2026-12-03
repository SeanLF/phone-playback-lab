// The lab's control plane: an oRPC router (Valibot schemas) on the Hono app, at /ctl/rpc. tools/run.ts
// and tools/ctl.ts call it with a typed client (ControlClient).
//   phone.status   every phone's state: connected (a stream open and an answer to the Mac's pings within
//                  10 s), ms since it last answered (quietMs), screen, hashes of its remote's loader (shell)
//                  and app (app)
//   phone.go       loads a page on a phone, into one slot of `of`, or with frame=0 into the remote's own
//                  document (ui/slots.ts); not during a round
//   phone.reload   reloads a phone's remote
//   link.get/set/clear   the simulated bad link; keys left out of set go back to 0; set and clear
//                  not during a round
//   round.start    runs a round (server/runner.ts) unless the preflight refuses it (REFUSED, every
//                  failing check with what to do; first it pushes a stale app to the phone and waits
//                  a few seconds for it to report the new one); it names its link: sim, or link wifi or cellular
//   round.status   the running round, the last one's outcome, the link, the phone, and what the
//                  preflight would refuse now
//   round.abort    stops the round, if any; always clears the link and idles the phone
// The phones' control streams (GET /ctl/events) are plain Server-Sent Events, which the remote opens with
// EventSource (server/phones.ts). Only the Mac's own shell calls the router: any request a browser
// makes (it sends Origin or Sec-Fetch-Site) is refused.
import type { RouterClient } from '@orpc/server';
import { ORPCError, os } from '@orpc/server';
import { RPCHandler } from '@orpc/server/fetch';
import { Hono } from 'hono';
import * as v from 'valibot';
import { pageLabel } from '../ui/arms.ts';
import { DESKTOP_REMOTE_ID, Id, MAX_DESKTOP_REMOTES, Text } from '../ui/events.ts';
import { isFrameless, MAX_SLOTS, placement } from '../ui/slots.ts';
import type { Link } from './files.ts';
import type { Phones } from './phones.ts';
import type { Runner } from './runner.ts';

const RELATIVE_PATH = /^\w[\w./-]*(\?[^\s#]*)?$/;
const Page = v.pipe(v.string(), v.maxLength(500), v.regex(RELATIVE_PATH, 'must be a relative path'));
const To = v.optional(Id, 'phone');
const Slot = v.pipe(v.number(), v.integer(), v.minValue(0));
const LinkValue = (max: number) => v.optional(v.pipe(v.number(), v.finite(), v.minValue(0), v.maxValue(max)), 0);
const LinkInput = v.object({
  delayMs: LinkValue(60_000),
  jitterMs: LinkValue(60_000),
  slowPct: LinkValue(100),
  bwKbps: LinkValue(10_000_000),
});
// Lower case: macOS file names ignore case, so Events.jsonl is events.jsonl.
const RESERVED_NAMES = new Set(['events', 'latest']);
const Checks = v.picklist(['phone', 'awake', 'build', 'source', 'page', 'app', 'link', 'path', 'round', 'name']);
const RoundInput = v.pipe(
  v.object({
    // Not a name the lab writes itself: a round's results go to runs/<name>.jsonl and www/data/<name>.json.
    name: v.pipe(
      Id,
      v.check((n) => !RESERVED_NAMES.has(n.toLowerCase()), 'That name is used by the lab itself: pick another.'),
    ),
    label: v.optional(Text),
    pages: v.pipe(v.array(Page), v.minLength(1)),
    sim: v.optional(v.boolean(), false),
    // The real link the phone is on, for its results: rounds on different links are never pooled.
    link: v.optional(v.picklist(['wifi', 'cellular'])),
    concurrency: v.optional(v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(MAX_SLOTS)), 1),
    // The default gap between starts when tests run at once: a test's first picture and first jump, its
    // heaviest fetching, take 4 to 6 s on Wi-Fi (rounds wifi5, cell6), so 8 s keeps one test's start
    // clear of the next one's there.
    staggerMs: v.optional(v.pipe(v.number(), v.finite(), v.minValue(0)), 8000),
    to: To,
    desktop: v.optional(
      v.pipe(
        v.array(v.pipe(Id, v.regex(DESKTOP_REMOTE_ID))),
        v.minLength(1),
        v.maxLength(MAX_DESKTOP_REMOTES),
        v.check((ids) => new Set(ids).size === ids.length, 'Each desktop remote needs its own id.'),
      ),
    ),
  }),
  // The simulated link caps each response, so tests at once would slow each other down there and not on a real link.
  v.check((r) => !(r.sim && r.concurrency > 1), 'A sim round runs one test at a time.'),
  v.check((r) => !r.desktop || (r.sim && r.concurrency === 1), 'Desktop rounds use sim and one test per remote.'),
  // A test without an iframe runs in the remote's own document, alone (ui/slots.ts).
  v.check(
    (r) => r.concurrency === 1 || !r.pages.some(isFrameless),
    'A round with tests without an iframe (frame=0) runs one test at a time.',
  ),
  v.check((r) => r.sim !== (r.link !== undefined), 'Name the link: sim, or link wifi or cellular (not both).'),
);

export interface ControlDeps {
  phones: Phones;
  link: Link;
  runner: Runner;
  // Whether a round of this name already has results: reusing it would overwrite the evidence.
  taken: (name: string) => boolean;
}

function controlRouter({ phones, link, runner, taken }: ControlDeps) {
  const refused = os.errors({
    REFUSED: {
      message: 'The round was refused.',
      data: v.object({ refusals: v.array(v.object({ check: Checks, why: v.string() })) }),
    },
  });
  // A round owns the link and the phone's pages while it runs: changing either would mislabel its
  // results (a sim round on a clear link) or unload its tests. round.abort first.
  const between = () => {
    const name = runner.running();
    if (name) throw new ORPCError('CONFLICT', { message: `Round ${name} is running: abort it first (round.abort).` });
  };
  const setLink = (next: Link) => {
    between();
    Object.assign(link, next);
    return { ...link };
  };
  return {
    phone: {
      status: os.handler(() => phones.list()),
      go: os
        .input(
          v.object({
            url: Page,
            to: v.optional(v.union([Id, v.literal('all')]), 'phone'),
            slot: v.optional(Slot),
            of: v.optional(Slot),
          }),
        )
        .handler(async ({ input: { url, to, slot, of } }) => {
          const go = { go: url, ...(slot === undefined ? {} : { slot }), ...(of === undefined ? {} : { of }) };
          between();
          if (!placement(go)) throw new Error(`slot must be below of, and of at most ${MAX_SLOTS}`);
          return { sent: await phones.send(to, go) };
        }),
      reload: os
        .input(v.object({ to: To }))
        .handler(async ({ input }) => ({ sent: await phones.send(input.to, { go: 'reload-remote' }) })),
    },
    link: {
      get: os.handler(() => ({ ...link })),
      set: os.input(LinkInput).handler(({ input }) => setLink(input)),
      clear: os.handler(() => setLink({ delayMs: 0, jitterMs: 0, slowPct: 0, bwKbps: 0 })),
    },
    round: {
      start: refused.input(RoundInput).handler(async ({ input, errors }) => {
        if (taken(input.name)) {
          const why = `A round named ${input.name} already has results (runs/${input.name}.jsonl): pick another name.`;
          throw errors.REFUSED({ message: why, data: { refusals: [{ check: 'name', why }] } });
        }
        const { sim, link, desktop, ...rest } = input;
        const r = await runner.start({
          ...rest,
          ...(desktop && { desktop, concurrency: desktop.length, staggerMs: 0 }),
          // RoundInput's check: a round without sim names its link.
          link: sim ? 'sim' : (link as 'wifi' | 'cellular'),
          label: input.label ?? input.name,
          pages: input.pages.map((page) => ({ page, label: pageLabel(page) })),
        });
        if (!r.ok)
          throw errors.REFUSED({ message: r.refusals.map((x) => x.why).join(' '), data: { refusals: r.refusals } });
        return { id: r.id, tests: r.tests };
      }),
      status: os.input(v.object({ to: To })).handler(({ input }) => runner.status(input.to)),
      abort: os
        .input(v.object({ to: To, id: v.optional(Id) }))
        .handler(({ input }) => runner.abort(input.to, input.id)),
    },
  };
}

type ControlRouter = ReturnType<typeof controlRouter>;
export type ControlClient = RouterClient<ControlRouter>;

// The control routes: the phones' streams and the router, to mount at /ctl (and at / on the control port).
export function controlRoutes(deps: ControlDeps): Hono {
  const handler = new RPCHandler(controlRouter(deps));
  const routes = new Hono();
  routes.route('/', deps.phones.routes);
  routes.use('/rpc/*', async (c, next) => {
    if (c.req.header('origin') || c.req.header('sec-fetch-site')) return c.text('browser requests refused\n', 403);
    // The prefix as mounted (/ctl/rpc or /rpc), since the request keeps its full path.
    const { matched, response } = await handler.handle(c.req.raw, {
      prefix: c.req.routePath.replace(/\/\*$/, '') as `/${string}`,
    });
    if (matched) return c.newResponse(response.body, response);
    await next();
  });
  return routes;
}
