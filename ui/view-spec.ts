// What the Mac may describe as a screen and any page can draw: a json-render catalog of the parts we use. Pure data,
// no DOM and no React, so the server and tests can load it too. The catalog is the contract: a spec the phone gets
// is checked against it before drawing.
import { defineCatalog, type Spec, validateSpec } from '@json-render/core';
import { schema } from '@json-render/react/schema';
import { z } from 'zod';
import type { Pose } from './mood.ts';

// Keep the poses in step with ui/mood.ts: this fails to type-check if either side gains or loses one.
const POSES = ['measuring', 'cheer', 'worried', 'idle', 'sleep'] as const satisfies readonly Pose[];
const _posesMatch: Pose extends (typeof POSES)[number] ? true : never = true;
void _posesMatch;

const Text = z.string().max(300);

// The parts the Mac may use. Props are nullable rather than optional, as json-render's own catalogs do. The drawing
// is in ui/view-registry.tsx, over the shadcn components (Base UI primitives) in ui/components/ui/.
export const catalog = defineCatalog(schema, {
  components: {
    Stack: {
      props: z.object({
        direction: z.enum(['vertical', 'horizontal']).nullable(),
        gap: z.enum(['none', 'sm', 'md', 'lg']).nullable(),
        align: z.enum(['start', 'center', 'end', 'stretch']).nullable(),
      }),
      slots: ['default'],
      description: 'A flex column or row of parts',
    },
    Badge: {
      props: z.object({
        text: Text,
        status: z.enum(['ready', 'testing', 'done', 'failed', 'offline']),
      }),
      description: 'The status pill: a coloured dot and one line saying where the round is',
    },
    Heading: {
      props: z.object({ text: Text, level: z.enum(['h1', 'h2', 'h3']).nullable() }),
      description: 'A heading',
    },
    Text: {
      props: z.object({ text: Text, tone: z.enum(['plain', 'muted']).nullable() }),
      description: 'A paragraph',
    },
    Card: {
      props: z.object({ title: Text.nullable() }),
      slots: ['default'],
      description: 'A titled box around other parts',
    },
    Table: {
      props: z.object({
        caption: Text,
        columns: z.array(Text).max(20),
        // A cell is text, a number or a measuring marker (a pulsing dot: this cell is being measured now).
        rows: z
          .array(z.array(z.union([Text, z.number().finite(), z.object({ measuring: z.literal(true) })])).max(20))
          .max(200),
        // Columns (from 0) to right-align; null: the columns that hold a number.
        numeric: z.array(z.number().int().min(0).max(19)).max(20).nullable(),
      }),
      description: 'A table; numeric columns are right-aligned',
    },
    Columns: {
      props: z.object({ min: z.enum(['sm', 'md', 'lg']) }),
      slots: ['default'],
      description: 'Parts side by side while each has at least `min` of room, stacked when the screen is narrower',
    },
    // Dots of numbers on one line (jump times), the median drawn across. `max` is the axis end, so charts can share a scale.
    Chart: {
      props: z.object({
        caption: Text,
        unit: z.enum(['ms']),
        values: z.array(z.number().finite()).max(500),
        median: z.number().finite().nullable(),
        max: z.number().finite().positive(),
      }),
      description: 'A strip chart: one dot per value along a shared axis, the median marked',
    },
    // Only paths on this lab's own server: no scheme, no other host.
    Link: {
      props: z.object({
        text: Text,
        href: z
          .string()
          // No whitespace or control character: browsers drop tabs and newlines, so "/\t/host" would become "//host".
          // biome-ignore lint/suspicious/noControlCharactersInRegex: refusing control characters is the point
          .regex(/^\/(?![/\\])[^\s\\\x00-\x1f]*$/)
          .max(300),
      }),
      description: 'A link to another page of the lab',
    },
    // The red panda (/brand/redpanda/), posed by the round's state.
    Mascot: {
      props: z.object({ pose: z.enum(POSES), size: z.enum(['large', 'small', 'tiny']) }),
      description: 'The lab mascot, a red panda, in a pose that shows how the round is going',
    },
  },
  actions: {},
});

// A spec the catalog accepts, with each part's props typed.
export type ScreenSpec = typeof catalog._specType;

// One prop of one part of a screen, for what reads a spec back (tests and checks).
export const propOf = (spec: ScreenSpec, element: string, prop: string): unknown =>
  (spec.elements[element]?.props as Record<string, unknown> | undefined)?.[prop];

// The most a view message may weigh, in bytes of JSON: the Mac won't send more and a phone won't parse more.
export const MAX_VIEW_BYTES = 64 * 1024;

export type ParsedSpec = { ok: true; spec: ScreenSpec } | { ok: false; why: string };

// A view message's data, checked as the phone must: its size before JSON.parse, then the catalog.
export function parseSpec(data: string): ParsedSpec {
  // A UTF-16 unit is at least one byte in UTF-8, so a longer string is surely too big and costs no encoding.
  if (data.length > MAX_VIEW_BYTES || new TextEncoder().encode(data).length > MAX_VIEW_BYTES)
    return { ok: false, why: `over ${MAX_VIEW_BYTES / 1024} KB` };
  let json: unknown;
  try {
    json = JSON.parse(data);
  } catch {
    return { ok: false, why: 'not JSON' };
  }
  // catalog.validate checks the part names and the spec's shape but not a part's props, so a part with props that
  // don't fit would reach the renderer: each part's props go through its own schema here, then validateSpec
  // looks for a missing root and for children that name nothing.
  const r = catalog.validate(json);
  if (!r.success || !r.data) return { ok: false, why: r.error?.issues[0]?.message ?? 'not a view' };
  const parts: Record<string, { props: z.ZodType }> = catalog.data.components;
  for (const [key, el] of Object.entries(r.data.elements)) {
    const props = parts[el.type]?.props.safeParse(el.props);
    if (!props?.success) return { ok: false, why: `${key}: ${props?.error.issues[0]?.message ?? 'unknown part'}` };
  }
  const found = validateSpec(r.data as Spec);
  if (!found.valid) return { ok: false, why: found.issues[0]?.message ?? 'not a view' };
  const shape = notATree(r.data as Spec);
  if (shape) return { ok: false, why: shape };
  return { ok: true, spec: r.data };
}

// validateSpec accepts a cycle or a child listed twice, and the renderer recurses into them without a guard: a→a, or
// a→[b,b,b] and b→[c,c,c] and so on, fans out under 64 KB into more than a phone can draw. A spec is drawn only when
// its elements form a tree from the root: each reached once (by an explicit walk, so the check can't overflow), none
// left over.
function notATree(spec: Spec): string | null {
  const seen = new Set<string>();
  const todo = [spec.root];
  for (let key = todo.pop(); key !== undefined; key = todo.pop()) {
    if (seen.has(key)) return 'not a tree';
    seen.add(key);
    const el = spec.elements[key];
    if (!el) return 'not a tree';
    todo.push(...(el.children ?? []), ...Object.values(el.slots ?? {}).flat());
  }
  return seen.size === Object.keys(spec.elements).length ? null : 'not a tree';
}
