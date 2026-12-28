import type { TrafficLightDirection } from '../../shared/semaphores'
import { useLive } from '../state/store'
import { guidanceFor } from './guidanceDistance'
import { useLaneHint } from './useLaneHint'
import { type TrafficLightHeadSnapshot, type TrafficLightSnapshot, useUpcomingTrafficLight } from './useTrafficLight'

function DirectionArrowGlyph({ direction }: { direction: TrafficLightDirection }) {
  if (direction === 'left') {
    return (
      <svg className="traffic-dir-svg" viewBox="0 0 16 16" aria-hidden="true">
        <path
          d="M11 13.5V7.5a2 2 0 0 0-2-2H4.2M6.8 2.8 3.6 5.5l3.2 2.7"
          fill="none"
          stroke="currentColor"
          strokeWidth="2.1"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    )
  }
  if (direction === 'right') {
    return (
      <svg className="traffic-dir-svg" viewBox="0 0 16 16" aria-hidden="true">
        <path
          d="M5 13.5V7.5a2 2 0 0 1 2-2h4.8M9.2 2.8l3.2 2.7-3.2 2.7"
          fill="none"
          stroke="currentColor"
          strokeWidth="2.1"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    )
  }
  return (
    <svg className="traffic-dir-svg" viewBox="0 0 16 16" aria-hidden="true">
      <path
        d="M8 13.5V3.4M4.8 6.4 8 3l3.2 3.4"
        fill="none"
        stroke="currentColor"
        strokeWidth="2.1"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}

function TrafficLightPillCell({ head }: { head: TrafficLightHeadSnapshot }) {
  const noTimer = head.countdown <= 0
  return (
    <div
      className={`traffic-pill-cell ${head.stateClass} dir-${head.direction}${head.urgent ? ' urgent' : ''}${noTimer ? ' no-timer' : ''}${head.showDirection ? ' has-dir' : ''}`}
      data-direction={head.direction}
    >
      <span className="traffic-pill-housing" aria-hidden="true">
        <span className="traffic-pill-lamp lamp-red" />
        <span className="traffic-pill-lamp lamp-yellow" />
        <span className="traffic-pill-lamp lamp-green" />
      </span>
      {(head.showDirection || !noTimer) && (
        <span className="traffic-pill-meta">
          {head.showDirection && (
            <span className="traffic-pill-dir" aria-hidden="true">
              <DirectionArrowGlyph direction={head.direction} />
            </span>
          )}
          {!noTimer && <span className="traffic-pill-timer">{head.countdown}</span>}
        </span>
      )}
    </div>
  )
}

export function TrafficLightPillView({
  signal,
  compact = false,
  standalone = false,
}: {
  signal: TrafficLightSnapshot
  compact?: boolean
  standalone?: boolean
}) {
  const single = signal.signals.length === 1 ? signal.signals[0] : null
  return (
    <div
      className={`traffic-pill${single ? ` ${single.stateClass}` : ''}${signal.multi ? ' is-multi' : ''}${signal.urgent ? ' urgent' : ''}${compact ? ' compact' : ''}${standalone ? ' standalone' : ''}`}
    >
      {signal.signals.map((head) => (
        <TrafficLightPillCell key={head.direction} head={head} />
      ))}
    </div>
  )
}

/** Standalone lightweight top-left traffic signal HUD while free-driving without active route guidance. */
export function FreeDriveTrafficLight() {
  const hasGuidance = useLive((state) => guidanceFor(state) !== null)
  const lane = useLaneHint()
  const signal = useUpcomingTrafficLight()
  if (hasGuidance || lane.hint !== null || !signal) return null
  return (
    <div className={`free-drive-signal free-drive-traffic-light glass${signal.multi ? ' is-multi' : ''}`}>
      <TrafficLightPillView signal={signal} standalone />
    </div>
  )
}
