import { useCallback, useEffect, useMemo, useRef } from 'react';
import {
  Background,
  BackgroundVariant,
  Controls,
  MiniMap,
  ReactFlow,
  useEdgesState,
  useNodesState,
  type Edge,
  type Node,
  type NodeMouseHandler,
  type ReactFlowInstance,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import type { SimulationStatus, TraceBucket } from '../state/dashboardState';
import { latestSpanEvents } from '../state/dashboardState';
import { presentAlerts } from '../alertPresentation';
import { displayRuleMeta } from '../anomalyEvidence';
import { traceSteps, type GraphViewMode } from '../graphView';
import { getLayoutedElements, getSnakeLayout } from '../layout';
import AgentNode, { type AgentNodeData } from './AgentNode';
import Legend from './Legend';
import SimulationPlaybackBar from './SimulationPlaybackBar';

const nodeTypes = { agentNode: AgentNode };

function duration(start: string, end: string | null): number | null {
  return end ? new Date(end).getTime() - new Date(start).getTime() : null;
}

export default function TraceGraph({
  traceId,
  bucket,
  onSelectSpan,
  simulationStatus,
  inspectPanelOpen,
  onRestartSimulation,
  onStopSimulation,
  onExitSimulation,
  viewMode,
  onViewModeChange,
}: {
  traceId: string | null;
  bucket?: TraceBucket;
  onSelectSpan: (spanId: string) => void;
  simulationStatus: SimulationStatus;
  inspectPanelOpen: boolean;
  onRestartSimulation: () => void;
  onStopSimulation: () => void;
  onExitSimulation: () => void;
  viewMode: GraphViewMode;
  onViewModeChange: (mode: GraphViewMode) => void;
}) {
  const [nodes, setNodes, onNodesChange] = useNodesState<Node>([]);
  const [edges, setEdges, onEdgesChange] = useEdgesState<Edge>([]);
  const flow = useRef<ReactFlowInstance<Node, Edge> | null>(null);
  const canvas = useRef<HTMLDivElement | null>(null);
  const latest = useMemo(() => latestSpanEvents(bucket?.events ?? []), [bucket?.events]);
  const alerts = useMemo(() => presentAlerts(bucket?.events ?? [], bucket?.anomalies ?? []), [bucket?.events, bucket?.anomalies]);

  const anchorIds = useMemo(() => new Set(alerts.map((alert) => alert.anchorSpanId)), [alerts]);
  const steps = useMemo(
    () => (viewMode === 'steps' ? traceSteps(latest, anchorIds) : null),
    [viewMode, latest, anchorIds],
  );

  useEffect(() => {
    const visible = steps ?? latest.map((span) => ({ span, step: undefined, label: span.name }));
    const rawNodes: Node[] = visible.map(({ span: event, step, label }) => {
      const anchored = alerts.filter((alert) => alert.anchorSpanId === event.span_id);
      const anomaly = anchored[0]?.primary;
      const reason = anomaly?.details.reason;
      const data: AgentNodeData = {
        label,
        step,
        spanType: event.span_type,
        status: event.status.status === 'error' ? 'error' : event.end_time === null ? 'active' : 'complete',
        agentId: event.agent_id,
        tokenUsage: event.token_usage,
        duration: duration(event.start_time, event.end_time),
        anomaly: anomaly ? {
          rule: anomaly.rule,
          label: displayRuleMeta(anomaly).label,
          count: anchored.length,
          description: typeof reason === 'string' ? reason : 'Anomaly detected',
          timestamp: event.end_time ?? event.start_time,
        } : null,
        onSelect: onSelectSpan,
      };
      return { id: event.span_id, type: 'agentNode', position: { x: 0, y: 0 }, data };
    });
    if (steps) {
      // Steps view: consecutive steps joined in start order.
      const stepEdges: Edge[] = steps.slice(1).map(({ span }, index) => ({
        id: `s-${steps[index].span.span_id}-${span.span_id}`,
        source: steps[index].span.span_id,
        target: span.span_id,
        type: 'smoothstep',
        animated: span.end_time === null,
        style: { stroke: '#475569', strokeWidth: 1.5 },
      }));
      setNodes(getSnakeLayout(rawNodes, Math.min(4, rawNodes.length || 1)));
      setEdges(stepEdges);
      return;
    }
    const ids = new Set(rawNodes.map((node) => node.id));
    const rawEdges: Edge[] = latest
      .filter((event) => event.parent_span_id && ids.has(event.parent_span_id))
      .map((event) => ({
        id: `e-${event.parent_span_id}-${event.span_id}`,
        source: event.parent_span_id as string,
        target: event.span_id,
        animated: event.end_time === null,
        style: { stroke: '#475569', strokeWidth: 1.5 },
      }));
    const layouted = getLayoutedElements(rawNodes, rawEdges, { direction: 'TB', nodesep: 60, ranksep: 100 });
    setNodes(layouted.nodes);
    setEdges(layouted.edges);
  }, [traceId, latest, steps, alerts, onSelectSpan, setNodes, setEdges]);

  useEffect(() => {
    if (nodes.length === 0 || !flow.current) return;
    const frame = requestAnimationFrame(() => {
      void flow.current?.fitView({ padding: 0.1, duration: 180 });
    });
    return () => cancelAnimationFrame(frame);
  }, [nodes.length, edges.length, viewMode]);

  // Re-fit when the canvas changes size (side panel collapsed/expanded, window resize).
  useEffect(() => {
    const element = canvas.current;
    if (!element || typeof ResizeObserver === 'undefined') return;
    let frame = 0;
    const observer = new ResizeObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => void flow.current?.fitView({ padding: 0.1, duration: 180 }));
    });
    observer.observe(element);
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
    };
  }, []);

  const onNodeClick: NodeMouseHandler = useCallback((_event, node) => onSelectSpan(node.id), [onSelectSpan]);

  return (
    <div className="app__canvas" id="graph-canvas" ref={canvas}>
      <Legend />
      {latest.length > 0 && (
        <div className="app__view-toggle" role="group" aria-label="Graph view">
          <button
            type="button"
            className={viewMode === 'steps' ? 'is-active' : ''}
            aria-pressed={viewMode === 'steps'}
            onClick={() => onViewModeChange('steps')}
            title="Model and tool calls in time order; LangChain prompt, parser and wrapper spans hidden"
          >
            Steps{steps ? ` · ${steps.length}` : ''}
          </button>
          <button
            type="button"
            className={viewMode === 'full' ? 'is-active' : ''}
            aria-pressed={viewMode === 'full'}
            onClick={() => onViewModeChange('full')}
            title="Every recorded span as a parent-child tree"
          >
            Full trace · {latest.length}
          </button>
        </div>
      )}
      {nodes.length === 0 && (
        <div className="app__canvas-empty" role="status">
          <span className="app__canvas-empty-icon">◌</span>
          Preparing trace data…
        </div>
      )}
      <ReactFlow
        nodes={nodes}
        edges={edges}
        onNodesChange={onNodesChange}
        onEdgesChange={onEdgesChange}
        onNodeClick={onNodeClick}
        nodeTypes={nodeTypes}
        onInit={(instance) => {
          flow.current = instance;
          void instance.fitView({ padding: 0.1 });
        }}
        fitView
        fitViewOptions={{ padding: 0.1 }}
        proOptions={{ hideAttribution: true }}
      >
        <Controls className="app__controls" showInteractive={false} />
        <MiniMap
          className="app__minimap"
          nodeColor={(node) => {
            const data = node.data as AgentNodeData;
            if (data.anomaly) return '#fb923c';
            if (data.status === 'error') return '#f87171';
            if (data.status === 'active') return '#22d3ee';
            return '#4ade80';
          }}
          maskColor="rgba(0, 0, 0, 0.7)"
        />
        <Background variant={BackgroundVariant.Dots} gap={20} size={1} color="rgba(255, 255, 255, 0.04)" />
      </ReactFlow>
      {simulationStatus && (
        <SimulationPlaybackBar
          status={simulationStatus}
          inspectPanelOpen={inspectPanelOpen}
          onRestart={onRestartSimulation}
          onStop={onStopSimulation}
          onExit={onExitSimulation}
        />
      )}
    </div>
  );
}
