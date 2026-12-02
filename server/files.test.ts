// Range handling of the file server (files.ts), against a model of RFC 9110 14: any file size, any Range header
// built from valid, open-ended, suffix, overlapping, out-of-range and malformed parts, GET and HEAD.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import fc from 'fast-check';
import { afterAll, describe, expect, it } from 'vitest';
import { fileRoutes } from './files.ts';

const root = mkdtempSync(join(tmpdir(), 'files-test-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));
const app = fileRoutes(root, { delayMs: 0, jitterMs: 0, slowPct: 0, bwKbps: 0 });

type Spec =
  | { kind: 'closed'; first: number; last: number } // a-b
  | { kind: 'open'; first: number } // a-
  | { kind: 'suffix'; length: number } // -n
  | { kind: 'junk'; text: string };

const text = (s: Spec) =>
  s.kind === 'closed'
    ? `${s.first}-${s.last}`
    : s.kind === 'open'
      ? `${s.first}-`
      : s.kind === 'suffix'
        ? `-${s.length}`
        : s.text;

// Positions near the file's size are where off-by-ones live, so most land within a few bytes of 0 or of it.
const position = (size: number) =>
  fc.oneof(
    fc.integer({ min: 0, max: Math.max(0, size + 2) }),
    fc.integer({ min: 0, max: 3 }).map((d) => Math.max(0, size - d)),
    fc.integer({ min: 0, max: 3 }).map((d) => size + d),
  );

const spec = (size: number): fc.Arbitrary<Spec> =>
  fc.oneof(
    fc.tuple(position(size), position(size)).map(
      ([a, b]): Spec => ({
        kind: 'closed',
        first: Math.min(a, b),
        last: Math.max(a, b),
      }),
    ),
    position(size).map((first): Spec => ({ kind: 'open', first })),
    position(size).map((length): Spec => ({ kind: 'suffix', length })),
    fc
      .oneof(
        fc.tuple(position(size), position(size)).map(([a, b]) => `${Math.max(a, b) + 1}-${Math.min(a, b)}`), // reversed
        fc.constantFrom('-', 'x-', '1-x', '--1'),
      )
      .map((t): Spec => ({ kind: 'junk', text: t })),
  );

interface Case {
  size: number;
  unit: string;
  specs: Spec[];
  method: 'GET' | 'HEAD';
}

const caseArb: fc.Arbitrary<Case> = fc.integer({ min: 0, max: 2048 }).chain((size) =>
  fc.record({
    size: fc.constant(size),
    unit: fc.constantFrom('bytes', 'bytes', 'bytes', 'items'),
    specs: fc.array(spec(size), { minLength: 1, maxLength: 4 }),
    method: fc.constantFrom('GET' as const, 'HEAD' as const),
  }),
);

type Expected = { status: 200 } | { status: 206; start: number; end: number } | { status: 416 };

// The bytes (first, last) of a file of `size` that one well-formed range covers; none when it starts past the end.
function inFile(s: Spec, size: number): [number, number][] {
  if (s.kind === 'closed' && s.first < size) return [[s.first, Math.min(s.last, size - 1)]];
  if (s.kind === 'open' && s.first < size) return [[s.first, size - 1]];
  if (s.kind === 'suffix' && s.length > 0) return [[Math.max(0, size - s.length), size - 1]];
  return [];
}

// RFC 9110 14.1.2/14.2/15.5.17: a server ignores a Range unit it doesn't know; it may ignore or reject an invalid
// header; it answers 416 only when no range is satisfiable; it may ignore a request for several ranges (this one
// sends no multipart/byteranges). Overlapping and adjacent ranges are one range.
function expected({ size, unit, specs }: Case): Expected[] {
  const whole: Expected[] = [{ status: 200 }];
  if (unit !== 'bytes' || size === 0) return whole; // this server sends an empty file whole, whatever the Range
  if (specs.some((s) => s.kind === 'junk')) return [...whole, { status: 416 }];
  const spans = specs.flatMap((s) => inFile(s, size));
  if (spans.length === 0) return [{ status: 416 }];
  spans.sort((a, b) => a[0] - b[0]);
  const merged: [number, number][] = [];
  for (const [a, b] of spans) {
    const top = merged.at(-1);
    if (top && a <= top[1] + 1) top[1] = Math.max(top[1], b);
    else merged.push([a, b]);
  }
  const [only] = merged;
  return merged.length === 1 && only ? [{ status: 206, start: only[0], end: only[1] }] : whole;
}

let files = 0;
async function request(c: Case) {
  const bytes = Uint8Array.from({ length: c.size }, (_, i) => (i * 7 + c.size) & 0xff);
  const name = `f${++files}.mkv`;
  writeFileSync(join(root, name), bytes);
  const range = `${c.unit}=${c.specs.map(text).join(',')}`;
  const res = await app.request(`/${name}`, { method: c.method, headers: { range } });
  return { res, bytes, body: new Uint8Array(await res.arrayBuffer()) };
}

describe('Range requests', () => {
  it('answer as RFC 9110 says, with exactly the bytes asked for', async () => {
    await fc.assert(
      fc.asyncProperty(caseArb, async (c) => {
        const { res, bytes, body } = await request(c);
        const allowed = expected(c);
        const got = allowed.find((e) => e.status === res.status);
        if (!got) throw new Error(`status ${res.status}, expected ${allowed.map((e) => e.status).join(' or ')}`);
        const h = (k: string) => res.headers.get(k);
        const expectBody = (b: Uint8Array) => {
          expect(h('content-length')).toBe(String(b.length));
          expect(body).toEqual(c.method === 'HEAD' ? new Uint8Array() : b);
        };
        if (got.status === 200) {
          expect(h('content-range')).toBeNull();
          expectBody(bytes);
        } else if (got.status === 206) {
          expect(h('content-range')).toBe(`bytes ${got.start}-${got.end}/${c.size}`);
          expectBody(bytes.subarray(got.start, got.end + 1));
        } else {
          expect(h('content-range')).toBe(`bytes */${c.size}`);
          expect(body.length).toBe(0);
        }
      }),
    );
  });
});
