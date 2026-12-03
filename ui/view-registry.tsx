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
const ITEM_DOT = {
  done: 'bg-status-ok',
  running: 'bg-status-run animate-pulse',
  waiting: 'bg-border',
  failed: 'bg-status-bad',
} as const;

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
        props.rows.flatMap((row) => row.flatMap((cell, i) => (typeof cell === 'number' ? [i] : []))),
      );
      const align = (i: number) => (numeric.has(i) ? 'text-right tabular-nums' : '');
      return (
        <Table className="text-xs sm:text-sm [&_td]:px-1.5 [&_th]:px-1.5 sm:[&_td]:px-2 sm:[&_th]:px-2">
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
                    {typeof cell === 'number' ? cell.toLocaleString('en-US') : cell}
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
    List: ({ props, children }) => (
      <ul aria-label={props.label} className="m-0 flex list-none flex-col gap-1 p-0">
        {children}
      </ul>
    ),
    ListItem: ({ props, children }) => (
      <li aria-current={props.state === 'running' ? 'step' : undefined} className="flex flex-col gap-1">
        <div className={cn('flex items-baseline gap-2 text-sm', props.state === 'waiting' && 'text-muted-foreground')}>
          <i className={cn('size-2 shrink-0 translate-y-px self-center rounded-full', ITEM_DOT[props.state])} />
          <span className={cn('min-w-0 flex-1', props.state === 'running' && 'font-semibold')}>{props.label}</span>
          {props.value && (
            <span
              className={cn('w-44 shrink-0 text-right tabular-nums', props.state === 'failed' && 'text-status-bad')}
            >
              {props.value}
            </span>
          )}
        </div>
        {props.note && <p className="m-0 pl-4 text-xs text-status-bad">{props.note}</p>}
        {children && <ul className="m-0 flex list-none flex-col gap-1 p-0 pl-4">{children}</ul>}
      </li>
    ),
    Chart: ({ props }) =>
      props.values.length ? (
        <figure className="m-0">
          <figcaption className="text-xs text-muted-foreground">{props.caption}</figcaption>
          <JumpChart values={props.values} median={props.median} max={props.max} caption={props.caption} />
        </figure>
      ) : (
        // The chart's height, so the first jump moves nothing.
        <p className="m-0 flex h-[8.75rem] items-center text-xs text-muted-foreground">{props.caption}: none yet</p>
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
