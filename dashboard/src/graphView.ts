/**
 * graphView.ts — "Steps" view of a trace: the spans a person reasons about.
 *
 * The LangGraph adapter records every LangChain runnable, so one model turn
 * becomes four spans (chain wrapper, prompt template, LLM call, output
 * parser). The Steps view hides that plumbing and lists the remaining spans
 * in start order, so a 41-span SWE-bench trace reads as ~15 steps. It only
 * changes what the dashboard draws: the stored span set, the detectors and
 * the "Full trace" view are untouched.
 *
 * Never hidden: root spans, error spans and spans that anchor an alert.
 */

import type { SpanEvent } from './hooks/useEventSource';

export type GraphViewMode = 'steps' | 'full';

export type TraceStep = {
  span: SpanEvent;
  /** 1-based position in start order */
  step: number;
  /** Readable label, e.g. `read_file(util.py:1)` or `Router LLM` */
  label: string;
};

/** LangChain prompt templates and output parsers. */
const PLUMBING_STATE = /(PromptTemplate|Parser)$/;
/** Anonymous LangChain runnables (conditional-edge lambdas, bare sequences). */
const PLUMBING_DELEGATION = /^(Runnable\w*|Unnamed|<lambda>)$/;

function isPlumbingState(span: SpanEvent): boolean {
  return span.span_type === 'state_update' && PLUMBING_STATE.test(span.name);
}

/** Spans the Steps view hides. `keep` holds span ids that must stay visible (alert anchors). */
export function hiddenSpanIds(spans: SpanEvent[], keep: ReadonlySet<string> = new Set()): Set<string> {
  const ids = new Set(spans.map((span) => span.span_id));
  const children = new Map<string, SpanEvent[]>();
  for (const span of spans) {
    if (!span.parent_span_id) continue;
    const list = children.get(span.parent_span_id) ?? [];
    list.push(span);
    children.set(span.parent_span_id, list);
  }
  const hidden = new Set<string>();
  for (const span of spans) {
    const isRoot = !span.parent_span_id || !ids.has(span.parent_span_id);
    if (isRoot || keep.has(span.span_id) || span.status.status === 'error') continue;
    const wrapper = span.span_type === 'delegation'
      && (PLUMBING_DELEGATION.test(span.name) || (children.get(span.span_id) ?? []).some(isPlumbingState));
    if (isPlumbingState(span) || wrapper) hidden.add(span.span_id);
  }
  return hidden;
}

function humanize(name: string): string {
  const spaced = name.replace(/[_-]+/g, ' ').trim();
  return spaced ? spaced[0].toUpperCase() + spaced.slice(1) : name;
}

function shortValue(key: string, value: unknown): string {
  if (typeof value === 'string') {
    if (key === 'path' || key.endsWith('_path')) return value.split('/').pop() ?? value;
    const flat = value.replace(/\s+/g, ' ').trim();
    return `"${flat.length > 32 ? `${flat.slice(0, 31)}…` : flat}"`;
  }
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return '…';
}

/** `read_file(util.py:1)`, `search_repo("byte string assertion")`, `Router LLM`. */
export function stepLabel(span: SpanEvent): string {
  if (span.span_type === 'llm_call') {
    // Adapter names model runs "<role>-llm:<provider>.<model>:<rev>".
    const colon = span.name.indexOf(':');
    if (colon === -1) return span.name;
    // The model id is the same on every node and shown in the panel header and inspector.
    return `${humanize(span.name.slice(0, colon).replace(/-llm$/, ''))} LLM`;
  }
  if (span.span_type === 'tool_call' && span.input && typeof span.input === 'object' && !Array.isArray(span.input)) {
    const args = Object.entries(span.input as Record<string, unknown>);
    const path = args.find(([key]) => key === 'path');
    const line = args.find(([key]) => key === 'start_line');
    if (path && line && args.length === 2) return `${span.name}(${shortValue('path', path[1])}:${line[1]})`;
    return `${span.name}(${args.map(([key, value]) => shortValue(key, value)).join(', ')})`;
  }
  if (span.span_type === 'delegation' && /[_-]/.test(span.name)) return humanize(span.name);
  return span.name;
}

/** Visible steps in start order. Pass alert anchor ids in `keep`. */
export function traceSteps(spans: SpanEvent[], keep: ReadonlySet<string> = new Set()): TraceStep[] {
  const hidden = hiddenSpanIds(spans, keep);
  return spans
    .map((span, index) => ({ span, index }))
    .filter(({ span }) => !hidden.has(span.span_id))
    .sort((a, b) => Date.parse(a.span.start_time) - Date.parse(b.span.start_time) || a.index - b.index)
    .map(({ span }, index) => ({ span, step: index + 1, label: stepLabel(span) }));
}
