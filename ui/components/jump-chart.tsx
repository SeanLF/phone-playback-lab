// The Chart part: a strip of dots (shadcn's chart, which is Recharts) with the median drawn across.
import { CartesianGrid, ReferenceLine, Scatter, ScatterChart, XAxis, YAxis } from 'recharts';
import { type ChartConfig, ChartContainer, ChartTooltip, ChartTooltipContent } from './ui/chart.tsx';

const config = { ms: { label: 'Jump', color: 'var(--accent)' } } satisfies ChartConfig;

// Dots at the same time would hide each other: three fixed heights, by order, keep each one visible.
const LANES = [-1, 0, 1];

export function JumpChart(props: { values: number[]; median: number | null; max: number; caption: string }) {
  const data = props.values.map((ms, i) => ({ ms, lane: LANES[i % LANES.length] }));
  return (
    <ChartContainer config={config} className="aspect-auto h-28 w-full" role="img" aria-label={props.caption}>
      <ScatterChart margin={{ top: 8, right: 12, bottom: 0, left: 12 }} accessibilityLayer={false}>
        <CartesianGrid vertical horizontal={false} />
        <XAxis
          type="number"
          dataKey="ms"
          domain={[0, props.max]}
          ticks={[0, props.max / 2, props.max]}
          tickFormatter={(v: number) => v.toLocaleString('en-US')}
          tickLine={false}
          axisLine={false}
        />
        <YAxis type="number" dataKey="lane" domain={[-2, 2]} hide />
        <ChartTooltip
          cursor={false}
          content={<ChartTooltipContent hideLabel formatter={(v) => `${Number(v).toLocaleString('en-US')} ms`} />}
        />
        {props.median !== null && (
          <ReferenceLine x={props.median} stroke="var(--fg)" strokeWidth={2} ifOverflow="extendDomain" />
        )}
        <Scatter data={data} fill="var(--color-ms)" fillOpacity={0.75} isAnimationActive={false} />
      </ScatterChart>
    </ChartContainer>
  );
}
