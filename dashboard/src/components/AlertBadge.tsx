import { memo } from 'react';
import { IconWarning } from './icons';
import './AlertBadge.css';

interface AlertBadgeProps {
  label: string;
  count?: number;
}

/**
 * AlertBadge — anomaly flag chip pinned to a flagged node's corner.
 *
 * Shows the presentation label and the number of alert episodes anchored
 * to this node. Historical storm records can therefore use their old scope.
 */
function AlertBadge({ label, count = 1 }: AlertBadgeProps) {
  return (
    <div className="alert-badge">
      <span className="alert-badge__icon"><IconWarning size={11} /></span>
      <span className="alert-badge__text">{label}{count > 1 ? ` +${count - 1}` : ''}</span>
    </div>
  );
}

export default memo(AlertBadge);
