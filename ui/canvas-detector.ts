// The canvas detector for #29 (?canvas=1, ui/measure.ts).

// A second frame detector besides requestVideoFrameCallback (#29): the video drawn small onto a canvas. Two
// draws a second apart that differ mean new frames reach the page even when no frame callback fires.
export function snapshot(v: HTMLVideoElement): Uint8ClampedArray | string {
  try {
    const c = document.createElement('canvas');
    c.width = 32;
    c.height = 18;
    const g = c.getContext('2d', { willReadFrequently: true });
    if (!g) return 'no-2d';
    g.drawImage(v, 0, 0, c.width, c.height);
    return g.getImageData(0, 0, c.width, c.height).data;
  } catch (e) {
    return (e as Error).name;
  }
}

// How far two draws are apart: the summed colour difference and the brightness of the second (alpha left out).
function delta(a: Uint8ClampedArray, b: Uint8ClampedArray): { diff: number; lit: number } {
  let diff = 0;
  let lit = 0;
  for (let i = 0; i < a.length; i++) {
    if (i % 4 === 3) continue;
    diff += Math.abs((a[i] ?? 0) - (b[i] ?? 0));
    lit += b[i] ?? 0;
  }
  return { diff, lit };
}

// Whether two small draws differ by more than noise: an average of over 3 levels per colour value.
export function changed(a: Uint8ClampedArray | string, b: Uint8ClampedArray | string): boolean {
  if (typeof a === 'string' || typeof b === 'string') return false;
  const { diff, lit } = delta(a, b);
  // A black draw is no picture: Safari may report the seek done before its layer has a frame.
  return lit > 0 && diff > (a.length / 4) * 3 * 3;
}

// The detector's view of one draw against the pre-seek frame, for the log.
export function describe(a: Uint8ClampedArray | string, b: Uint8ClampedArray): string {
  if (typeof a === 'string') return `before=${a}`;
  const { diff, lit } = delta(a, b);
  return `diff=${diff} lit=${lit} threshold=${(a.length / 4) * 9}`;
}

export function compare(a: Uint8ClampedArray | string, b: Uint8ClampedArray | string): string {
  if (typeof a === 'string' || typeof b === 'string') return `error:${typeof a === 'string' ? a : b}`;
  const { diff, lit } = delta(a, b);
  return `${lit === 0 ? 'black' : diff === 0 ? 'same' : 'changed'}(diff=${diff},lit=${lit})`;
}
