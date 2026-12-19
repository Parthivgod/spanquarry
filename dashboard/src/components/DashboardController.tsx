import { useCallback, useEffect, useRef, useState } from 'react';
import { useEventSource, type AnomalyEvent, type SpanEvent } from '../hooks/useEventSource';
import { presentAlerts } from '../alertPresentation';
import type { GraphViewMode } from '../graphView';
import {
  isTraceComplete,
  type CumulativeStats,
  type TracePayload,
  type TraceSummary,
} from '../state/dashboardState';
import { useDashboardState } from '../state/DashboardContext';
import {
  SIMULATION_DELAY_MS,
  SIMULATION_FRAMES,
  SIMULATION_TRACE_ID,
  STATIC_REPLAY_TRACE,
  STATIC_STATS_FALLBACK,
  STATIC_TRACE_SUMMARY,
} from '../data/demoTrace';
import DashboardHeader from './DashboardHeader';
import InspectPanel from './InspectPanel';
import MetricsBar from './MetricsBar';
import ModeBanner from './ModeBanner';
import TraceGraph from './TraceGraph';

const LIVE_SETTLE_MS = 3_000;
const VIEW_MODE_KEY = 'spanquarry.graphView';

/** Per-viewer UI preference; storage can be unavailable (private mode, blocked site data). */
function readPreference(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writePreference(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // Preference is a convenience only.
  }
}
const STATS_REFRESH_MS = 30_000;

function validSummary(value: unknown): value is TraceSummary {
  if (!value || typeof value !== 'object') return false;
  const item = value as Partial<TraceSummary>;
  return typeof item.trace_id === 'string' && typeof item.is_complete === 'boolean';
}

function validTrace(value: unknown): value is TracePayload {
  if (!value || typeof value !== 'object') return false;
  const trace = value as Partial<TracePayload>;
  return typeof trace.trace_id === 'string' && Array.isArray(trace.spans);
}

function validStats(value: unknown): value is Omit<CumulativeStats, 'source'> {
  if (!value || typeof value !== 'object') return false;
  const stats = value as Partial<CumulativeStats>;
  return typeof stats.total_traces === 'number'
    && typeof stats.anomalous_traces === 'number'
    && typeof stats.uptime_seconds === 'number';
}

async function fetchJson(path: string, signal?: AbortSignal): Promise<unknown> {
  const response = await fetch(path, { signal });
  if (!response.ok) throw new Error(`${path} request failed (HTTP ${response.status}).`);
  return response.json();
}

export default function DashboardController() {
  const { state, dispatch } = useDashboardState();
  const simulationRun = useRef(0);
  const [viewMode, setViewMode] = useState<GraphViewMode>(() => (readPreference(VIEW_MODE_KEY) === 'full' ? 'full' : 'steps'));
  const changeViewMode = useCallback((mode: GraphViewMode) => {
    setViewMode(mode);
    writePreference(VIEW_MODE_KEY, mode);
  }, []);
  const bucket = state.displayTraceId ? state.traces[state.displayTraceId] : undefined;
  const presentedAlerts = presentAlerts(bucket?.events ?? [], bucket?.anomalies ?? []);
  const selectedSpan = state.selectedSpanId
    ? bucket?.events.slice().reverse().find((event) => event.span_id === state.selectedSpanId) ?? null
    : null;
  const selectedAlerts = state.selectedSpanId
    ? presentedAlerts.filter((alert) => alert.memberSpanIds.includes(state.selectedSpanId!))
    : [];

  const handleLiveSpan = useCallback((event: SpanEvent) => {
    dispatch({ type: 'INGEST_EVENT', source: 'live', event });
  }, [dispatch]);
  const handleLiveAnomaly = useCallback((event: AnomalyEvent) => {
    dispatch({ type: 'INGEST_ANOMALY', source: 'live', event });
  }, [dispatch]);
  const handleSocketStatus = useCallback((status: 'connecting' | 'connected' | 'reconnecting' | 'offline', error?: string | null) => {
    dispatch({ type: 'SOCKET_STATUS_CHANGED', status, error });
  }, [dispatch]);
  const handleReconnectExpired = useCallback(() => dispatch({ type: 'RECONNECT_EXPIRED' }), [dispatch]);

  useEventSource('/ws', {
    onSpan: handleLiveSpan,
    onAnomaly: handleLiveAnomaly,
    onStatus: handleSocketStatus,
    onReconnectExpired: handleReconnectExpired,
  });

  useEffect(() => {
    const controller = new AbortController();
    const bootstrap = async () => {
      try {
        const response = await fetchJson('/traces', controller.signal) as { traces?: unknown[] };
        const summaries = (response.traces ?? []).filter(validSummary);
        dispatch({ type: 'TRACE_SUMMARIES_RECEIVED', traces: summaries });
        const completed = summaries.filter((trace) => trace.is_complete);
        if (completed.length === 0) throw new Error('No completed backend trace is available.');
        let lastError: unknown = null;
        for (const candidate of completed) {
          try {
            const trace = await fetchJson(`/history/${encodeURIComponent(candidate.trace_id)}`, controller.signal);
            if (!validTrace(trace)) throw new Error('History response did not match the trace contract.');
            dispatch({ type: 'TRACE_SNAPSHOT_LOADED', trace, origin: 'backend', pinned: false });
            return;
          } catch (error) {
            if (controller.signal.aborted) return;
            lastError = error;
          }
        }
        throw lastError ?? new Error('Completed backend traces could not be loaded.');
      } catch (error) {
        if (controller.signal.aborted) return;
        dispatch({ type: 'TRACE_SUMMARIES_RECEIVED', traces: [STATIC_TRACE_SUMMARY] });
        dispatch({ type: 'TRACE_SNAPSHOT_LOADED', trace: STATIC_REPLAY_TRACE, origin: 'fixture', pinned: false });
        const message = error instanceof Error ? error.message : 'Historical replay is unavailable.';
        dispatch({ type: 'REPLAY_FAILED', message: `${message} Using the bundled replay fixture.` });
      }
    };
    void bootstrap();
    return () => controller.abort();
  }, [dispatch]);

  useEffect(() => {
    let cancelled = false;
    const loadStats = async () => {
      try {
        const value = await fetchJson('/stats');
        if (!cancelled && validStats(value)) {
          dispatch({ type: 'STATS_LOADED', stats: { ...value, source: 'backend' } });
          return;
        }
        throw new Error('Stats response did not match the expected contract.');
      } catch {
        if (!cancelled) dispatch({ type: 'STATS_LOADED', stats: STATIC_STATS_FALLBACK });
      }
    };
    void loadStats();
    const timer = setInterval(loadStats, STATS_REFRESH_MS);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [dispatch]);

  useEffect(() => {
    if (state.mode !== 'LIVE' || !state.displayTraceId || !isTraceComplete(bucket)) return;
    const traceId = state.displayTraceId;
    const timer = setTimeout(() => dispatch({ type: 'LIVE_TRACE_SETTLED', traceId }), LIVE_SETTLE_MS);
    return () => clearTimeout(timer);
  }, [state.mode, state.displayTraceId, bucket, dispatch]);

  useEffect(() => () => {
    simulationRun.current += 1;
  }, []);

  const loadReplay = useCallback(async (traceId: string, pinned: boolean) => {
    dispatch({ type: 'REPLAY_REQUESTED', traceId, pinned });
    if (traceId === STATIC_REPLAY_TRACE.trace_id) {
      dispatch({ type: 'TRACE_SNAPSHOT_LOADED', trace: STATIC_REPLAY_TRACE, origin: 'fixture', pinned });
      return;
    }
    try {
      const trace = await fetchJson(`/history/${encodeURIComponent(traceId)}`);
      if (!validTrace(trace)) throw new Error('History response did not match the trace contract.');
      dispatch({ type: 'TRACE_SNAPSHOT_LOADED', trace, origin: 'backend', pinned });
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Failed to load historical trace.';
      dispatch({ type: 'REPLAY_FAILED', message });
    }
  }, [dispatch]);

  const startSimulation = useCallback(() => {
    const runId = simulationRun.current + 1;
    simulationRun.current = runId;
    dispatch({ type: 'START_SIMULATION', traceId: SIMULATION_TRACE_ID });
    const play = async () => {
      for (let index = 0; index < SIMULATION_FRAMES.length; index += 1) {
        if (index > 0) await new Promise((resolve) => setTimeout(resolve, SIMULATION_DELAY_MS));
        if (simulationRun.current !== runId) return;
        const frame = SIMULATION_FRAMES[index];
        if (frame.kind === 'span') {
          dispatch({ type: 'INGEST_EVENT', source: 'simulation', event: frame.payload });
        } else {
          dispatch({ type: 'INGEST_ANOMALY', source: 'simulation', event: frame.payload });
        }
      }
      if (simulationRun.current === runId) dispatch({ type: 'COMPLETE_SIMULATION' });
    };
    void play();
  }, [dispatch]);

  const stopSimulation = useCallback(() => {
    simulationRun.current += 1;
    dispatch({ type: 'STOP_SIMULATION' });
  }, [dispatch]);
  const exitSimulation = useCallback(() => {
    simulationRun.current += 1;
    dispatch({ type: 'EXIT_SIMULATION' });
  }, [dispatch]);
  const selectSpan = useCallback((spanId: string) => dispatch({ type: 'SELECT_SPAN', spanId }), [dispatch]);
  const closeInspect = useCallback(() => dispatch({ type: 'SELECT_SPAN', spanId: null }), [dispatch]);

  return (
    <div className="app" id="spanquarry-dashboard">
      <ModeBanner state={state} />
      <DashboardHeader
        state={state}
        onShowLive={() => dispatch({ type: 'SHOW_LIVE' })}
        onShowReplay={() => dispatch({ type: 'SHOW_REPLAY' })}
        onSelectReplay={(traceId) => void loadReplay(traceId, true)}
        onSelectLive={(traceId) => dispatch({ type: 'SELECT_LIVE_TRACE', traceId })}
        onStartSimulation={startSimulation}
      />
      <main className="app__main">
        <MetricsBar bucket={bucket} viewMode={viewMode} />
        {state.replayError && state.mode === 'REPLAY' && <div role="status" className="app__notice">{state.replayError}</div>}
        {state.socketError && state.mode === 'LIVE' && <div role="status" className="app__notice">{state.socketError}</div>}
        <div className="app__workbench">
        <TraceGraph
          traceId={state.displayTraceId}
          bucket={bucket}
          onSelectSpan={selectSpan}
          simulationStatus={state.mode === 'SIMULATED' ? state.simulationStatus : null}
          inspectPanelOpen={Boolean(selectedSpan)}
          onRestartSimulation={startSimulation}
          onStopSimulation={stopSimulation}
          onExitSimulation={exitSimulation}
          viewMode={viewMode}
          onViewModeChange={changeViewMode}
        />
        </div>
      </main>
      <InspectPanel span={selectedSpan} alerts={selectedAlerts} events={bucket?.events ?? []} onClose={closeInspect} />
    </div>
  );
}
