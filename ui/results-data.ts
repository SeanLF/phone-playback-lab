// The results bank's shapes (server/bank.ts writes them, ui/results.ts shows them): a round's meta.json,
// checked by a Valibot schema wherever it is written or read, and the /results/ page's data, derived from
// every round in results/. Pure data, no DOM.
import * as v from 'valibot';
import { Device, Id, Text } from './events.ts';

export const deviceLabel = (device: Device): string => (device === 'desktop-webkit' ? 'Desktop WebKit' : device);

// Which link a round ran on: the simulated bad link (its settings in `sim`), or a real one as the round
// was started (--link wifi or cellular).
export const LinkKind = v.picklist(['sim', 'wifi', 'cellular']);
export type LinkKind = v.InferOutput<typeof LinkKind>;

const Count = v.pipe(v.number(), v.integer(), v.minValue(0));
const Sha256 = v.pipe(v.string(), v.regex(/^[0-9a-f]{64}$/));

export const Meta = v.strictObject({
  round: Id,
  label: Text,
  // When its first event was recorded (ISO 8601, the server's clock).
  started: v.pipe(v.string(), v.isoTimestamp()),
  link: LinkKind,
  // The simulated link's settings during the round; null on a real link.
  sim: v.nullable(v.strictObject({ delayMs: Count, jitterMs: Count, slowPct: Count, bwKbps: Count })),
  // The network the phone was measured on at the start (server/phone-link.ts): the Mac's Wi-Fi, or another
  // one. Absent for a desktop round and for a round from before it was measured.
  path: v.optional(v.picklist(['wifi', 'other'])),
  // Each test page the round ran, once, with its variant and its name in words.
  variants: v.pipe(
    v.array(v.strictObject({ page: v.pipe(v.string(), v.maxLength(500)), arm: Id, label: Text })),
    v.minLength(1),
  ),
  // The commit checked out when the round started; null for a round imported from before the bank recorded
  // it. Each test's own build (a hash of its page sources) is in its events (test-build).
  commit: v.nullable(v.pipe(v.string(), v.regex(/^[0-9a-f]{40}$/))),
  // Only the device class: never a host name or a full user agent.
  device: Device,
  // Each file the pages played (a file in media/manifest.json), hashed as served; matchesManifest: whether
  // that hash is the one media/manifest.json records.
  media: v.pipe(
    v.array(
      v.strictObject({
        file: v.pipe(v.string(), v.regex(/^media\/[\w.-]{1,100}$/)),
        sha256: Sha256,
        matchesManifest: v.boolean(),
      }),
    ),
    v.minLength(1),
  ),
});
export type Meta = v.InferOutput<typeof Meta>;

// One variant's numbers over one round or a pool of rounds (server/results.ts summarize).
export interface Summary {
  arm: string;
  runs: number;
  firstPicture: number | null;
  typicalJump: number | null;
  // The slowest successful jump itself (as the live page and the comparison page show it).
  slowestJump: number | null;
  failed: number;
  of: number;
  why: string[];
}

export interface BankRound {
  // Its directory in results/, and its comparison's data name (/compare/?data=<id>).
  id: string;
  meta: Meta;
  // Each jump plan its tests made, as seconds into the file.
  jumps: number[][];
  summary: Summary[];
}

// Rounds whose numbers may be pooled: same media bytes, link, device and jump plans.
export interface Pool {
  key: string;
  device: Device;
  link: LinkKind;
  sim: Meta['sim'];
  media: Meta['media'];
  jumps: number[][];
  // Round ids, newest first.
  rounds: string[];
  summary: Summary[];
}

// A settled finding from results/FINDINGS.md, with the rounds it names.
export interface Finding {
  text: string;
  rounds: string[];
}

export interface Bank {
  // Newest first.
  rounds: BankRound[];
  // Only pools of two rounds or more; a pool of one is its round.
  pools: Pool[];
  findings: Finding[];
}
