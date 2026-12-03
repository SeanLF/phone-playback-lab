// Draws a spec (ui/view-spec.ts) with json-render over shadcn's components (generated into ui/components/ui/ by the
// shadcn CLI, on Base UI), styled by Tailwind: tailwind.css, built into www/view.css by rolldown.config.ts.
import type { Spec } from '@json-render/core';
import { defineRegistry, JSONUIProvider, Renderer } from '@json-render/react';
import { JumpChart } from './components/jump-chart.tsx';
import { Badge } from './components/ui/badge.tsx';
import { buttonVariants } from './components/ui/button.tsx';
import { Card, CardContent, CardHeader, CardTitle } from './components/ui/card.tsx';
import { Table, TableBody, TableCaption, TableCell, TableHead, TableHeader, TableRow } from './components/ui/table.tsx';
import { cn } from './lib/utils.ts';
import { mascotImage } from './mascot.ts';
import { catalog, type ScreenSpec } from './view-spec.ts';

const GAP = { none: 'gap-0', sm: 'gap-2', md: 'gap-3', lg: 'gap-5' } as const;
const ALIGN = { start: 'items-start', center: 'items-center', end: 'items-end', stretch: 'items-stretch' } as const;
const DOT = {
  ready: 'bg-status-ok',
  testing: 'bg-status-run',
  done: 'bg-status-ok',
  failed: 'bg-status-bad',
  offline: 'bg-muted-foreground',
} as const;

const MIN = { sm: '14rem', md: '20rem', lg: '26rem' } as const;
const SIZE = { large: 240, small: 96, tiny: 56 } as const;
const { registry } = defineRegistry(catalog, {
  components: {
    Stack: ({ props, children }) => (
      <div
        className={cn(
          'flex',
          props.direction === 'horizontal' ? 'flex-row flex-wrap' : 'flex-col',
          GAP[props.gap ?? 'md'],
          ALIGN[props.align ?? 'stretch'],
        )}
      >
        {children}
      </div>
    ),
    Badge: ({ props }) => (
      <Badge variant={props.status === 'failed' ? 'destructive' : 'outline'} className="h-6 gap-2 px-3 tabular-nums">
        <i className={cn('size-2 shrink-0 rounded-full', DOT[props.status])} />
        <span className="truncate">{props.text}</span>
      </Badge>
    ),
    Heading: ({ props }) => {
      const Tag = props.level ?? 'h2';
      return (
        <Tag className={cn('font-semibold tracking-tight', Tag === 'h1' ? 'text-xl' : 'text-base')}>{props.text}</Tag>
      );
    },
    Text: ({ props }) => (
      <p className={cn('text-sm', props.tone === 'muted' && 'text-muted-foreground')}>{props.text}</p>
    ),
    Card: ({ props, children }) => (
      <Card className="w-full">
        {props.title && (
          <CardHeader>
            <CardTitle>{props.title}</CardTitle>
          </CardHeader>
        )}
        <CardContent className="flex flex-col gap-3">{children}</CardContent>
      </Card>
    ),
    Table: ({ props }) => {
      // A column of numbers is right-aligned throughout, a stray text cell in it too.
      const numeric = new Set(
        props.numeric ?? props.rows.flatMap((row) => row.flatMap((cell, i) => (typeof cell === 'number' ? [i] : []))),
      );
      const align = (i: number) => (numeric.has(i) ? 'text-right tabular-nums' : '');
      return (
        <Table className="text-xs [&_td:first-child]:sticky [&_td:first-child]:left-0 [&_td:first-child]:bg-card [&_th:first-child]:sticky [&_th:first-child]:left-0 [&_th:first-child]:bg-card sm:text-sm [&_td]:px-1.5 [&_th]:px-1.5 sm:[&_td]:px-2 sm:[&_th]:px-2">
          <TableCaption className="sr-only">{props.caption}</TableCaption>
          {props.columns.length > 0 && (
            <TableHeader>
              <TableRow>
                {props.columns.map((c, i) => (
                  // biome-ignore lint/suspicious/noArrayIndexKey: columns have no identity beyond their place
                  <TableHead key={i} className={cn('h-auto whitespace-normal py-2 text-muted-foreground', align(i))}>
                    {c}
                  </TableHead>
                ))}
              </TableRow>
            </TableHeader>
          )}
          <TableBody>
            {props.rows.map((row, r) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: rows have no identity beyond their place
              <TableRow key={r}>
                {row.map((cell, i) => (
                  <TableCell
                    // biome-ignore lint/suspicious/noArrayIndexKey: cells have no identity beyond their place
                    key={i}
                    className={cn(
                      numeric.has(i) ? 'whitespace-nowrap' : 'whitespace-normal break-words',
                      align(i),
                      numeric.has(i) && 'font-semibold',
                    )}
                  >
                    {typeof cell === 'number' ? (
                      cell.toLocaleString('en-US')
                    ) : typeof cell === 'object' ? (
                      <i
                        role="img"
                        aria-label="Measuring"
                        className="inline-block size-2 animate-pulse rounded-full bg-status-run"
                      />
                    ) : (
                      cell
                    )}
                  </TableCell>
                ))}
              </TableRow>
            ))}
          </TableBody>
        </Table>
      );
    },
    Columns: ({ props, children }) => (
      <div
        className="grid gap-3"
        style={{ gridTemplateColumns: `repeat(auto-fit, minmax(min(100%, ${MIN[props.min]}), 1fr))` }}
      >
        {children}
      </div>
    ),
    // The caption names the chart for screen readers; the page says once what the dots and the line are.
    Chart: ({ props }) =>
      props.values.length ? (
        <JumpChart values={props.values} median={props.median} max={props.max} caption={props.caption} />
      ) : (
        // The chart's height, so the first jump moves nothing.
        <div className="h-28" />
      ),
    Link: ({ props }) => (
      <a href={props.href} className={buttonVariants({ variant: 'link' })}>
        {props.text}
      </a>
    ),
    Mascot: ({ props }) => {
      const px = SIZE[props.size];
      return (
        <img
          {...mascotImage(props.pose, px)}
          className="mascot block h-auto max-w-full"
          decoding="async"
          alt=""
          aria-hidden="true"
        />
      );
    },
  },
});

// The cast is the library's own typing gap: what the catalog infers for `slots` (unknown) is not its Spec's (string[]).
// The renderer needs the library's providers (state, visibility, actions) around it, though a screen uses none of them.
export const view = (screen: ScreenSpec) => (
  <JSONUIProvider registry={registry}>
    <Renderer spec={screen as Spec} registry={registry} />
  </JSONUIProvider>
);
