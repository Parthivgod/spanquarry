import type { DashboardState } from '../state/dashboardState';

function replayTime(state: DashboardState): string | null {
  const summary = state.traceSummaries.find((item) => item.trace_id === state.displayTraceId);
  if (!summary?.end_time) return null;
  return new Intl.DateTimeFormat(undefined, {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  }).format(new Date(summary.end_time));
}

export default function ModeBanner({ state }: { state: DashboardState }) {
  const bucket = state.displayTraceId ? state.traces[state.displayTraceId] : undefined;
  let title = 'Idle — loading the latest session';
  let detail = 'The live connection is starting silently in the background.';

  if (state.mode === 'REPLAY') {
    const time = replayTime(state);
    const source = bucket?.origin === 'fixture' ? 'bundled support-triage session' : time ? `last session ${time}` : 'completed session';
    title = `◐ Replay — ${source}`;
    detail = state.replayPinned
      ? 'Pinned history view. New live events will not interrupt it.'
      : 'A new live event will switch this view to Live automatically.';
  } else if (state.mode === 'LIVE') {
    title = 'Live — receiving events';
    detail = state.socketStatus === 'reconnecting'
      ? 'Connection interrupted; preserving this trace during the reconnect window.'
      : 'The canvas is following the newest active trace.';
  } else if (state.mode === 'SIMULATED') {
    const suffix = state.simulationStatus === 'complete'
      ? 'Complete'
      : state.simulationStatus === 'stopped'
        ? 'Stopped'
        : 'Running';
    title = `Simulated — ${suffix}`;
    detail = 'Local fixture events only. No agent, LLM, or external API is being called.';
  }

  return (
    <div className={`mode-banner mode-banner--${state.mode.toLowerCase()}`} role="status" aria-live="polite">
      <span className="mode-banner__indicator" aria-hidden="true" />
      <strong>{title}</strong>
      <span className="mode-banner__detail">{detail}</span>
    </div>
  );
}
