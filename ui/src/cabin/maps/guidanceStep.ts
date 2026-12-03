import { useEffect, useMemo, useState } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { formatTripDistance } from '../../shared/format'
import { useLive } from '../state/store'
import { type Strings, useText } from '../state/text'
import { type Maneuver, NOW_WITHIN, type Step } from './guidance'
import { guidanceFor } from './guidanceDistance'

/** A step as the store can compare it: the maneuver itself, an intermediate stop tag, or `'arrive'`. */
type StepRef = Maneuver | 'arrive' | `stop:${number}:${number}`

function refOf(step: Step | null): StepRef | null {
  if (!step) return null
  if (step.kind === 'arrive') return 'arrive'
  if (step.kind === 'stop') return `stop:${step.node}:${step.number}`
  return step.maneuver
}

function stepOf(ref: StepRef): Step {
  if (ref === 'arrive') return { kind: 'arrive' }
  if (typeof ref === 'string') {
    const [, node, number] = ref.split(':')
    return { kind: 'stop', node: Number(node), number: Number(number) }
  }
  return { kind: 'turn', maneuver: ref }
}

/** The route's next step as shown: what, how far (already worded), and what follows right after. */
export function useGuidance(): { step: Step | null; distance: string; then: Step | null } {
  const text = useText()
  const { step, distance, then } = useLive(
    useShallow((state) => {
      const guidance = guidanceFor(state)
      if (!guidance) return { step: null, distance: '', then: null }
      const distance =
        guidance.distance < NOW_WITHIN ? text.now : formatTripDistance(guidance.distance, text.decimal, state.mph)
      return { step: refOf(guidance.step), distance, then: refOf(guidance.then) }
    }),
  )
  return useMemo(() => ({ step: step && stepOf(step), distance, then: then && stepOf(then) }), [step, distance, then])
}

/** What a step says: "Turn right", "At the roundabout, take the second exit", or waypoint arrival. */
export function instructionFor(step: Step, text: Strings, stopTitle?: string | null): string {
  if (step.kind === 'arrive') return text.arrive
  if (step.kind === 'stop') {
    return stopTitle ? text.nav.arriveStopNamed(step.number, stopTitle) : text.nav.arriveStop(step.number)
  }
  const { turn, exit } = step.maneuver
  return turn === 'roundabout' ? text.roundabout(exit ?? 1) : text.turns[turn]
}

/** Splits `"11 km"` / `"850 m"` into numeric value + unit so the main card renders large tabular numerals. */
export function splitDistanceText(distance: string): { value: string; unit: string } {
  const trimmed = distance.trim()
  const match = /^([0-9.,]+)\s+(.+)$/.exec(trimmed)
  if (!match) return { value: trimmed, unit: '' }
  return { value: match[1], unit: match[2] }
}

const STEP_CHANGE_MS = 560
const CLOSE_MS = 320

/** A step as shown: what, how far, and the step after it. */
export interface ShownStep {
  key: string
  step: Step
  distance: string
  then: Step | null
}

export function keyOf(step: Step): string {
  if (step.kind === 'arrive') return 'arrive'
  if (step.kind === 'stop') return `stop:${step.node}:${step.number}`
  return `${step.maneuver.node}:${step.maneuver.turn}`
}

/**
 * The steps on show as the route goes on: the current one (its distance live), the one it replaced while
 * that slides away, and whether the card is closing.
 */
export function useStepChange(current: ShownStep | null): {
  shown: ShownStep | null
  leaving: ShownStep | null
  closing: boolean
} {
  const [shown, setShown] = useState(current)
  const [leaving, setLeaving] = useState<ShownStep | null>(null)
  if (current && current !== shown) {
    if (shown && shown.key !== current.key) setLeaving(shown)
    setShown(current)
  }
  const closing = current === null && shown !== null
  useEffect(() => {
    if (!leaving) return
    const timer = setTimeout(() => setLeaving(null), STEP_CHANGE_MS)
    return () => clearTimeout(timer)
  }, [leaving])
  useEffect(() => {
    if (!closing) return
    const timer = setTimeout(() => {
      setShown(null)
      setLeaving(null)
    }, CLOSE_MS)
    return () => clearTimeout(timer)
  }, [closing])
  return { shown, leaving, closing }
}
