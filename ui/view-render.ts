// Draws a View (ui/view.ts) into an element with lit-html. Styles: www/view.css, on top of www/lab.css.
// Text goes in as text, never markup. Calling it again with a new View updates what is there.
import { html, nothing, render, type TemplateResult } from 'lit-html';
import type { View } from './view.ts';

const src = (pose: string, px: number) => `/brand/redpanda/${pose}-${px}.webp`;

function part(view: View): TemplateResult {
  switch (view.part) {
    case 'stack':
      return html`<div class="v-stack">${view.children.map(part)}</div>`;
    case 'pill':
      return html`<div class="v-pill" data-state=${view.state}><i></i><span>${view.text}</span></div>`;
    case 'mascot':
      return html`<img class="v-mascot" data-size=${view.size} alt="" aria-hidden="true" decoding="async"
        src=${src(view.pose, 512)} srcset="${src(view.pose, 256)} 256w, ${src(view.pose, 512)} 512w"
        sizes=${view.size === 'large' ? '(max-width: 444px) 72vw, 320px' : '96px'}>`;
    case 'text':
      return html`<p class="v-text" data-tone=${view.tone ?? 'plain'}>${view.text}</p>`;
    case 'table': {
      // A column of numbers is right-aligned throughout, a stray text cell in it too.
      const num = (i: number) => view.rows.some((row) => typeof row[i] === 'number');
      return html`<table class="results v-table">
        <caption class="sr">${view.caption}</caption>
        ${
          view.columns.length
            ? html`<thead><tr>${view.columns.map((c, i) => html`<th scope="col" data-num=${num(i) ? '' : nothing}>${c}</th>`)}</tr></thead>`
            : nothing
        }
        <tbody>${view.rows.map(
          (row) =>
            html`<tr>${row.map((cell, i) =>
              i === 0 && typeof cell === 'string'
                ? html`<th scope="row">${cell}</th>`
                : html`<td data-num=${num(i) ? '' : nothing}>${cell}</td>`,
            )}</tr>`,
        )}</tbody>
      </table>`;
    }
  }
}

export function renderView(view: View, into: HTMLElement): void {
  render(part(view), into);
}
