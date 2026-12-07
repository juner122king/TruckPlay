import type { SpeedLimitSnapshot } from './upcomingSpeedLimit'

/** Top-left navigation pill showing an upcoming speed-limit transition (drop or increase) with exact value. */
export function SpeedLimitPillView({
  limit,
  label,
  american = false,
  compact = false,
  standalone = false,
}: {
  limit: SpeedLimitSnapshot
  label: string
  american?: boolean
  compact?: boolean
  standalone?: boolean
}) {
  const isDown = limit.direction === 'down'
  const cls = [
    'speed-limit-pill',
    isDown ? 'dir-down' : 'dir-up',
    limit.overspeed ? 'overspeed' : '',
    limit.urgent ? 'urgent' : '',
    compact ? 'compact' : '',
    american ? 'american' : '',
  ]
    .filter(Boolean)
    .join(' ')

  return (
    <div className={cls} aria-label={`${label} ${limit.limit}${limit.distanceText ? ` ${limit.distanceText}` : ''}`}>
      <span className="speed-limit-pill-dir" aria-hidden="true">
        <svg viewBox="0 0 16 16">
          {isDown ? (
            <path
              d="M8 2.8v9.4m0 0-3.4-3.4M8 12.2l3.4-3.4"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.1"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          ) : (
            <path
              d="M8 13.2V3.8m0 0-3.4 3.4M8 3.8l3.4 3.4"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.1"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          )}
        </svg>
      </span>
      <span
        className={`speed-limit-pill-sign${limit.limit >= 100 ? ' three-digits' : ''}${american ? ' american' : ''}`}
      >
        <span>{limit.limit}</span>
      </span>
      {(!compact || standalone) && <span className="speed-limit-pill-label">{label}</span>}
      {limit.distanceText && <span className="speed-limit-pill-distance">{limit.distanceText}</span>}
    </div>
  )
}
