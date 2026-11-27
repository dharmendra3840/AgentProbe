/**
 * Timeline geometry and labelling (PRD FR-2.1).
 *
 * The parts of the span timeline that are arithmetic rather than drawing, kept
 * in `core` so they are unit-tested: the time window a set of spans occupies,
 * and the short label each row gets.
 */

import { MODEL_RATES } from './pricing';
import { ERROR_LABELS } from './taxonomy';
import type { ErrorClass, ModelId, Run, Span } from './types';

export interface TimelineWindow {
  start: number;
  end: number;
  durationMs: number;
}

/**
 * The span of time the timeline has to show.
 *
 * `now` is the current time for a run still in flight. Without it the window
 * ends at the last span that *closed*, so while a slow tool is running the axis
 * stops moving and the open span is a sliver pinned to the right edge — the
 * moment the timeline is most worth watching, it is frozen.
 */
export function timelineWindow(run: Run, now?: number): TimelineWindow {
  const starts = run.spans.map((span) => span.startedAt);
  const ends = run.spans.map((span) => span.endedAt ?? span.startedAt);
  const liveEdge = run.endedAt === null && now !== undefined ? now : run.startedAt;

  const start = starts.length ? Math.min(run.startedAt, ...starts) : run.startedAt;
  const end = ends.length
    ? Math.max(run.endedAt ?? run.startedAt, liveEdge, ...ends)
    : Math.max(run.endedAt ?? run.startedAt + 1, liveEdge);

  // Never zero: a run that completed in under a millisecond would otherwise
  // divide by zero and render every bar at NaN% width.
  return { start, end, durationMs: Math.max(1, end - start) };
}

/**
 * The label shown in the timeline's narrow first column.
 *
 * Raw span names put their distinguishing part last — `messages.create #2`,
 * `validate:getWeather`, `fallback:claude-opus-5->claude-sonnet-5` — which is
 * exactly the part an ellipsis removes, leaving a column of identical
 * "messages.create…" rows. The short form leads with what differs. The full
 * name is still what a screen reader hears and what the detail sheet shows.
 */
export function spanLabel(span: Pick<Span, 'type' | 'name' | 'attempt'>): string {
  let label: string;
  switch (span.type) {
    case 'llm_call': {
      const turn = span.name.match(/#(\d+)/)?.[1];
      label = turn ? `Model #${turn}` : 'Model';
      break;
    }
    case 'validation':
      label = 'validate';
      break;
    case 'retry':
      label = 'retry';
      break;
    case 'fallback': {
      const target = span.name.split('->')[1] as ModelId | undefined;
      label = `→ ${(target && MODEL_RATES[target]?.label) || target || 'fallback'}`;
      break;
    }
    case 'error':
      label = ERROR_LABELS[span.name as ErrorClass] ?? span.name;
      break;
    default:
      label = span.name;
  }
  return span.attempt > 1 ? `${label} ·${span.attempt}` : label;
}
