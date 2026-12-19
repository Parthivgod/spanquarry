import { useMemo } from 'react';
import type { DashboardState } from '../state/dashboardState';
import { latestSpanEvents } from '../state/dashboardState';
import { presentAlerts } from '../alertPresentation';
import { IconEye, IconLock, IconWarning } from './icons';
import GlobalStatsPopover from './GlobalStatsPopover';

type Props = {
  state: DashboardState;
  onShowLive: () => void;
  onShowReplay: () => void;
  onSelectReplay: (traceId: string) => void;
  onSelectLive: (traceId: string) => void;
  onStartSimulation: () => void;
};

export default function DashboardHeader({
  state,
  onShowLive,
  onShowReplay,
  onSelectReplay,
  onSelectLive,
  onStartSimulation,
}: Props) {
  const bucket = state.displayTraceId ? state.traces[state.displayTraceId] : undefined;
  const latestSpans = useMemo(() => latestSpanEvents(bucket?.events ?? []), [bucket?.events]);
  const agents = [...new Set(latestSpans.map((event) => event.agent_id))];
  const agentsLabel = agents.length === 0 ? null : agents.length <= 3 ? agents.join(' · ') : `${agents.length} agents`;
  const anomalies = presentAlerts(bucket?.events ?? [], bucket?.anomalies ?? []).length;
  const isRedacted = (bucket?.events ?? []).some((event) => {
    const input = event.input == null ? '' : JSON.stringify(event.input);
    const output = event.output == null ? '' : JSON.stringify(event.output);
    return input.includes('[REDACTED]') || output.includes('[REDACTED]');
  });
  const completedTraces = state.traceSummaries.filter((trace) => trace.is_complete);
  const connectionLabel = state.socketStatus === 'connected'
    ? 'Connected'
    : state.socketStatus === 'reconnecting'
      ? 'Reconnecting'
      : state.socketStatus === 'connecting'
        ? 'Connecting'
        : 'Offline';

  return (
    <header className="app__header" id="dashboard-header">
      <div className="app__header-left">
        <h1 className="app__logo"><span className="app__logo-icon">◉</span> SpanQuarry</h1>
        <div className="app__run-context">
          <span className="app__run-id" title={state.displayTraceId ?? undefined}>
            {state.pendingReplayTraceId ? `loading ${state.pendingReplayTraceId}…` : state.displayTraceId ?? 'awaiting events…'}
          </span>
          {agentsLabel && <span className="app__run-agents">{agentsLabel}</span>}
        </div>
      </div>

      <div className="app__header-right">
        <span
          className={`app__anomaly-badge ${anomalies > 0 ? 'app__anomaly-badge--active' : ''}`}
          aria-label={`${anomalies} alert ${anomalies === 1 ? 'episode' : 'episodes'}`}
          aria-live="polite"
        >
          <IconWarning size={13} /> {anomalies} {anomalies === 1 ? 'Alert' : 'Alerts'}
        </span>

        <div className="app__segmented" role="group" aria-label="View mode">
          <button
            type="button"
            className={`app__segment ${state.mode === 'LIVE' ? 'app__segment--active app__segment--live' : ''}`}
            onClick={onShowLive}
            disabled={state.liveTraceIds.length === 0}
            aria-pressed={state.mode === 'LIVE'}
            title={state.liveTraceIds.length === 0 ? 'No live trace has arrived yet' : undefined}
          >
            Live
          </button>
          <button
            type="button"
            className={`app__segment ${state.mode === 'REPLAY' ? 'app__segment--active' : ''}`}
            onClick={onShowReplay}
            disabled={!state.defaultReplayTraceId}
            aria-pressed={state.mode === 'REPLAY'}
          >
            Historical Replay
          </button>
        </div>

        <GlobalStatsPopover stats={state.cumulativeStats} />

        {state.mode === 'REPLAY' && (
          <select
            className="app__trace-select"
            value={state.displayTraceId ?? ''}
            onChange={(event) => onSelectReplay(event.target.value)}
            aria-label="Trace to replay"
          >
            {completedTraces.map((trace) => (
              <option key={trace.trace_id} value={trace.trace_id}>Trace: {trace.trace_id}</option>
            ))}
          </select>
        )}

        {state.mode === 'LIVE' && state.liveTraceIds.length > 1 && (
          <select
            className="app__trace-select"
            value={state.displayTraceId ?? ''}
            onChange={(event) => onSelectLive(event.target.value)}
            aria-label="Active live trace"
          >
            {state.liveTraceIds.map((traceId) => <option key={traceId} value={traceId}>{traceId}</option>)}
          </select>
        )}

        {state.mode !== 'SIMULATED' && (
          <button type="button" className="app__action app__action--demo" onClick={onStartSimulation}>
            Run Simulated Demo
          </button>
        )}

        <span
          className={`app__redaction ${isRedacted ? 'app__redaction--on' : ''}`}
          title={isRedacted ? 'Inputs or outputs were redacted by the SDK before transmission.' : 'Full input/output capture was received.'}
        >
          {isRedacted ? <IconLock size={12} /> : <IconEye size={12} />}
          {isRedacted ? 'Redacted' : 'Full Capture'}
        </span>

        <span className={`app__connection app__connection--${state.socketStatus}`} aria-live="polite">
          <span className="app__connection-dot" aria-hidden="true" /> {connectionLabel}
        </span>
      </div>
    </header>
  );
}
