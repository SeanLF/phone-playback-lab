// A small catalog of view parts the Mac can describe as JSON and any page can draw (ui/view-render.ts).
// Pure data, no DOM. Strings and arrays are capped so a bad message can't hang a phone.
import * as v from 'valibot';
import type { Pose } from './mood.ts';

const Text = v.pipe(v.string(), v.maxLength(300));
const MAX_CHILDREN = 50;
const MAX_ROWS = 200;
const MAX_COLUMNS = 20;

// Keep the poses in step with ui/mood.ts: this fails to type-check if either side gains or loses one.
const POSES = ['measuring', 'cheer', 'worried', 'idle', 'sleep'] as const satisfies readonly Pose[];
const _posesMatch: Pose extends (typeof POSES)[number] ? true : never = true;
void _posesMatch;

// A leaf is any part that is not a stack. Stacks nest at most two levels: a stack holds leaves and
// inner stacks, an inner stack holds only leaves. No recursion, so a payload can't overflow the parser.
const Leaf = v.variant('part', [
  v.object({
    part: v.literal('pill'),
    state: v.picklist(['ready', 'testing', 'done', 'failed', 'offline']),
    text: Text,
  }),
  v.object({ part: v.literal('mascot'), pose: v.picklist(POSES), size: v.picklist(['large', 'small']) }),
  v.object({ part: v.literal('text'), text: Text, tone: v.optional(v.picklist(['plain', 'muted', 'bad'])) }),
  v.object({
    part: v.literal('table'),
    caption: Text,
    columns: v.pipe(v.array(Text), v.maxLength(MAX_COLUMNS)),
    rows: v.pipe(
      v.array(v.pipe(v.array(v.union([Text, v.pipe(v.number(), v.finite())])), v.maxLength(MAX_COLUMNS))),
      v.maxLength(MAX_ROWS),
    ),
  }),
]);

const InnerStack = v.object({
  part: v.literal('stack'),
  children: v.pipe(v.array(Leaf), v.maxLength(MAX_CHILDREN)),
});

const Stack = v.object({
  part: v.literal('stack'),
  children: v.pipe(v.array(v.union([Leaf, InnerStack])), v.maxLength(MAX_CHILDREN)),
});

export const View = v.union([Leaf, Stack]);
export type View = v.InferOutput<typeof View>;

// The most a view message may weigh, in bytes of JSON: the Mac won't send more and a phone won't parse more.
export const MAX_VIEW_BYTES = 64 * 1024;

export type ParsedView = { ok: true; view: View } | { ok: false; why: string };

// A view message's data, checked as the phone must: its size before JSON.parse, then the schema.
export function parseView(data: string): ParsedView {
  // A UTF-16 unit is at least one byte in UTF-8, so a longer string is surely too big and costs no encoding.
  if (data.length > MAX_VIEW_BYTES || new TextEncoder().encode(data).length > MAX_VIEW_BYTES)
    return { ok: false, why: `over ${MAX_VIEW_BYTES / 1024} KB` };
  let json: unknown;
  try {
    json = JSON.parse(data);
  } catch {
    return { ok: false, why: 'not JSON' };
  }
  const r = v.safeParse(View, json);
  return r.success ? { ok: true, view: r.output } : { ok: false, why: r.issues[0]?.message ?? 'not a view' };
}
