import { useMemo, useState } from 'react'
import { formatTripDistance } from '../../shared/format'
import type { LaneHint } from '../../shared/host'
import { useLive } from '../state/store'
import { type Strings, useText } from '../state/text'
import type { Step, TurnKind } from './guidance'
import { instructionFor, keyOf, type ShownStep, splitDistanceText, useGuidance, useStepChange } from './guidanceStep'
import { LaneRibbon } from './LaneRibbon'
import { ManeuverGlyph } from './ManeuverGlyph'
import { useMapScale } from './mapData'
import { type QuantizedTripSnapshot, useQuantizedTrip } from './navigationSnapshot'
import { nameOf, usePlaces } from './places'
import { addNearestStop } from './quickStop'
import { changeRoute } from './routeChange'
import { SpeedCameraPillView } from './SpeedCameraPill'
import { useLaneHint } from './useLaneHint'
import { type SpeedCameraSnapshot, useUpcomingSpeedCamera } from './useSpeedCamera'

const FALLBACK_STEP: Step = { kind: 'turn', maneuver: { node: -1, turn: 'straight', angle: 0, exit: null } }

export interface NavGuidancePanelViewProps {
  shown: ShownStep | null
  leaving: ShownStep | null
  closing: boolean
  trip: QuantizedTripSnapshot | null
  activeLanes: LaneHint | null
  activeTurn: TurnKind | null
  camera: SpeedCameraSnapshot | null
  endingRoute: boolean
  busyFuel: boolean
  text: Strings
  onEndRoute?: () => void
  onLockedExit?: () => void
  onQuickFuel?: () => void
}

/**
 * Pure presentation for the standalone Maps app's unified top-left navigation HUD:
 * 1. Frosted slate-teal main card (maneuver + distance + inline "then" / trip summary with +1 day /
 *    fuel range forecast + Exit button / flush bottom route progress bar with vehicle marker).
 * 2. Detached floating lane guidance bar directly underneath when lane hints are active.
 * 3. Lightweight fixed speed-camera warning pill when approaching a camera (traffic lights stay map-only).
 */
export function NavGuidancePanelView({
  shown,
  leaving,
  closing,
  trip,
  activeLanes,
  activeTurn,
  camera,
  endingRoute,
  busyFuel,
  text,
  onEndRoute,
  onLockedExit,
  onQuickFuel,
}: NavGuidancePanelViewProps) {
  if (!shown && !trip) return null

  const progress = Math.max(0, Math.min(100, trip?.progressPercent ?? 0))
  const markerLeft = `clamp(10px, ${progress}%, calc(100% - 10px))`
  const activeStep =
    shown ?? (trip ? { key: 'route-fallback', step: FALLBACK_STEP, distance: trip.distance, then: null } : null)

  return (
    <div className={`nav-hud-stack${closing && !trip ? ' closing' : ''}`}>
      <article
        className="nav-main-card glass"
        aria-label={activeStep ? `${activeStep.distance} ${instructionFor(activeStep.step, text)}` : text.apps.maps}
      >
        <div className="nav-main-body">
          {activeStep && (
            <div className="nav-maneuver-row">
              <div className="nav-step-stack">
                {leaving && (
                  <div key={`out:${leaving.key}`} className="nav-step-line leaving" aria-hidden="true">
                    <ManeuverRowContent shown={leaving} text={text} />
                  </div>
                )}
                <div key={activeStep.key} className={`nav-step-line${leaving ? ' entering' : ''}`}>
                  <ManeuverRowContent shown={activeStep} text={text} />
                </div>
              </div>
              {activeStep.then && !closing && (
                <div
                  className="nav-then-inline"
                  aria-label={`${text.nav.thenShort} ${instructionFor(activeStep.then, text)}`}
                >
                  <span className="nav-then-label">{text.nav.thenShort}</span>
                  <ManeuverGlyph step={activeStep.then} size={22} />
                </div>
              )}
            </div>
          )}

          {trip && (
            <>
              <div className="nav-trip-metrics">
                <span className="nav-metric nav-metric-distance">{trip.distance}</span>
                <span className="nav-metric nav-metric-time">{trip.totalTime}</span>
                <span className={`nav-metric nav-metric-eta${trip.arrivalDayDelta > 0 ? ' is-cross-day' : ''}`}>
                  <span className="nav-eta-time">{trip.arrival}</span>
                  {trip.arrivalDayDelta > 0 && <sup className="nav-day-delta">+{trip.arrivalDayDelta}</sup>}
                  <span className="nav-eta-suffix">{text.arrival}</span>
                </span>
              </div>

              <div className="nav-status-row">
                <FuelRangeCallout trip={trip} busyFuel={busyFuel} text={text} onQuickFuel={onQuickFuel} />

                {trip.onJob ? (
                  <button
                    type="button"
                    className="nav-exit-btn is-locked"
                    aria-disabled="true"
                    title={text.destinations.jobLocked}
                    onClick={onLockedExit}
                  >
                    <LockMiniGlyph />
                    <span>{text.nav.onJobShort}</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    className="nav-exit-btn"
                    aria-disabled={endingRoute || undefined}
                    onClick={() => {
                      if (!endingRoute) onEndRoute?.()
                    }}
                  >
                    {text.nav.exit}
                  </button>
                )}
              </div>
            </>
          )}
        </div>

        {trip && (
          <div
            className="nav-progress-bar"
            role="progressbar"
            aria-valuenow={progress}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-label={text.arrival}
          >
            <div className="nav-progress-track" aria-hidden="true">
              <div className="nav-progress-done" style={{ width: `${progress}%` }} />
              <div className="nav-progress-remaining" />
            </div>
            <span className="nav-progress-marker" style={{ left: markerLeft }} aria-hidden="true">
              <svg viewBox="0 0 16 16">
                <path d="M5.2 4.2 12.2 8 5.2 11.8 7 8Z" fill="currentColor" />
              </svg>
            </span>
          </div>
        )}
      </article>

      {!closing && activeLanes && (
        <div className="nav-lane-card glass">
          <LaneRibbon hint={activeLanes} activeTurn={activeTurn} />
        </div>
      )}

      {!closing && camera && (
        <div className="nav-alerts-row">
          <div className="nav-alert-pill glass">
            <SpeedCameraPillView camera={camera} label={text.speedCamera} standalone />
          </div>
        </div>
      )}
    </div>
  )
}

function ManeuverRowContent({ shown, text }: { shown: ShownStep; text: Strings }) {
  const isNow = shown.distance === text.now
  const { value, unit } = splitDistanceText(shown.distance)
  return (
    <>
      <div className="nav-maneuver-icon" data-now={isNow || undefined}>
        <ManeuverGlyph step={shown.step} size={52} />
      </div>
      <div className="nav-maneuver-copy">
        <div className="nav-distance-line" data-now={isNow || undefined}>
          <span className="nav-distance-value">{value}</span>
          {unit && <span className="nav-distance-unit">{unit}</span>}
        </div>
        <div className="nav-instruction-line">{instructionFor(shown.step, text)}</div>
      </div>
    </>
  )
}

function FuelRangeCallout({
  trip,
  busyFuel,
  text,
  onQuickFuel,
}: {
  trip: QuantizedTripSnapshot
  busyFuel: boolean
  text: Strings
  onQuickFuel?: () => void
}) {
  if (trip.fuelStatus === 'none') {
    return <span className="nav-fuel-spacer" aria-hidden="true" />
  }
  if (trip.fuelStatus === 'insufficient') {
    return (
      <button
        type="button"
        className="nav-fuel-info fuel-danger is-action"
        aria-disabled={busyFuel || undefined}
        onClick={() => {
          if (!busyFuel) onQuickFuel?.()
        }}
      >
        <FuelGaugeGlyph />
        <span className="nav-fuel-text">
          {busyFuel ? text.destinations.quickStops.searching : text.nav.fuelInsufficient}
        </span>
      </button>
    )
  }
  if (trip.fuelStatus === 'low' && trip.fuelRemainingText) {
    return (
      <button
        type="button"
        className="nav-fuel-info fuel-low is-action"
        aria-disabled={busyFuel || undefined}
        onClick={() => {
          if (!busyFuel) onQuickFuel?.()
        }}
      >
        <FuelGaugeGlyph />
        <span className="nav-fuel-text">
          {busyFuel ? text.destinations.quickStops.searching : text.nav.fuelLow(trip.fuelRemainingText)}
        </span>
      </button>
    )
  }
  if (trip.fuelStatus === 'ok' && trip.fuelRemainingText) {
    return (
      <span className="nav-fuel-info fuel-ok">
        <FuelGaugeGlyph />
        <span className="nav-fuel-text">{text.nav.fuelRemaining(trip.fuelRemainingText)}</span>
      </span>
    )
  }
  return <span className="nav-fuel-spacer" aria-hidden="true" />
}

/** Connected standalone Maps top-left navigation HUD panel. */
export function NavGuidancePanel({ onNotify }: { onNotify?: (message: string) => void }) {
  const text = useText()
  const base = useGuidance()
  const lane = useLaneHint()
  const trip = useQuantizedTrip()
  const camera = useUpcomingSpeedCamera()
  const places = usePlaces()
  const scale = useMapScale()
  const [endingRoute, setEndingRoute] = useState(false)
  const [busyFuel, setBusyFuel] = useState(false)

  const laneBeforeTurn = lane.hint !== null && (base.step?.kind !== 'turn' || lane.hint.node < base.step.maneuver.node)
  const step = useMemo<Step | null>(
    () =>
      laneBeforeTurn && lane.hint
        ? { kind: 'turn', maneuver: { node: lane.hint.node, turn: 'straight', angle: 0, exit: null } }
        : base.step,
    [laneBeforeTurn, lane.hint, base.step],
  )
  const distance = laneBeforeTurn ? lane.distance : base.distance
  const then = laneBeforeTurn ? null : base.then
  const activeLanes = step?.kind === 'turn' && step.maneuver.node === lane.hint?.node ? lane.hint : null
  const current = useMemo(() => (step ? { key: keyOf(step), step, distance, then } : null), [step, distance, then])
  const { shown, leaving, closing } = useStepChange(current)
  const activeTurn = shown?.step.kind === 'turn' ? shown.step.maneuver.turn : null

  const handleEndRoute = async () => {
    if (endingRoute) return
    setEndingRoute(true)
    try {
      const answer = await changeRoute('end')
      if (answer === 'done') {
        onNotify?.(text.destinations.done.end)
      } else {
        onNotify?.(text.destinations.failed)
      }
    } finally {
      setEndingRoute(false)
    }
  }

  const handleQuickFuel = async () => {
    if (busyFuel || endingRoute) return
    setBusyFuel(true)
    try {
      const live = useLive.getState()
      const result = await addNearestStop(places, 'fuel', {
        telemetry: live.telemetry,
        route: live.route,
        routeNext: live.routeNext,
        job: live.job,
      })
      if (result.status === 'added' && result.place) {
        const label = nameOf(result.place, text.destinations.kinds[result.place.kind])
        const dist =
          result.distanceMeters !== undefined && result.distanceMeters > 0
            ? formatTripDistance(result.distanceMeters * scale, text.decimal, live.mph)
            : ''
        onNotify?.(
          dist ? text.destinations.quickStops.addedDistance(label, dist) : text.destinations.quickStops.added(label),
        )
      } else if (result.status === 'noPlaces') {
        onNotify?.(text.destinations.quickStops.noNearby)
      } else {
        onNotify?.(text.destinations.failed)
      }
    } finally {
      setBusyFuel(false)
    }
  }

  return (
    <NavGuidancePanelView
      shown={shown}
      leaving={leaving}
      closing={closing}
      trip={trip}
      activeLanes={activeLanes}
      activeTurn={activeTurn}
      camera={camera}
      endingRoute={endingRoute}
      busyFuel={busyFuel}
      text={text}
      onEndRoute={handleEndRoute}
      onLockedExit={() => onNotify?.(text.destinations.jobLocked)}
      onQuickFuel={handleQuickFuel}
    />
  )
}

function FuelGaugeGlyph() {
  return (
    <svg className="nav-fuel-icon" viewBox="0 0 24 24" aria-hidden="true">
      <rect x="2.5" y="6.5" width="16.5" height="11" rx="2.4" />
      <path d="M19 10h1.6a1 1 0 0 1 1 1v2a1 1 0 0 1-1 1H19" />
      <rect className="nav-fuel-bar" x="5.2" y="9.2" width="7.2" height="5.6" rx="1" />
    </svg>
  )
}

function LockMiniGlyph() {
  return (
    <svg viewBox="0 0 20 20" aria-hidden="true">
      <rect x="4.5" y="9" width="11" height="7.8" rx="2" />
      <path d="M7 9V6.6a3 3 0 0 1 6 0V9" />
    </svg>
  )
}
