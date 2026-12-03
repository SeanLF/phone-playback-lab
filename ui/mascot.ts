import { html } from 'lit-html';
import { type Pose, roundMood } from './mood.ts';

export function mascot(pose: Pose, size: number, loading: 'eager' | 'lazy' = 'eager') {
  const base = `/brand/redpanda/${pose}`;
  return html`<img class="mascot" src=${`${base}-256.webp`} srcset=${`${base}-256.webp 256w, ${base}-512.webp 512w`}
    sizes=${`${size}px`} width=${size} height=${size} decoding="async" loading=${loading} alt="" aria-hidden="true">`;
}

export function mascotEmpty(text: string) {
  return html`<div class="mascot-empty">${mascot(roundMood(null).pose, 176, 'lazy')}<p>${text}</p></div>`;
}
