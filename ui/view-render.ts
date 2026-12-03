// Draws a View (ui/view.ts) into an element with lit-html. Styles: www/view.css, on top of www/lab.css and www/mascot.css.
// Text goes in as text, never markup. Calling it again with a new View updates what is there.
import { html, nothing, render, type TemplateResult } from 'lit-html';
import { mascot } from './mascot.ts';
import type { View } from './view.ts';

function part(view: View): TemplateResult {
  switch (view.part) {
    case 'stack':
      return html`<div class="v-stack">${view.children.map(part)}</div>`;
    case 'pill':
      return html`<div class="v-pill" data-state=${view.state}><i></i><span>${view.text}</span></div>`;
    case 'mascot':
      return mascot(view.pose, view.size === 'large' ? 240 : 96);
    case 'text':
      return html`<p class="v-text" data-tone=${view.tone ?? 'plain'}>${view.text}</p>`;
    case 'table': {
      // A column of numbers is right-aligned throughout, a stray text cell in it too. Found in one pass over the rows.
      const numeric = new Set<number>();
      for (const row of view.rows)
        row.forEach((cell, i) => {
          if (typeof cell === 'number') numeric.add(i);
        });
      const num = (i: number) => numeric.has(i);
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
