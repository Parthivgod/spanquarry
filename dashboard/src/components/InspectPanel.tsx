/**
 * InspectPanel.tsx — Slide-out detail panel for a selected span node.
 *
 * Shown when the user clicks a node in the execution graph (Flow 3, Step 4).
 * Displays: span name, type, agent ID, input/output, duration, token usage,
 * status + exception details.
 *
 * This component is designed to work identically for both live and
 * historical event sources (RULES.md §3 invariant #5).
 *
 * References:
 *   - Build Plan §4 Track C Week 4
 *   - Flow 3 Step 4: hover/click detail — input/output, duration, token usage
 *   - Flow 4 Step 4: click-to-inspect anomaly detail (future extension)
 */

import { useEffect } from 'react';
import { type SpanEvent } from '../hooks/useEventSource';
import type { PresentedAlert } from '../alertPresentation';
import AnomalyPanel from './AnomalyPanel';
import PayloadView from './PayloadView';
import './InspectPanel.css';

interface InspectPanelProps {
  span: SpanEvent | null;
  alerts: PresentedAlert[];
  /** Full event list — AnomalyPanel reconstructs call patterns from it.
   *  Same array in live and historical modes (invariant #5). */
  events: SpanEvent[];
  onClose: () => void;
}

/** Format an ISO date string to a clean HH:MM:SS.mmm display */
function formatTime(iso: string): string {
  const d = new Date(iso);
  return d.toLocaleTimeString('en-US', {
    hour12: false,
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    fractionalSecondDigits: 3,
  } as Intl.DateTimeFormatOptions);
}

/** Compute duration in ms between two ISO timestamps */
function computeDuration(start: string, end: string | null): number | null {
  if (!end) return null;
  return new Date(end).getTime() - new Date(start).getTime();
}

/** Long ids (UUIDs, trace ids) shortened for display; full value on hover. */
function IdValue({ value }: { value: string }) {
  const short = value.length > 22 ? `${value.slice(0, 10)}…${value.slice(-6)}` : value;
  return (
    <span className="inspect-panel__field-value inspect-panel__field-value--mono" title={value}>
      {short}
    </span>
  );
}

const SPAN_TYPE_LABELS: Record<string, string> = {
  llm_call: 'LLM Call',
  tool_call: 'Tool Call',
  delegation: 'Delegation',
  state_update: 'State Update',
};

export default function InspectPanel({ span, alerts, events, onClose }: InspectPanelProps) {
  // Escape closes the panel (keyboard parity with the Close button — Week 10 a11y)
  useEffect(() => {
    if (!span) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [span, onClose]);

  if (!span) return null;

  const duration = computeDuration(span.start_time, span.end_time);
  const isError = span.status.status === 'error';
  const isActive = span.end_time === null;

  return (
    <div className="inspect-panel" id="inspect-panel">
      {/* Backdrop */}
      <div className="inspect-panel__backdrop" onClick={onClose} aria-hidden="true" />

      {/* Panel */}
      <div
        className="inspect-panel__content"
        role="dialog"
        aria-modal="true"
        aria-labelledby="inspect-panel-title"
      >
        {/* Header */}
        <div className="inspect-panel__header">
          <div className="inspect-panel__title-row">
            <h2 className="inspect-panel__title" id="inspect-panel-title">{span.name}</h2>
            <button
              className="inspect-panel__close"
              onClick={onClose}
              aria-label="Close panel"
              id="inspect-panel-close"
            >
              ✕
            </button>
          </div>
          <div className="inspect-panel__subtitle">
            <span className={`inspect-panel__badge inspect-panel__badge--${span.span_type}`}>
              {SPAN_TYPE_LABELS[span.span_type] ?? span.span_type}
            </span>
            {alerts.length > 0 ? (
              <span className="inspect-panel__status inspect-panel__status--anomalous">
                ● Anomaly Detected
              </span>
            ) : (
              <span
                className={`inspect-panel__status ${
                  isError
                    ? 'inspect-panel__status--error'
                    : isActive
                      ? 'inspect-panel__status--active'
                      : 'inspect-panel__status--success'
                }`}
              >
                {isError ? '● Error' : isActive ? '● Running' : '● Complete'}
              </span>
            )}
          </div>
        </div>

        {/* Body */}
        <div className="inspect-panel__body">
          {/* Anomaly detail — plain-language description + per-rule
              evidence (Flow 4 Step 4). Replaces the raw-details JSON
              dump from the pre-redesign panel. */}
          {alerts.map((alert) => <AnomalyPanel key={alert.id} alert={alert} events={events} />)}

          {/* Input / Output first: the payload is what a demo audience looks at */}
          <PayloadView key={`in-${span.span_id}`} title="Input" value={span.input} />
          <PayloadView key={`out-${span.span_id}`} title="Output" value={span.output} />

          {/* Timing section */}
          <section className="inspect-panel__section">
            <h3 className="inspect-panel__section-title">Timing</h3>
            <div className="inspect-panel__grid">
              <div className="inspect-panel__field">
                <span className="inspect-panel__field-label">Start</span>
                <span className="inspect-panel__field-value">{formatTime(span.start_time)}</span>
              </div>
              <div className="inspect-panel__field">
                <span className="inspect-panel__field-label">End</span>
                <span className="inspect-panel__field-value">
                  {span.end_time ? formatTime(span.end_time) : '—'}
                </span>
              </div>
              <div className="inspect-panel__field">
                <span className="inspect-panel__field-label">Duration</span>
                <span className="inspect-panel__field-value inspect-panel__field-value--mono">
                  {duration != null
                    ? duration >= 1000
                      ? `${(duration / 1000).toFixed(2)}s`
                      : `${duration}ms`
                    : isActive
                      ? 'In progress…'
                      : '—'}
                </span>
              </div>
            </div>
          </section>

          {/* Identity section */}
          <section className="inspect-panel__section">
            <h3 className="inspect-panel__section-title">Identity</h3>
            <div className="inspect-panel__grid">
              <div className="inspect-panel__field">
                <span className="inspect-panel__field-label">Agent ID</span>
                <span className="inspect-panel__field-value inspect-panel__field-value--mono">
                  {span.agent_id}
                </span>
              </div>
              <div className="inspect-panel__field">
                <span className="inspect-panel__field-label">Span ID</span>
                <IdValue value={span.span_id} />
              </div>
              <div className="inspect-panel__field">
                <span className="inspect-panel__field-label">Trace ID</span>
                <IdValue value={span.trace_id} />
              </div>
              {span.parent_span_id && (
                <div className="inspect-panel__field">
                  <span className="inspect-panel__field-label">Parent Span</span>
                  <IdValue value={span.parent_span_id} />
                </div>
              )}
            </div>
          </section>

          {/* Token Usage (only if populated) */}
          {span.token_usage &&
            (span.token_usage.prompt_tokens || span.token_usage.completion_tokens) && (
              <section className="inspect-panel__section">
                <h3 className="inspect-panel__section-title">Token Usage</h3>
                <div className="inspect-panel__token-bar">
                  <div className="inspect-panel__token-item">
                    <span className="inspect-panel__token-label">Prompt</span>
                    <span className="inspect-panel__token-value">
                      {span.token_usage.prompt_tokens ?? 0}
                    </span>
                  </div>
                  <div className="inspect-panel__token-item">
                    <span className="inspect-panel__token-label">Completion</span>
                    <span className="inspect-panel__token-value">
                      {span.token_usage.completion_tokens ?? 0}
                    </span>
                  </div>
                  <div className="inspect-panel__token-item inspect-panel__token-item--total">
                    <span className="inspect-panel__token-label">Total</span>
                    <span className="inspect-panel__token-value">
                      {span.token_usage.total_tokens ?? 0}
                    </span>
                  </div>
                </div>
              </section>
            )}

          {/* Error details */}
          {isError && span.status.exception_details && (
            <section className="inspect-panel__section">
              <h3 className="inspect-panel__section-title inspect-panel__section-title--error">
                Exception
              </h3>
              <pre className="inspect-panel__code inspect-panel__code--error">
                {span.status.exception_details}
              </pre>
            </section>
          )}

        </div>
      </div>
    </div>
  );
}
