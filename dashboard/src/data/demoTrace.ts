import replayTrace from './replayTrace.json';
import simulationFrames from './simulatedTraceEvents.json';
import type { AnomalyEvent, SpanEvent } from '../hooks/useEventSource';
import type { CumulativeStats, TracePayload, TraceSummary } from '../state/dashboardState';

type SimulationFrame =
  | { kind: 'span'; payload: SpanEvent }
  | { kind: 'anomaly'; payload: AnomalyEvent };

export const STATIC_REPLAY_TRACE = replayTrace as unknown as TracePayload;
export const STATIC_TRACE_SUMMARY: TraceSummary = {
  trace_id: STATIC_REPLAY_TRACE.trace_id,
  start_time: STATIC_REPLAY_TRACE.start_time,
  end_time: STATIC_REPLAY_TRACE.end_time,
  is_complete: true,
  status: STATIC_REPLAY_TRACE.status,
};

// These fallback totals describe only the bundled trace. The UI labels their
// fixture provenance and never presents them as measured backend history.
export const STATIC_STATS_FALLBACK: CumulativeStats = {
  total_traces: 1,
  anomalous_traces: 1,
  uptime_seconds: null,
  generated_at: null,
  source: 'fixture',
};

export const SIMULATION_TRACE_ID = 'simulated-support-triage';
export const SIMULATION_DELAY_MS = 800;
export const SIMULATION_FRAMES = simulationFrames as unknown as SimulationFrame[];
