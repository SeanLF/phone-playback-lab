import { html } from 'lit-html';
import { type Pose, roundMood } from './mood.ts';

// The red panda's picture for a pose at a size in CSS pixels: attributes for an <img>, shared by the lit-html
// pages and the React Mascot part (ui/view-registry.tsx).
export function mascotImage(pose: Pose, size: number) {
  const base = `/brand/redpanda/${pose}`;
  return {
    src: `${base}-256.webp`,
    srcSet: `${base}-256.webp 256w, ${base}-512.webp 512w`,
    sizes: `${size}px`,
    width: size,
    height: size,
  };
}

export function mascot(pose: Pose, size: number, loading: 'eager' | 'lazy' = 'eager') {
  const i = mascotImage(pose, size);
  return html`<img class="mascot" src=${i.src} srcset=${i.srcSet} sizes=${i.sizes} width=${i.width} height=${i.height}
    decoding="async" loading=${loading} alt="" aria-hidden="true">`;
}

export function mascotEmpty(text: string) {
  return html`<div class="mascot-empty">${mascot(roundMood(null).pose, 176, 'lazy')}<p>${text}</p></div>`;
}
