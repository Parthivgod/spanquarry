import type { SimulationStatus } from '../state/dashboardState';

type Props = {
  status: Exclude<SimulationStatus, null>;
  inspectPanelOpen: boolean;
  onRestart: () => void;
  onStop: () => void;
  onExit: () => void;
};

const STATUS_LABELS: Record<Exclude<SimulationStatus, null>, string> = {
  running: 'Demo running',
  stopped: 'Demo stopped',
  complete: 'Demo complete',
};

export default function SimulationPlaybackBar({
  status,
  inspectPanelOpen,
  onRestart,
  onStop,
  onExit,
}: Props) {
  return (
    <div
      className={`app__playback${inspectPanelOpen ? ' app__playback--inspect-open' : ''}`}
      role="group"
      aria-label="Simulation playback controls"
    >
      <span className={`app__playback-status app__playback-status--${status}`} aria-live="polite">
        <span className="app__playback-status-dot" aria-hidden="true" />
        {STATUS_LABELS[status]}
      </span>
      <span className="app__playback-divider" aria-hidden="true" />
      <button type="button" className="app__playback-button app__playback-button--primary" onClick={onRestart}>
        <span aria-hidden="true">↻</span> Restart
      </button>
      {status === 'running' && (
        <button type="button" className="app__playback-button" onClick={onStop}>
          <span className="app__playback-stop-icon" aria-hidden="true" /> Stop
        </button>
      )}
      <button type="button" className="app__playback-button" onClick={onExit}>
        <span aria-hidden="true">×</span> Exit
      </button>
    </div>
  );
}
