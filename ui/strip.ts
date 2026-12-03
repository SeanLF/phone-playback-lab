// Jump times so far, per variant, as the comparison page draws them (ui/compare.ts): one row per
// variant, a dot per jump in one hue, a tick at the median, a shared seconds axis from zero.
// Positions are percentages, so the chart fills its card at any width without measuring it.
import { svg, type TemplateResult } from 'lit-html';
import type { VariantStanding } from './standings.ts';

const ROW = 54;
const AXIS = 24;
const STEPS = [0.5, 1, 2, 5, 10, 15, 30, 60];

// A zero-based axis in seconds with at most 6 ticks.
function axis(maxS: number): { max: number; ticks: number[] } {
  const step = STEPS.find((s) => maxS / s <= 5) ?? 60;
  const max = Math.max(step, Math.ceil(maxS / step) * step);
  return { max, ticks: Array.from({ length: Math.round(max / step) + 1 }, (_, i) => i * step) };
}

const fmtS = (s: number) => `${Number.isInteger(s) ? s : s.toFixed(1)} s`;

export function strip(vs: VariantStanding[], names: ReadonlyMap<string, string> = new Map()): TemplateResult {
  const all = vs.flatMap((v) => v.jumps.map((j) => j.ms / 1000));
  const { max, ticks } = axis(Math.max(1, ...all));
  const x = (s: number) => `${(s / max) * 100}%`;
  const height = vs.length * ROW + AXIS;
  const bottom = vs.length * ROW;
  return svg`<svg class="strip" width="100%" height=${height} role="img"
      aria-label="Jump times per variant so far; dots are jumps, the vertical bar is the median.">
    ${vs.map((_, r) => ticks.map((t) => svg`<line class="grid" x1=${x(t)} x2=${x(t)} y1=${r * ROW + 24} y2=${r * ROW + ROW}></line>`))}
    ${ticks.map(
      (t, i) =>
        svg`<text class="tick" x=${x(t)} y=${bottom + 16} text-anchor=${i === 0 ? 'start' : i === ticks.length - 1 ? 'end' : 'middle'}>${fmtS(t)}</text>`,
    )}
    ${vs.map((v, i) => {
      const y = i * ROW;
      const cy = y + 36;
      return svg`<text class="label" x="0" y=${y + 18}><title>${v.label}</title>${names.get(v.label) ?? v.label}</text>
        ${v.jumps.map(
          (j) => svg`<g class="sdot" data-id=${j.id} tabindex="-1">
            <circle class="hit" cx=${x(j.ms / 1000)} cy=${cy} r="10"></circle>
            <circle class="mark" cx=${x(j.ms / 1000)} cy=${cy} r="4.5"></circle>
          </g>`,
        )}
        ${v.typicalJump === null ? '' : svg`<line class="median" x1=${x(v.typicalJump / 1000)} x2=${x(v.typicalJump / 1000)} y1=${cy - 11} y2=${cy + 11}></line>`}`;
    })}
  </svg>`;
}
