// The lab's red panda as transparent WebPs, from the image model's PNGs (kept outside the repo).
// No dependency: macOS `sips` decodes to BMP, this keys the white background out to alpha, `cwebp`
// (Homebrew's libwebp) resizes and encodes.
//
//   node tools/mascot-webp.ts [srcDir]        (mise run mascot)
//
// The PNGs have no alpha: a plain white background (253-255) with a soft lavender shadow under the
// feet. Background = the pixels reachable from the border (or a pocket seed) through near-white, or through the pale
// lavender shadow in the bottom quarter only: the clear goggles are the same pale lavender, so a
// shadow test anywhere higher would flood into them. The cream ears and cheeks are warm (blue below
// red), so neither test ever takes them. The background and a 1px rim are un-blended from white
// (GIMP's "colour to alpha"), so the shadow stays a translucent lavender and edges carry no white halo
// on dark.
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const SRC = resolve(process.argv[2] ?? join(homedir(), 'Developer/phone-playback-lab-brand-archive/redpanda-lab'));
const OUT = resolve(import.meta.dirname, '../www/brand/redpanda');
const POSES = ['idle', 'blink', 'measuring', 'cheer', 'worried', 'sleep'];
const SIZES = [512, 256];
// Near-white: every channel at least this. The background is 253-255; the goggles' glints reach the
// high 240s, so this stays above them.
const WHITE = 248;
// The shadow test only applies below this share of the height (the goggles sit in the top half).
const SHADOW_FROM = 0.75;
// Background the border can't reach: the gap between the legs and, mid-jump, between tail and body.
// Seeded by hand (x, y in the 1254² PNG) because the white play icon on the phone looks the same.
const POCKETS: Record<string, [number, number][]> = {
  idle: [[628, 1050]],
  blink: [[628, 1050]],
  measuring: [[629, 1047]],
  worried: [[629, 1050]],
  cheer: [[445, 726]],
};

interface Rgb {
  w: number;
  h: number;
  rgb: Uint8Array;
}

function readBmp(path: string): Rgb {
  const b = readFileSync(path);
  const off = b.readUInt32LE(10);
  const w = b.readInt32LE(18);
  const hRaw = b.readInt32LE(22);
  const h = Math.abs(hRaw);
  if (b.readUInt16LE(28) !== 24) throw new Error(`${path}: expected a 24-bit BMP from sips`);
  const stride = Math.ceil((w * 3) / 4) * 4;
  const rgb = new Uint8Array(w * h * 3);
  for (let y = 0; y < h; y++) {
    const row = off + (hRaw < 0 ? y : h - 1 - y) * stride;
    for (let x = 0; x < w; x++) {
      const i = row + x * 3;
      const o = (y * w + x) * 3;
      rgb[o] = b[i + 2] ?? 0;
      rgb[o + 1] = b[i + 1] ?? 0;
      rgb[o + 2] = b[i] ?? 0;
    }
  }
  return { w, h, rgb };
}

// Whether a pixel may be background: near-white anywhere, or the shadow low down. The shadow has blue
// about the highest channel; it is pale lavender, about (187, 157, 207), fading out as faint as
// (253, 249, 252), and darkens to purple where it meets the body, (96, 59, 96), green well below the
// other two. The brown fur (red well above blue) and the sleeping pose's grey phone, (115, 106, 124)
// to (144, 136, 153) with green close to both, stay out.
function maybeBackground({ w, h, rgb }: Rgb, p: number): boolean {
  const r = rgb[p * 3] ?? 0;
  const g = rgb[p * 3 + 1] ?? 0;
  const b = rgb[p * 3 + 2] ?? 0;
  if (r >= WHITE && g >= WHITE && b >= WHITE) return true;
  if (Math.floor(p / w) < h * SHADOW_FROM || b < r - 8 || b < g) return false;
  return (r >= 165 && g >= 140) || (b >= g + 25 && r >= g + 20);
}

// Where the flood starts: every border pixel, and the pocket seeds.
function seeds(img: Rgb, pockets: [number, number][]): number[] {
  const { w, h } = img;
  const out: number[] = [];
  for (let x = 0; x < w; x++) out.push(x, (h - 1) * w + x);
  for (let y = 0; y < h; y++) out.push(y * w, y * w + w - 1);
  for (const [x, y] of pockets) {
    if (!maybeBackground(img, y * w + x)) throw new Error(`pocket seed (${x}, ${y}) is not background`);
    out.push(y * w + x);
  }
  return out;
}

/** 1 where the pixel is background: reachable from the border or a pocket seed. */
function background(img: Rgb, pockets: [number, number][]): Uint8Array {
  const { w, h } = img;
  const n = w * h;
  const bg = new Uint8Array(n);
  const stack = seeds(img, pockets);
  while (stack.length) {
    const p = stack.pop() as number;
    if (bg[p] || !maybeBackground(img, p)) continue;
    bg[p] = 1;
    const x = p % w;
    if (x > 0) stack.push(p - 1);
    if (x < w - 1) stack.push(p + 1);
    if (p >= w) stack.push(p - w);
    if (p < n - w) stack.push(p + w);
  }
  return bg;
}

/** RGBA with the background and its 1px rim un-blended from white. */
function keyOut(img: Rgb, pockets: [number, number][]): Uint8Array {
  const { w, h, rgb } = img;
  const n = w * h;
  const bg = background(img, pockets);
  const rgba = new Uint8Array(n * 4);
  for (let p = 0; p < n; p++) {
    const x = p % w;
    const rim = bg[p] || (x > 0 && bg[p - 1]) || (x < w - 1 && bg[p + 1]) || bg[p - w] || bg[p + w];
    const c = [rgb[p * 3] ?? 0, rgb[p * 3 + 1] ?? 0, rgb[p * 3 + 2] ?? 0];
    if (!rim) {
      rgba.set([...c, 255], p * 4);
      continue;
    }
    const a = Math.max(...c.map((v) => (255 - v) / 255));
    rgba.set(
      // under ~5% is the PNG's own noise around 255: clear it, or the alpha plane costs more than the picture
      a < 0.05 ? [0, 0, 0, 0] : [...c.map((v) => Math.round(255 - (255 - v) / a)), Math.round(a * 255)],
      p * 4,
    );
  }
  return rgba;
}

mkdirSync(OUT, { recursive: true });
const tmp = mkdtempSync(join(tmpdir(), 'mascot-'));
for (const pose of POSES) {
  const bmp = join(tmp, `${pose}.bmp`);
  execFileSync('sips', ['-s', 'format', 'bmp', join(SRC, `${pose}.png`), '--out', bmp], { stdio: 'ignore' });
  const img = readBmp(bmp);
  const pam = join(tmp, `${pose}.pam`);
  const head = `P7\nWIDTH ${img.w}\nHEIGHT ${img.h}\nDEPTH 4\nMAXVAL 255\nTUPLTYPE RGB_ALPHA\nENDHDR\n`;
  writeFileSync(pam, Buffer.concat([Buffer.from(head), keyOut(img, POCKETS[pose] ?? [])]));
  for (const size of SIZES) {
    const out = join(OUT, `${pose}-${size}.webp`);
    execFileSync('cwebp', [
      '-quiet',
      '-q',
      '82',
      '-alpha_q',
      '80',
      '-m',
      '6',
      '-resize',
      `${size}`,
      `${size}`,
      pam,
      '-o',
      out,
    ]);
    console.log(`${pose}-${size}.webp ${(statSync(out).size / 1024).toFixed(1)} KB`);
  }
}
