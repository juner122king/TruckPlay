import { useEffect, useMemo, useRef, useState } from 'react'
import { formatTripDistance } from '../../shared/format'
import type { LaneHint } from '../../shared/host'
import { useLive } from '../state/store'
import { type Strings, useText } from '../state/text'
import type { Step, TurnKind } from './guidance'
import { instructionFor, keyOf, type ShownStep, splitDistanceText, useGuidance, useStepChange } from './guidanceStep'
import { LaneRibbon } from './LaneRibbon'
import { overviewLiveRoute } from './liveMap'
import { ManeuverGlyph } from './ManeuverGlyph'
import { useMapScale } from './mapData'
import {
  type NavWaypointsSnapshot,
  type QuantizedTripSnapshot,
  useNavWaypoints,
  useQuantizedTrip,
} from './navigationSnapshot'
import { nameOf, usePlaces } from './places'
import { addNearestStop } from './quickStop'
import { changeRoute } from './routeChange'
import { SpeedCameraPillView } from './SpeedCameraPill'
import { SpeedLimitPillView } from './SpeedLimitPill'
import type { SpeedLimitSnapshot } from './upcomingSpeedLimit'
import { useLaneHint } from './useLaneHint'
import { type SpeedCameraSnapshot, useUpcomingSpeedCamera } from './useSpeedCamera'
import { useUpcomingSpeedLimit } from './useUpcomingSpeedLimit'

const FALLBACK_STEP: Step = { kind: 'turn', maneuver: { node: -1, turn: 'straight', angle: 0, exit: null } }
/** Maximum game-scaled distance (m) before a stop disappears to treat it as naturally passed rather than deleted. */
const STOP_PASS_TOAST_MAX_M = 1500

export interface NavGuidancePanelViewProps {
  shown: ShownStep | null
  leaving: ShownStep | null
  closing: boolean
  trip: QuantizedTripSnapshot | null
  waypoints?: NavWaypointsSnapshot | null
  activeLanes: LaneHint | null
  activeTurn: TurnKind | null
  camera: SpeedCameraSnapshot | null
  speedLimit?: SpeedLimitSnapshot | null
  american?: boolean
  endingRoute: boolean
  busyFuel: boolean
  text: Strings
  onOpenOverview?: () => void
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
  waypoints = null,
  activeLanes,
  activeTurn,
  camera,
  speedLimit = null,
  american = false,
  endingRoute,
  busyFuel,
  text,
  onOpenOverview,
  onEndRoute,
  onLockedExit,
  onQuickFuel,
}: NavGuidancePanelViewProps) {
  if (!shown && !trip) return null

  const progress = Math.max(0, Math.min(100, trip?.progressPercent ?? 0))
  const markerLeft = `clamp(10px, ${progress}%, calc(100% - 10px))`
  const activeStep =
    shown ?? (trip ? { key: 'route-fallback', step: FALLBACK_STEP, distance: trip.distance, then: null } : null)
  const stopTitleFor = (step: Step) =>
    step.kind === 'stop' && waypoints?.next.number === step.number ? waypoints.next.title : null

  return (
    <div className={`nav-hud-stack${closing && !trip ? ' closing' : ''}`}>
      <article
        className="nav-main-card glass"
        aria-label={
          activeStep
            ? `${activeStep.distance} ${instructionFor(activeStep.step, text, stopTitleFor(activeStep.step))}`
            : text.apps.maps
        }
      >
        <div className="nav-main-body">
          {activeStep && (
            <div className="nav-maneuver-row">
              <div className="nav-step-stack">
                {leaving && (
                  <div key={`out:${leaving.key}`} className="nav-step-line leaving" aria-hidden="true">
                    <ManeuverRowContent shown={leaving} stopTitle={stopTitleFor(leaving.step)} text={text} />
                  </div>
                )}
                <div key={activeStep.key} className={`nav-step-line${leaving ? ' entering' : ''}`}>
                  <ManeuverRowContent shown={activeStep} stopTitle={stopTitleFor(activeStep.step)} text={text} />
                </div>
              </div>
              {activeStep.then && !closing && (
                <div
                  className={`nav-then-inline${activeStep.then.kind === 'stop' ? ' is-stop' : ''}`}
                  aria-label={`${text.nav.thenShort} ${instructionFor(activeStep.then, text, stopTitleFor(activeStep.then))}`}
                >
                  <span className="nav-then-label">{text.nav.thenShort}</span>
                  <ManeuverGlyph step={activeStep.then} size={22} />
                </div>
              )}
            </div>
          )}

          {waypoints && !closing && <NextStopStrip waypoints={waypoints} text={text} onOpenOverview={onOpenOverview} />}

          {trip && (
            <>
              <div className={`nav-trip-metrics${waypoints ? ' has-waypoints' : ''}`}>
                {waypoints && (
                  <span className="nav-dest-flag" role="img" aria-label={text.destination} title={text.destination}>
                    <DestFlagMiniGlyph />
                  </span>
                )}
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
            {waypoints?.progressStops.map((stop) => (
              <span
                key={stop.number}
                className={`nav-progress-stop${stop.isNext ? ' is-next' : ''}`}
                style={{ left: `clamp(8px, ${stop.percent}%, calc(100% - 8px))` }}
                aria-hidden="true"
              />
            ))}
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

      {!closing && (camera || speedLimit) && (
        <div className="nav-alerts-row">
          {speedLimit && (
            <div className="nav-alert-pill glass">
              <SpeedLimitPillView limit={speedLimit} label={text.speedLimitAhead} american={american} standalone />
            </div>
          )}
          {camera && (
            <div className="nav-alert-pill glass">
              <SpeedCameraPillView camera={camera} label={text.speedCamera} standalone />
            </div>
          )}
        </div>
      )}
    </div>
  )
}

function ManeuverRowContent({
  shown,
  stopTitle,
  text,
}: {
  shown: ShownStep
  stopTitle?: string | null
  text: Strings
}) {
  const isNow = shown.distance === text.now
  const isStop = shown.step.kind === 'stop'
  const { value, unit } = splitDistanceText(shown.distance)
  return (
    <>
      <div className="nav-maneuver-icon" data-now={isNow || undefined} data-stop={isStop || undefined}>
        <ManeuverGlyph step={shown.step} size={52} />
      </div>
      <div className="nav-maneuver-copy">
        <div className="nav-distance-line" data-now={isNow || undefined}>
          <span className="nav-distance-value">{value}</span>
          {unit && <span className="nav-distance-unit">{unit}</span>}
        </div>
        <div className="nav-instruction-line">{instructionFor(shown.step, text, stopTitle)}</div>
      </div>
    </>
  )
}

function NextStopStrip({
  waypoints,
  text,
  onOpenOverview,
}: {
  waypoints: NavWaypointsSnapshot
  text: Strings
  onOpenOverview?: () => void
}) {
  const { next, remainingCount } = waypoints
  const more = remainingCount - 1
  return (
    <button
      type="button"
      className={`nav-next-stop${next.approaching ? ' is-approaching' : ''}`}
      aria-label={`${text.nav.nextStopLabel} ${next.number}: ${next.title}, ${next.distance}, ${next.time}, ${next.eta}`}
      onClick={() => onOpenOverview?.()}
    >
      <span className="nav-next-stop-head">
        <span className="nav-next-stop-badge" aria-hidden="true">
          {next.number}
        </span>
        <span className="nav-next-stop-title">{next.title}</span>
        {more > 0 && <span className="nav-next-stop-more">{text.nav.moreStops(more)}</span>}
      </span>
      <span className="nav-next-stop-metrics">
        <span className="nav-next-stop-distance">{next.distance}</span>
        <span className="nav-next-stop-dot" aria-hidden="true">
          ·
        </span>
        <span className="nav-next-stop-time">{next.time}</span>
        <span className="nav-next-stop-eta">
          <span className="nav-next-stop-dot" aria-hidden="true">
            ·
          </span>
          <span>{next.eta}</span>
          {next.etaDayDelta > 0 && <sup className="nav-day-delta">+{next.etaDayDelta}</sup>}
        </span>
      </span>
    </button>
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
  const waypoints = useNavWaypoints()
  const camera = useUpcomingSpeedCamera()
  const { snapshot: speedLimit, american } = useUpcomingSpeedLimit()
  const places = usePlaces()
  const scale = useMapScale()
  const [endingRoute, setEndingRoute] = useState(false)
  const [busyFuel, setBusyFuel] = useState(false)
  const lastStopRef = useRef<{
    routeId: number
    number: number
    nodeIndex: number
    uid: string
    title: string
    distanceMeters: number
  } | null>(null)

  useEffect(() => {
    const prev = lastStopRef.current
    const cur = waypoints
      ? {
          routeId: waypoints.routeId,
          number: waypoints.next.number,
          nodeIndex: waypoints.next.nodeIndex,
          uid: waypoints.next.uid,
          title: waypoints.next.title,
          distanceMeters: waypoints.next.distanceMeters,
        }
      : null

    if (prev && prev.distanceMeters <= STOP_PASS_TOAST_MAX_M) {
      const live = useLive.getState()
      const sameRoute = cur ? cur.routeId === prev.routeId : live.route?.id === prev.routeId
      const changedStop =
        !cur ||
        (prev.uid && cur.uid ? cur.uid !== prev.uid : cur.nodeIndex !== prev.nodeIndex || cur.number !== prev.number)
      if (sameRoute && changedStop && (live.telemetry?.navigationDistance ?? 0) > 0) {
        onNotify?.(
          waypoints
            ? text.nav.stopPassedNext(prev.title, waypoints.next.title, waypoints.next.distance)
            : text.nav.stopPassedToDest(prev.title),
        )
      }
    }
    lastStopRef.current = cur
  }, [waypoints, onNotify, text])

  const laneBeforeTurn =
    lane.hint !== null &&
    (base.step?.kind === 'turn'
      ? lane.hint.node < base.step.maneuver.node
      : base.step?.kind === 'stop'
        ? lane.hint.node < base.step.node
        : true)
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
      waypoints={waypoints}
      activeLanes={activeLanes}
      activeTurn={activeTurn}
      camera={camera}
      speedLimit={speedLimit}
      american={american}
      endingRoute={endingRoute}
      busyFuel={busyFuel}
      text={text}
      onOpenOverview={overviewLiveRoute}
      onEndRoute={handleEndRoute}
      onLockedExit={() => onNotify?.(text.destinations.jobLocked)}
      onQuickFuel={handleQuickFuel}
    />
  )
}

function DestFlagMiniGlyph() {
  return (
    <svg viewBox="0 0 20 20" aria-hidden="true">
      <path
        d="M5 17.5V3.5c3-1.5 5.4 1.3 9 0v7c-3.6 1.3-6-1.5-9 0"
        fill="currentColor"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinejoin="round"
      />
    </svg>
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
