import * as Popover from '@radix-ui/react-popover';
import type { CumulativeStats } from '../state/dashboardState';
import { IconActivity, IconGraph, IconWarning, IconX } from './icons';

export default function GlobalStatsPopover({ stats }: { stats: CumulativeStats | null }) {
  return (
    <Popover.Root modal>
      <Popover.Trigger asChild>
        <button type="button" className="app__system-health" aria-label="System Health: open global statistics">
          <IconActivity size={13} />
          System Health
        </button>
      </Popover.Trigger>

      <Popover.Portal>
        <Popover.Content
          className="app__global-stats"
          side="bottom"
          align="end"
          sideOffset={10}
          collisionPadding={12}
          aria-label="Global system statistics"
        >
          <div className="app__global-stats-header">
            <div>
              <div className="app__global-stats-eyebrow">All Time</div>
              <div className="app__global-stats-title">System Health</div>
            </div>
            <Popover.Close asChild>
              <button type="button" className="app__global-stats-close" aria-label="Close global system statistics">
                <IconX size={13} />
              </button>
            </Popover.Close>
          </div>

          <div className="app__global-stats-grid">
            <div className="app__global-stat">
              <span className="app__global-stat-icon" aria-hidden="true"><IconGraph size={15} /></span>
              <span className="app__global-stat-value">{stats?.total_traces ?? '—'}</span>
              <span className="app__global-stat-label">Total Traces</span>
            </div>
            <div className="app__global-stat app__global-stat--anomalous">
              <span className="app__global-stat-icon" aria-hidden="true"><IconWarning size={15} /></span>
              <span className="app__global-stat-value">{stats?.anomalous_traces ?? '—'}</span>
              <span className="app__global-stat-label">Flagged Traces</span>
            </div>
          </div>

          {stats?.source === 'fixture' && (
            <div className="app__global-stats-source">Bundled fallback statistics</div>
          )}
          <Popover.Arrow className="app__global-stats-arrow" width={12} height={6} />
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
