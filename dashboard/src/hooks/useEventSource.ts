/**
 * Always-on live WebSocket transport. It reports connectivity separately from
 * data arrival so an open-but-silent socket never forces the dashboard to LIVE.
 */
import { useEffect } from 'react';
import type { SocketStatus } from '../state/dashboardState';

export type SpanStatus = {
  status: 'success' | 'error';
  exception_details?: string | null;
};

export type TokenUsage = {
  prompt_tokens?: number;
  completion_tokens?: number;
  total_tokens?: number;
};

export type SpanEvent = {
  trace_id: string;
  span_id: string;
  parent_span_id: string | null;
  span_type: 'llm_call' | 'tool_call' | 'delegation' | 'state_update';
  name: string;
  input: unknown;
  output: unknown;
  start_time: string;
  end_time: string | null;
  status: SpanStatus;
  token_usage: TokenUsage | null;
  agent_id: string;
  delegation_chain?: string[];
  hop_number?: number;
  progress_fingerprint?: string | null;
  _spanquarry_stream?: string;
  _spanquarry_stream_id?: string;
  _spanquarry_event_cursor?: string;
  _spanquarry_anomaly_cursor?: string;
};

export type AnomalyEvent = {
  rule: string;
  span_id: string;
  trace_id: string;
  agent_id: string;
  details: Record<string, unknown>;
  is_anomaly: boolean;
  detected_at?: string;
  rule_version?: string;
  contributing_span_ids?: string[];
  threshold_snapshot?: Record<string, unknown>;
  _spanquarry_stream?: string;
  _spanquarry_stream_id?: string;
  _spanquarry_event_cursor?: string;
  _spanquarry_anomaly_cursor?: string;
};

type EventSourceHandlers = {
  onSpan: (event: SpanEvent) => void;
  onAnomaly: (event: AnomalyEvent) => void;
  onStatus: (status: SocketStatus, error?: string | null) => void;
  onReconnectExpired: () => void;
};

export const RECONNECT_WINDOW_MS = 8_000;

function websocketUrl(path: string): string {
  const url = new URL(path, window.location.href);
  url.protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return url.toString();
}

export function useEventSource(path: string, handlers: EventSourceHandlers): void {
  const { onSpan, onAnomaly, onStatus, onReconnectExpired } = handlers;

  useEffect(() => {
    let ws: WebSocket | null = null;
    let closedByCleanup = false;
    let retry = 0;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    let outageTimer: ReturnType<typeof setTimeout> | null = null;
    let lastEventId: string | null = null;
    let lastAnomalyId: string | null = null;

    const clearOutageTimer = () => {
      if (outageTimer) clearTimeout(outageTimer);
      outageTimer = null;
    };

    const connect = () => {
      const resumeUrl = new URL(websocketUrl(path));
      if (lastEventId) resumeUrl.searchParams.set('last_event_id', lastEventId);
      if (lastAnomalyId) resumeUrl.searchParams.set('last_anomaly_id', lastAnomalyId);
      ws = new WebSocket(resumeUrl.toString());

      ws.onopen = () => {
        retry = 0;
        clearOutageTimer();
        onStatus('connected', null);
      };

      ws.onmessage = (message) => {
        try {
          const payload = JSON.parse(message.data) as SpanEvent | AnomalyEvent;
          if (payload._spanquarry_event_cursor) lastEventId = payload._spanquarry_event_cursor;
          if (payload._spanquarry_anomaly_cursor) lastAnomalyId = payload._spanquarry_anomaly_cursor;
          if (payload._spanquarry_stream_id && !payload._spanquarry_event_cursor && !payload._spanquarry_anomaly_cursor) {
            if (payload._spanquarry_stream === 'agentscope:anomalies') {
              lastAnomalyId = payload._spanquarry_stream_id;
            } else if (payload._spanquarry_stream === 'agentscope:events') {
              lastEventId = payload._spanquarry_stream_id;
            }
          }

          if ('is_anomaly' in payload && payload.is_anomaly) {
            onAnomaly(payload);
          } else {
            onSpan(payload as SpanEvent);
          }
        } catch (error) {
          console.error('Failed to parse WebSocket message:', error);
        }
      };

      ws.onclose = () => {
        if (closedByCleanup) return;
        onStatus('reconnecting', 'Live connection interrupted. Reconnecting…');
        if (!outageTimer) {
          outageTimer = setTimeout(() => {
            outageTimer = null;
            onStatus('offline', 'Live connection unavailable. Showing the latest replay.');
            onReconnectExpired();
          }, RECONNECT_WINDOW_MS);
        }
        const delay = Math.min(1_000 * 2 ** retry, 5_000);
        retry += 1;
        reconnectTimer = setTimeout(connect, delay);
      };

      ws.onerror = () => {
        // onclose owns reconnection and the bounded fallback window.
      };
    };

    onStatus('connecting', null);
    connect();

    return () => {
      closedByCleanup = true;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      clearOutageTimer();
      ws?.close();
    };
  }, [path, onSpan, onAnomaly, onStatus, onReconnectExpired]);
}
