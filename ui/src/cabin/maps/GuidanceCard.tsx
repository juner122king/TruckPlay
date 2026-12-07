import { useMemo, useState } from 'react'
import { type Strings, useText } from '../state/text'
import type { Step } from './guidance'
import { instructionFor, keyOf, type ShownStep, useGuidance, useStepChange } from './guidanceStep'
import { LaneRibbon } from './LaneRibbon'
import { useLaneHint } from './useLaneHint'
import { ManeuverGlyph } from './ManeuverGlyph'
import { SpeedCameraPillView } from './SpeedCameraPill'
import { SpeedLimitPillView } from './SpeedLimitPill'
import { TrafficLightPillView } from './TrafficLightPill'
import type { SpeedLimitSnapshot } from './upcomingSpeedLimit'
import { useUpcomingSpeedCamera } from './useSpeedCamera'
import { useUpcomingSpeedLimit } from './useUpcomingSpeedLimit'
import { useUpcomingTrafficLight } from './useTrafficLight'

/** `value`, or while it's `null` the last value it had (to show a row while it closes). */
function useKept<T>(value: T | null): T | null {
  const [kept, setKept] = useState(value)
  if (value !== null && value !== kept) setKept(value)
  return value ?? kept
}

/**
 * Turn-by-turn, CarPlay's way: the next step's arrow, how far it is and what to do, and the step right
 * after it when it's close behind. On the Dashboard it's the top widget; in the Maps app, a banner over
 * the map. Nothing without a route.
 *
 * In motion with Apple's curves: the card springs in when a route starts and fades away when it ends; a
 * step done slides up and away as the next rises in its place; the "then" row opens and closes; and on
 * the Dashboard the widgets below make room for the card, and take it back, as it comes and goes.
 */
export function GuidanceCard({ variant }: { variant: 'widget' | 'banner' }) {
  const text = useText()
  const base = useGuidance()
  const lane = useLaneHint()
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
  const glyphSize = variant === 'widget' ? 62 : 54
  const activeTurn = shown?.step.kind === 'turn' ? shown.step.maneuver.turn : null

  const card = shown && (
    <article
      className={`guidance guidance-${variant} glass${variant === 'widget' ? ' widget' : ''}${closing ? ' closing' : ''}`}
      aria-label={`${shown.distance} ${instructionFor(shown.step, text)}`}
    >
      <div className="guidance-primary">
        <div className="guidance-steps">
          {leaving && (
            <div key={`out:${leaving.key}`} className="guidance-step leaving" aria-hidden>
              <StepLines shown={leaving} size={glyphSize} text={text} />
            </div>
          )}
          <div key={shown.key} className={`guidance-step${leaving ? ' entering' : ''}`}>
            <StepLines shown={shown} size={glyphSize} text={text} />
          </div>
        </div>
        {!closing && activeLanes && <LaneRibbon hint={activeLanes} activeTurn={activeTurn} />}
      </div>
      <GuidanceFooter thenStep={shown.then} closing={closing} variant={variant} />
    </article>
  )
  // On the Dashboard the card sits in a slot that grows into the column as it comes and shrinks as it goes.
  if (variant === 'widget') {
    return <div className={`widget-slot${shown && !closing ? ' open' : ''}`}>{card}</div>
  }
  return card
}

function GuidanceFooter({
  thenStep,
  closing,
  variant,
}: {
  thenStep: Step | null
  closing: boolean
  variant: 'widget' | 'banner'
}) {
  const signal = useUpcomingTrafficLight()
  const camera = useUpcomingSpeedCamera()
  const { snapshot: speedLimit, american } = useUpcomingSpeedLimit()
  return (
    <GuidanceFooterView
      thenStep={thenStep}
      signal={signal}
      camera={camera}
      speedLimit={speedLimit}
      american={american}
      closing={closing}
      variant={variant}
    />
  )
}

export function GuidanceFooterView({
  thenStep,
  signal,
  camera,
  speedLimit = null,
  american = false,
  closing,
  variant,
}: {
  thenStep: Step | null
  signal: ReturnType<typeof useUpcomingTrafficLight>
  camera: ReturnType<typeof useUpcomingSpeedCamera>
  speedLimit?: SpeedLimitSnapshot | null
  american?: boolean
  closing: boolean
  variant: 'widget' | 'banner'
}) {
  const text = useText()
  const snapshot = useMemo(
    () =>
      thenStep !== null || signal !== null || camera !== null || speedLimit !== null
        ? { thenStep, signal, camera, speedLimit }
        : null,
    [thenStep, signal, camera, speedLimit],
  )
  const kept = useKept(snapshot)
  const active = snapshot ?? kept
  const open = !closing && snapshot !== null

  return (
    <div className={`guidance-footer-slot guidance-then-slot${open ? ' open' : ''}`}>
      <div className="guidance-footer-clip guidance-then-clip">
        <div className="guidance-footer">
          {active?.thenStep && (
            <div className="guidance-then">
              <span>{text.then}</span>
              <ManeuverGlyph step={active.thenStep} size={variant === 'widget' ? 22 : 24} />
            </div>
          )}
          {(active?.signal || active?.camera || active?.speedLimit) && (
            <div className="guidance-alerts">
              {active?.signal && <TrafficLightPillView signal={active.signal} compact={variant === 'widget'} />}
              {active?.speedLimit && (
                <SpeedLimitPillView
                  limit={active.speedLimit}
                  label={text.speedLimitAhead}
                  american={american}
                  compact={variant === 'widget'}
                />
              )}
              {active?.camera && (
                <SpeedCameraPillView camera={active.camera} label={text.speedCamera} compact={variant === 'widget'} />
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  )
}

function StepLines({ shown, size, text }: { shown: ShownStep; size: number; text: Strings }) {
  const isNow = shown.distance === text.now
  return (
    <>
      <div className="guidance-glyph-well" data-now={isNow || undefined}>
        <ManeuverGlyph step={shown.step} size={size} />
      </div>
      <div className="guidance-copy">
        <div className="guidance-distance" data-now={isNow || undefined}>
          {shown.distance}
        </div>
        <div className="guidance-instruction">{instructionFor(shown.step, text)}</div>
      </div>
    </>
  )
}
