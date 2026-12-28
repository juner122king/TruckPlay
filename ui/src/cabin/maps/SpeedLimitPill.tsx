import type { SpeedLimitSnapshot } from './upcomingSpeedLimit'

/**
 * Navigation pill showing an upcoming speed-limit transition:
 * - `standalone` (full-screen Maps HUD): `[↓] [action text] [sign]` with an embedded bottom countdown bar
 *   and no numeric distance text.
 * - non-standalone (Dashboard guidance card): compact legacy `[↓/↑] [sign] [label?] [distance]` layout.
 */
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
  const showProgress = standalone && typeof limit.remainingRatio === 'number'
  const progress = showProgress ? Math.max(0, Math.min(1, limit.remainingRatio!)) : 0
  const cls = [
    'speed-limit-pill',
    isDown ? 'dir-down' : 'dir-up',
    limit.overspeed ? 'overspeed' : '',
    limit.urgent ? 'urgent' : '',
    compact ? 'compact' : '',
    standalone ? 'standalone' : '',
    showProgress ? 'has-progress' : '',
    limit.stage ? `stage-${limit.stage}` : '',
    american ? 'american' : '',
  ]
    .filter(Boolean)
    .join(' ')

  const signEl = (
    <span className={`speed-limit-pill-sign${limit.limit >= 100 ? ' three-digits' : ''}${american ? ' american' : ''}`}>
      <span>{limit.limit}</span>
    </span>
  )

  return (
    <div
      className={cls}
      aria-label={`${label} ${limit.limit}${!standalone && limit.distanceText ? ` ${limit.distanceText}` : ''}`}
    >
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
      {standalone ? (
        <>
          <span className="speed-limit-pill-label">{label}</span>
          {signEl}
          {showProgress && (
            <span className="speed-limit-pill-progress-track" aria-hidden="true">
              <span className="speed-limit-pill-progress-fill" style={{ transform: `scaleX(${progress})` }} />
            </span>
          )}
        </>
      ) : (
        <>
          {signEl}
          {!compact && <span className="speed-limit-pill-label">{label}</span>}
          {limit.distanceText && <span className="speed-limit-pill-distance">{limit.distanceText}</span>}
        </>
      )}
    </div>
  )
}
