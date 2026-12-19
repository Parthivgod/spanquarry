import { useMemo, type ReactNode } from 'react';
import type { TraceBucket } from '../state/dashboardState';
import { latestSpanEvents } from '../state/dashboardState';
import { presentAlerts } from '../alertPresentation';
import { traceSteps, type GraphViewMode } from '../graphView';
import { IconActivity, IconCheckCircle, IconGraph, IconWarning, IconXCircle } from './icons';

function Stat({ icon, value, label, tone = '' }: { icon: ReactNode; value: string | number; label: string; tone?: string }) {
  return (
    <div className="app__stat">
      <span className={`app__stat-icon ${tone}`}>{icon}</span>
      <span className="app__stat-value">{value}</span>
      <span className="app__stat-label">{label}</span>
    </div>
  );
}

export default function MetricsBar({ bucket, viewMode }: { bucket?: TraceBucket; viewMode: GraphViewMode }) {
  const current = useMemo(() => {
    const latest = latestSpanEvents(bucket?.events ?? []);
    const alerts = presentAlerts(bucket?.events ?? [], bucket?.anomalies ?? []);
    return {
      total: latest.length,
      steps: traceSteps(latest, new Set(alerts.map((alert) => alert.anchorSpanId))).length,
      complete: latest.filter((span) => span.end_time !== null && span.status.status !== 'error').length,
      active: latest.filter((span) => span.end_time === null).length,
      errors: latest.filter((span) => span.status.status === 'error').length,
      anomalies: alerts.length,
    };
  }, [bucket]);

  return (
    <div className="app__metrics" aria-label="Dashboard metrics">
      <section className="app__metric-group" aria-labelledby="current-trace-metrics">
        <div className="app__metric-heading" id="current-trace-metrics">Current Trace</div>
        {viewMode === 'steps' && current.steps !== current.total && (
          <Stat icon={<IconGraph size={14} />} value={current.steps} label="Steps" />
        )}
        <Stat icon={<IconGraph size={14} />} value={current.total} label="Spans" />
        <Stat icon={<IconCheckCircle size={14} />} value={current.complete} label="Complete" tone="app__stat-icon--complete" />
        <Stat icon={<IconActivity size={14} />} value={current.active} label="Active" tone="app__stat-icon--active" />
        <Stat icon={<IconXCircle size={14} />} value={current.errors} label="Error spans" tone="app__stat-icon--error" />
        <Stat icon={<IconWarning size={14} />} value={current.anomalies} label="Alert episodes" tone="app__stat-icon--anomalous" />
      </section>
    </div>
  );
}
