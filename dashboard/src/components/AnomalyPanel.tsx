/**
 * AnomalyPanel.tsx — Plain-language anomaly detail with per-rule evidence,
 * rendered inside the InspectPanel when the selected span was flagged.
 *
 * Evidence is derived client-side from the flag `details` plus the span
 * events the dashboard already holds (anomalyEvidence.ts) — the same data
 * in live and historical modes, so rendering is identical (invariant #5).
 *
 * The strongest element (per the design reference): the CALL PATTERN
 * timeline for Failure Loops — the repeated calls with token counts and
 * outcomes, legible at a glance. Built generically: each of the six rules
 * gets the evidence view its data actually supports.
 *
 * References:
 *   - FR-8, Flow 4 Step 4: anomaly alerting + click-to-inspect detail
 *   - RULES.md §3 #7: detection, not enforcement — this panel only
 *     explains; it never offers actions on the monitored agent.
 */

import { useMemo, type CSSProperties } from 'react';
import { type SpanEvent } from '../hooks/useEventSource';
import type { PresentedAlert } from '../alertPresentation';
import { buildAnomalyEvidence, displayRuleMeta, type ContributingCall, type PatternStep } from '../anomalyEvidence';
import { IconWarning, IconArrowRight, IconCheck, IconX, IconSpinner } from './icons';
import './AnomalyPanel.css';

interface AnomalyPanelProps {
  alert: PresentedAlert;
  events: SpanEvent[];
}

function ContributingCalls({ calls, total, title, note }: { calls: ContributingCall[]; total: number; title: string; note: string }) {
  return (
    <div>
      <h4 className="anomaly-panel__evidence-title">{title}</h4>
      {calls.length === 0 ? <p className="anomaly-panel__note">No completed contributing calls are available in this trace.</p> : (
        <div className="anomaly-panel__contributors" role="list">
          {calls.map((call) => (
            <div className="anomaly-panel__contributor" role="listitem" key={call.spanId} title={call.spanId}>
              <span className="anomaly-panel__contributor-name">{call.name} <small>({call.spanType.replaceAll('_', ' ')})</small></span>
              <span>{call.tokens != null ? `${call.tokens.toLocaleString()} tok` : ''}</span>
              <span>{call.durationMs != null ? formatDuration(call.durationMs) : ''}</span>
            </div>
          ))}
        </div>
      )}
      <p className="anomaly-panel__note">{note}{total > calls.length ? ` Showing ${calls.length} of ${total}.` : ''}</p>
    </div>
  );
}

function formatDuration(ms: number | null): string {
  if (ms == null) return '…';
  return ms >= 1000 ? `${(ms / 1000).toFixed(1)}s` : `${Math.round(ms)}ms`;
}

function OutcomeGlyph({ outcome }: { outcome: PatternStep['outcome'] }) {
  if (outcome === 'error') return <IconX size={12} className="anomaly-panel__outcome-icon anomaly-panel__outcome-icon--error" />;
  if (outcome === 'running') return <IconSpinner size={12} className="anomaly-panel__outcome-icon anomaly-panel__outcome-icon--running" />;
  return <IconCheck size={12} className="anomaly-panel__outcome-icon anomaly-panel__outcome-icon--success" />;
}

function CallPattern({ steps, repeatCount, windowSeconds }: { steps: PatternStep[]; repeatCount: number; windowSeconds: number }) {
  if (steps.length === 0) {
    return <p className="anomaly-panel__note">The repeated calls are not in the current event window.</p>;
  }
  const overflow = repeatCount - steps.length;
  return (
    <div>
      <div className="anomaly-panel__pattern" role="list" aria-label="Call pattern, oldest first">
        {steps.map((step, i) => (
          <div role="listitem" key={i} className={`anomaly-panel__step anomaly-panel__step--${step.outcome}`}>
            <span className="anomaly-panel__step-index">{i + 1}</span>
            <span className="anomaly-panel__step-name" title={step.name}>{step.name}</span>
            <span className="anomaly-panel__step-meta">
              {step.tokens != null ? `${step.tokens.toLocaleString()} tok · ` : ''}
              {formatDuration(step.durationMs)}
            </span>
            <OutcomeGlyph outcome={step.outcome} />
          </div>
        ))}
      </div>
      <p className="anomaly-panel__pattern-footer">
        Identical call repeated{' '}
        <strong>{repeatCount}×</strong> within {windowSeconds}s
        {overflow > 0 ? ` (showing first ${steps.length})` : ''}
      </p>
    </div>
  );
}

function ThresholdBar({ value, threshold, unit, metricLabel }: { value: number; threshold: number; unit: string; metricLabel: string }) {
  const scaleMaximum = Math.max(value, threshold * 1.15, 1);
  const valuePct = (value / scaleMaximum) * 100;
  const thresholdPct = (threshold / scaleMaximum) * 100;
  const over = value > threshold;
  const barStyle = {
    '--evidence-value': `${valuePct}%`,
    '--evidence-threshold': `${thresholdPct}%`,
  } as CSSProperties;
  return (
    <div>
      <div className="anomaly-panel__bar-labels">
        <span className="anomaly-panel__bar-metric">{metricLabel}</span>
        <span className={`anomaly-panel__bar-value ${over ? 'anomaly-panel__bar-value--over' : ''}`}>
          {value.toLocaleString()}{unit} / {threshold.toLocaleString()}{unit}
        </span>
      </div>
      <div
        className="anomaly-panel__bar"
        role="img"
        aria-label={`${metricLabel}: ${value}${unit} against threshold ${threshold}${unit}`}
        style={barStyle}
      >
        <div className={`anomaly-panel__bar-fill ${over ? 'anomaly-panel__bar-fill--over' : ''}`} />
        <div className="anomaly-panel__bar-threshold" aria-hidden="true" />
      </div>
      {over && <p className="anomaly-panel__note">Exceeds the threshold by {(value - threshold).toLocaleString()}{unit}.</p>}
    </div>
  );
}

function PathEvidence({ path, repeatedAgent }: { path: string[]; repeatedAgent: string }) {
  if (path.length === 0) return null;
  return (
    <div className="anomaly-panel__path" aria-label="Delegation path">
      {path.map((agent, i) => {
        const isRepeat = agent === repeatedAgent && i > path.indexOf(agent);
        return (
          <span key={i} className="anomaly-panel__path-group" >
            {i > 0 && <IconArrowRight size={12} className="anomaly-panel__path-arrow" />}
            <span className={`anomaly-panel__path-chip ${isRepeat ? 'anomaly-panel__path-chip--repeat' : ''}`}>
              {agent}
              {isRepeat && <span className="anomaly-panel__path-repeat">↻ repeat</span>}
            </span>
          </span>
        );
      })}
    </div>
  );
}

export default function AnomalyPanel({ alert, events }: AnomalyPanelProps) {
  const anomaly = alert.primary;
  const evidence = useMemo(() => buildAnomalyEvidence(anomaly, events), [anomaly, events]);
  const meta = displayRuleMeta(anomaly);
  const reason =
    typeof anomaly.details?.reason === 'string' && anomaly.details.reason
      ? anomaly.details.reason
      : null;
  const description = meta.description;
  const groupedCrash = anomaly.rule === 'crashes' && alert.rawFindings.length > 1;

  return (
    <section className="anomaly-panel" aria-label="Anomaly detail">
      <div className="anomaly-panel__header">
        <span className="anomaly-panel__header-icon"><IconWarning size={16} /></span>
        <div>
          <h3 className="anomaly-panel__title">{groupedCrash ? 'Failure episode' : 'Anomaly Detected'}</h3>
          <span className="anomaly-panel__rule-chip">{meta.label}</span>
        </div>
      </div>

      <p className="anomaly-panel__description">{description}</p>
      {groupedCrash && <p className="anomaly-panel__note">One error propagated through {alert.rawFindings.length} spans. The worker retained a separate raw finding for each span.</p>}
      {reason && reason !== description && (
        <p className="anomaly-panel__reason"><strong>Observed:</strong> {reason}</p>
      )}

      <div className="anomaly-panel__evidence">
        {evidence.kind === 'call-pattern' && (
          <>
            <h4 className="anomaly-panel__evidence-title">Call pattern</h4>
            <CallPattern steps={evidence.steps} repeatCount={evidence.repeatCount} windowSeconds={evidence.windowSeconds} />
          </>
        )}
        {evidence.kind === 'threshold' && <>
          {evidence.scope && <p className="anomaly-panel__note"><strong>Timed scope:</strong> {evidence.scope}</p>}
          <ThresholdBar value={evidence.value} threshold={evidence.threshold} unit={evidence.unit} metricLabel={evidence.metricLabel} />
          {evidence.context && <ContributingCalls {...evidence.context} />}
        </>}
        {evidence.kind === 'exception' && (
          <>
            {evidence.exceptionDetails && (
              <pre className="anomaly-panel__exception">{evidence.exceptionDetails}</pre>
            )}
            {evidence.outputEmpty && (
              <p className="anomaly-panel__note">The LLM call completed but its output was empty.</p>
            )}
            {!evidence.exceptionDetails && !evidence.outputEmpty && (
              <p className="anomaly-panel__note">The step reported an error status.</p>
            )}
          </>
        )}
        {evidence.kind === 'path' && <PathEvidence path={evidence.path} repeatedAgent={evidence.repeatedAgent} />}
        {evidence.kind === 'unknown' && (
          <pre className="anomaly-panel__exception">{JSON.stringify(evidence.details, null, 2)}</pre>
        )}
      </div>
      {groupedCrash && <details className="anomaly-panel__raw">
        <summary>{alert.rawFindings.length} raw worker findings</summary>
        <pre>{JSON.stringify(alert.rawFindings, null, 2)}</pre>
      </details>}
    </section>
  );
}
