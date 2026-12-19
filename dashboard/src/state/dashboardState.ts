import type { AnomalyEvent, SpanEvent } from '../hooks/useEventSource';

export type DashboardMode = 'IDLE' | 'REPLAY' | 'LIVE' | 'SIMULATED';
export type TraceOrigin = 'backend' | 'fixture' | 'live' | 'simulation';
export type SocketStatus = 'connecting' | 'connected' | 'reconnecting' | 'offline';
export type SimulationStatus = 'running' | 'complete' | 'stopped' | null;

export type TraceSummary = {
  trace_id: string;
  start_time: string | null;
  end_time: string | null;
  is_complete: boolean;
  status: 'active' | 'success' | 'error';
};

export type TracePayload = {
  trace_id: string;
  spans: SpanEvent[];
  start_time: string;
  end_time: string | null;
  status: 'success' | 'error';
  anomalies?: AnomalyEvent[] | null;
};

export type CumulativeStats = {
  total_traces: number;
  anomalous_traces: number;
  uptime_seconds: number | null;
  generated_at: string | null;
  source: 'backend' | 'fixture';
};

export type TraceBucket = {
  events: SpanEvent[];
  anomalies: AnomalyEvent[];
  origin: TraceOrigin;
  updatedAt: number;
};

export type DashboardState = {
  mode: DashboardMode;
  displayTraceId: string | null;
  defaultReplayTraceId: string | null;
  replayPinned: boolean;
  livePinned: boolean;
  traces: Record<string, TraceBucket>;
  traceSummaries: TraceSummary[];
  liveTraceIds: string[];
  pendingReplayTraceId: string | null;
  replayError: string | null;
  socketStatus: SocketStatus;
  socketError: string | null;
  simulationStatus: SimulationStatus;
  selectedSpanId: string | null;
  cumulativeStats: CumulativeStats | null;
};

export type DashboardAction =
  | { type: 'TRACE_SUMMARIES_RECEIVED'; traces: TraceSummary[] }
  | { type: 'REPLAY_REQUESTED'; traceId: string; pinned: boolean }
  | { type: 'TRACE_SNAPSHOT_LOADED'; trace: TracePayload; origin: 'backend' | 'fixture'; pinned: boolean }
  | { type: 'REPLAY_FAILED'; message: string }
  | { type: 'INGEST_EVENT'; source: 'live' | 'simulation'; event: SpanEvent }
  | { type: 'INGEST_ANOMALY'; source: 'live' | 'simulation'; event: AnomalyEvent }
  | { type: 'SOCKET_STATUS_CHANGED'; status: SocketStatus; error?: string | null }
  | { type: 'RECONNECT_EXPIRED' }
  | { type: 'SHOW_REPLAY' }
  | { type: 'SHOW_LIVE' }
  | { type: 'SELECT_LIVE_TRACE'; traceId: string }
  | { type: 'FOLLOW_LIVE_TRACE'; traceId: string }
  | { type: 'START_SIMULATION'; traceId: string }
  | { type: 'STOP_SIMULATION' }
  | { type: 'COMPLETE_SIMULATION' }
  | { type: 'EXIT_SIMULATION' }
  | { type: 'LIVE_TRACE_SETTLED'; traceId: string }
  | { type: 'SELECT_SPAN'; spanId: string | null }
  | { type: 'STATS_LOADED'; stats: CumulativeStats };

const ALLOWED_TRANSITIONS: Record<DashboardMode, DashboardMode[]> = {
  IDLE: ['IDLE', 'REPLAY', 'LIVE', 'SIMULATED'],
  REPLAY: ['REPLAY', 'LIVE', 'SIMULATED', 'IDLE'],
  LIVE: ['LIVE', 'REPLAY', 'SIMULATED', 'IDLE'],
  SIMULATED: ['SIMULATED', 'REPLAY', 'LIVE', 'IDLE'],
};

function canTransition(from: DashboardMode, to: DashboardMode): boolean {
  return ALLOWED_TRANSITIONS[from].includes(to);
}

function moveToFront(items: string[], value: string): string[] {
  return [value, ...items.filter((item) => item !== value)];
}

function appendEvent(
  traces: Record<string, TraceBucket>,
  event: SpanEvent,
  origin: 'live' | 'simulation'
): Record<string, TraceBucket> {
  const current = traces[event.trace_id];
  return {
    ...traces,
    [event.trace_id]: {
      events: [...(current?.events ?? []), event],
      anomalies: current?.anomalies ?? [],
      origin,
      updatedAt: Date.now(),
    },
  };
}

function appendAnomaly(
  traces: Record<string, TraceBucket>,
  event: AnomalyEvent,
  origin: 'live' | 'simulation'
): Record<string, TraceBucket> {
  const current = traces[event.trace_id];
  return {
    ...traces,
    [event.trace_id]: {
      events: current?.events ?? [],
      anomalies: [...(current?.anomalies ?? []).filter(
        (existing) => existing.rule !== event.rule || existing.span_id !== event.span_id
      ), event],
      origin,
      updatedAt: Date.now(),
    },
  };
}

function bucketFromSnapshot(trace: TracePayload, origin: 'backend' | 'fixture'): TraceBucket {
  return { events: trace.spans, anomalies: trace.anomalies ?? [], origin, updatedAt: Date.now() };
}

export function latestSpanEvents(events: SpanEvent[]): SpanEvent[] {
  const latest = new Map<string, SpanEvent>();
  for (const event of events) latest.set(event.span_id, event);
  return [...latest.values()];
}

export function isTraceComplete(bucket: TraceBucket | undefined): boolean {
  if (!bucket) return false;
  const latest = latestSpanEvents(bucket.events);
  return latest.length > 0 && latest.every((span) => span.end_time !== null);
}

function summaryFromBucket(traceId: string, bucket: TraceBucket): TraceSummary {
  const latest = latestSpanEvents(bucket.events);
  const startTimes = bucket.events.map((event) => event.start_time).filter(Boolean);
  const endTimes = latest.map((event) => event.end_time).filter((value): value is string => Boolean(value));
  const hasError = latest.some((event) => event.status.status === 'error');
  return {
    trace_id: traceId,
    start_time: startTimes.length > 0 ? [...startTimes].sort()[0] : null,
    end_time: endTimes.length > 0 ? [...endTimes].sort().at(-1) ?? null : null,
    is_complete: true,
    status: hasError ? 'error' : 'success',
  };
}

export const initialDashboardState: DashboardState = {
  mode: 'IDLE',
  displayTraceId: null,
  defaultReplayTraceId: null,
  replayPinned: false,
  livePinned: false,
  traces: {},
  traceSummaries: [],
  liveTraceIds: [],
  pendingReplayTraceId: null,
  replayError: null,
  socketStatus: 'connecting',
  socketError: null,
  simulationStatus: null,
  selectedSpanId: null,
  cumulativeStats: null,
};

export function dashboardReducer(state: DashboardState, action: DashboardAction): DashboardState {
  switch (action.type) {
    case 'TRACE_SUMMARIES_RECEIVED':
      return { ...state, traceSummaries: action.traces };

    case 'REPLAY_REQUESTED':
      return {
        ...state,
        pendingReplayTraceId: action.traceId,
        replayPinned: action.pinned || state.replayPinned,
        replayError: null,
      };

    case 'TRACE_SNAPSHOT_LOADED': {
      const loadedBucket = bucketFromSnapshot(action.trace, action.origin);
      const traces = {
        ...state.traces,
        [action.trace.trace_id]: loadedBucket,
      };
      const loadedSummary: TraceSummary = {
        trace_id: action.trace.trace_id,
        start_time: action.trace.start_time,
        end_time: action.trace.end_time,
        is_complete: true,
        status: action.trace.status,
      };
      const shouldSelect = action.pinned || state.mode === 'IDLE' || (state.mode === 'REPLAY' && !state.replayPinned);
      const mode = shouldSelect && canTransition(state.mode, 'REPLAY') ? 'REPLAY' : state.mode;
      return {
        ...state,
        mode,
        traces,
        traceSummaries: state.traceSummaries.some((item) => item.trace_id === action.trace.trace_id)
          ? state.traceSummaries
          : [loadedSummary, ...state.traceSummaries],
        displayTraceId: shouldSelect ? action.trace.trace_id : state.displayTraceId,
        defaultReplayTraceId: action.pinned ? state.defaultReplayTraceId : action.trace.trace_id,
        replayPinned: action.pinned,
        livePinned: false,
        pendingReplayTraceId: null,
        replayError: null,
        selectedSpanId: shouldSelect ? null : state.selectedSpanId,
      };
    }

    case 'REPLAY_FAILED':
      return { ...state, pendingReplayTraceId: null, replayError: action.message };

    case 'INGEST_EVENT': {
      const traces = appendEvent(state.traces, action.event, action.source);
      if (action.source === 'simulation') return { ...state, traces };

      const liveTraceIds = moveToFront(state.liveTraceIds, action.event.trace_id);
      const autoActivate = state.mode === 'IDLE' || (state.mode === 'REPLAY' && !state.replayPinned);
      const followNewest = state.mode === 'LIVE' && !state.livePinned;
      const shouldSelect = autoActivate || followNewest;
      return {
        ...state,
        traces,
        liveTraceIds,
        mode: shouldSelect && canTransition(state.mode, 'LIVE') ? 'LIVE' : state.mode,
        displayTraceId: shouldSelect ? action.event.trace_id : state.displayTraceId,
        replayPinned: shouldSelect ? false : state.replayPinned,
        selectedSpanId: shouldSelect ? null : state.selectedSpanId,
      };
    }

    case 'INGEST_ANOMALY': {
      const traces = appendAnomaly(state.traces, action.event, action.source);
      if (action.source === 'simulation') return { ...state, traces };

      const liveTraceIds = moveToFront(state.liveTraceIds, action.event.trace_id);
      const autoActivate = state.mode === 'IDLE' || (state.mode === 'REPLAY' && !state.replayPinned);
      const followNewest = state.mode === 'LIVE' && !state.livePinned;
      const shouldSelect = autoActivate || followNewest;
      return {
        ...state,
        traces,
        liveTraceIds,
        mode: shouldSelect && canTransition(state.mode, 'LIVE') ? 'LIVE' : state.mode,
        displayTraceId: shouldSelect ? action.event.trace_id : state.displayTraceId,
        replayPinned: shouldSelect ? false : state.replayPinned,
        selectedSpanId: shouldSelect ? null : state.selectedSpanId,
      };
    }

    case 'SOCKET_STATUS_CHANGED':
      return {
        ...state,
        socketStatus: action.status,
        socketError: action.error === undefined ? state.socketError : action.error,
      };

    case 'RECONNECT_EXPIRED':
      if (state.mode !== 'LIVE' || !state.defaultReplayTraceId) {
        return { ...state, socketStatus: 'offline' };
      }
      return {
        ...state,
        mode: canTransition(state.mode, 'REPLAY') ? 'REPLAY' : state.mode,
        displayTraceId: state.defaultReplayTraceId,
        replayPinned: false,
        livePinned: false,
        socketStatus: 'offline',
        selectedSpanId: null,
      };

    case 'SHOW_REPLAY':
      if (!state.defaultReplayTraceId || !canTransition(state.mode, 'REPLAY')) return state;
      return {
        ...state,
        mode: 'REPLAY',
        displayTraceId: state.defaultReplayTraceId,
        replayPinned: false,
        livePinned: false,
        selectedSpanId: null,
      };

    case 'SHOW_LIVE': {
      const traceId = state.liveTraceIds[0];
      if (!traceId || !canTransition(state.mode, 'LIVE')) return state;
      return {
        ...state,
        mode: 'LIVE',
        displayTraceId: traceId,
        replayPinned: false,
        livePinned: false,
        selectedSpanId: null,
      };
    }

    case 'SELECT_LIVE_TRACE':
      if (!state.liveTraceIds.includes(action.traceId) || !canTransition(state.mode, 'LIVE')) return state;
      return {
        ...state,
        mode: 'LIVE',
        displayTraceId: action.traceId,
        livePinned: true,
        selectedSpanId: null,
      };

    case 'FOLLOW_LIVE_TRACE':
      if (!canTransition(state.mode, 'LIVE')) return state;
      return {
        ...state,
        mode: 'LIVE',
        displayTraceId: action.traceId,
        liveTraceIds: moveToFront(state.liveTraceIds, action.traceId),
        replayPinned: false,
        livePinned: true,
        selectedSpanId: null,
      };

    case 'START_SIMULATION':
      if (!canTransition(state.mode, 'SIMULATED')) return state;
      return {
        ...state,
        mode: 'SIMULATED',
        displayTraceId: action.traceId,
        traces: {
          ...state.traces,
          [action.traceId]: { events: [], anomalies: [], origin: 'simulation', updatedAt: Date.now() },
        },
        simulationStatus: 'running',
        replayPinned: false,
        livePinned: false,
        selectedSpanId: null,
      };

    case 'STOP_SIMULATION':
      return state.mode === 'SIMULATED' && state.simulationStatus === 'running'
        ? { ...state, simulationStatus: 'stopped' }
        : state;

    case 'COMPLETE_SIMULATION':
      return state.mode === 'SIMULATED' && state.simulationStatus === 'running'
        ? { ...state, simulationStatus: 'complete' }
        : state;

    case 'EXIT_SIMULATION': {
      if (state.mode !== 'SIMULATED') return state;
      if (state.defaultReplayTraceId && canTransition(state.mode, 'REPLAY')) {
        return {
          ...state,
          mode: 'REPLAY',
          displayTraceId: state.defaultReplayTraceId,
          simulationStatus: null,
          replayPinned: false,
          selectedSpanId: null,
        };
      }
      const liveTraceId = state.liveTraceIds[0];
      if (liveTraceId && canTransition(state.mode, 'LIVE')) {
        return { ...state, mode: 'LIVE', displayTraceId: liveTraceId, simulationStatus: null };
      }
      return { ...state, mode: 'IDLE', displayTraceId: null, simulationStatus: null };
    }

    case 'LIVE_TRACE_SETTLED': {
      if (state.mode !== 'LIVE' || state.displayTraceId !== action.traceId) return state;
      const bucket = state.traces[action.traceId];
      if (!bucket || !isTraceComplete(bucket) || !canTransition(state.mode, 'REPLAY')) return state;
      const summary = summaryFromBucket(action.traceId, bucket);
      return {
        ...state,
        mode: 'REPLAY',
        defaultReplayTraceId: action.traceId,
        replayPinned: false,
        livePinned: false,
        traceSummaries: [summary, ...state.traceSummaries.filter((item) => item.trace_id !== action.traceId)],
        selectedSpanId: null,
      };
    }

    case 'SELECT_SPAN':
      return { ...state, selectedSpanId: action.spanId };

    case 'STATS_LOADED':
      return { ...state, cumulativeStats: action.stats };
  }
}
