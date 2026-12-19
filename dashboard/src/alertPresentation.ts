import type { AnomalyEvent, SpanEvent } from './hooks/useEventSource';

export interface PresentedAlert {
  id: string;
  anchorSpanId: string;
  memberSpanIds: string[];
  primary: AnomalyEvent;
  rawFindings: AnomalyEvent[];
}

function errorSignature(value: unknown): string | null {
  if (typeof value !== 'string' || !value.trim()) return null;
  // Stack frames differ when the same exception propagates to a parent span.
  // Compare the exception headline only, then require direct ancestry and
  // nearly simultaneous completion below.
  return value.split('Traceback (most recent call last)')[0].trim();
}

/** Group only a propagated error with its direct child and the same exception.
 * Raw worker findings stay intact. Unrelated errors remain separate episodes. */
export function presentAlerts(events: SpanEvent[], findings: AnomalyEvent[]): PresentedAlert[] {
  const latest = new Map(events.map((span) => [span.span_id, span]));
  const unique = new Map<string, AnomalyEvent>();
  for (const finding of findings) {
    unique.set(`${finding.rule}\u0000${finding.span_id}`, finding);
  }
  const raw = [...unique.values()];
  const crashes = new Map(raw.filter((a) => a.rule === 'crashes').map((a) => [a.span_id, a]));
  const parent = new Map([...crashes.keys()].map((id) => [id, id]));
  const find = (id: string): string => {
    const next = parent.get(id) ?? id;
    if (next === id) return id;
    const root = find(next);
    parent.set(id, root);
    return root;
  };

  for (const [childId, childFinding] of crashes) {
    const child = latest.get(childId);
    const parentId = child?.parent_span_id;
    if (!child || !parentId || !crashes.has(parentId)) continue;
    const parentSpan = latest.get(parentId);
    const parentFinding = crashes.get(parentId);
    const childError = errorSignature(childFinding.details?.exception_details);
    const parentError = errorSignature(parentFinding?.details?.exception_details);
    const childEnd = child.end_time ? Date.parse(child.end_time) : NaN;
    const parentEnd = parentSpan?.end_time ? Date.parse(parentSpan.end_time) : NaN;
    if (!childError || childError !== parentError) continue;
    if (!Number.isFinite(childEnd) || !Number.isFinite(parentEnd)) continue;
    if (parentEnd < childEnd || parentEnd - childEnd > 2000) continue;
    parent.set(parentId, find(childId));
  }

  const groups = new Map<string, AnomalyEvent[]>();
  for (const finding of raw) {
    const key = finding.rule === 'crashes' ? `crash:${find(finding.span_id)}` : `${finding.rule}:${finding.span_id}`;
    groups.set(key, [...(groups.get(key) ?? []), finding]);
  }
  return [...groups.entries()].map(([id, rawFindings]) => {
    const anchorSpanId = id.startsWith('crash:') ? id.slice(6) : rawFindings[0].span_id;
    return {
      id,
      anchorSpanId,
      memberSpanIds: [...new Set(rawFindings.map((a) => a.span_id))],
      primary: rawFindings.find((a) => a.span_id === anchorSpanId) ?? rawFindings[0],
      rawFindings,
    };
  });
}
