import { useEffect, useMemo, useState } from 'react'
import { roadSpeed } from '../../shared/format'
import { useLive } from '../state/store'
import { useText } from '../state/text'
import {
  createSpeedLimitBaseline,
  resolveStableSpeedLimit,
  type SpeedLimitBaselineState,
  type SpeedLimitSnapshot,
  upcomingNavSpeedLimitFor,
  upcomingSpeedLimitFor,
} from './upcomingSpeedLimit'

export type UpcomingSpeedLimitMode = 'default' | 'nav'

function sameSnapshot(a: SpeedLimitSnapshot | null, b: SpeedLimitSnapshot | null): boolean {
  if (a === b) return true
  if (!a || !b) return false
  return (
    a.key === b.key &&
    a.limit === b.limit &&
    a.direction === b.direction &&
    a.distanceText === b.distanceText &&
    a.overspeed === b.overspeed &&
    a.urgent === b.urgent &&
    a.stage === b.stage &&
    a.remainingRatio === b.remainingRatio
  )
}

function computeSnapshot(
  enabled: boolean,
  mode: UpcomingSpeedLimitMode,
  decimal: string,
  state: ReturnType<typeof useLive.getState>,
  baselineState: SpeedLimitBaselineState,
  prevKey: string | null,
  prevTargetLimit: number | null,
  nowMs: number,
): SpeedLimitSnapshot | null {
  if (!enabled || !state.route?.speedLimits?.length || !state.telemetry) {
    resolveStableSpeedLimit(baselineState, null, 0, null, nowMs)
    return null
  }
  const rawLimit = roadSpeed(state.telemetry.navigationSpeedLimit, state.mph)
  const baseline = resolveStableSpeedLimit(baselineState, state.route.id, rawLimit, prevTargetLimit, nowMs)
  if (mode === 'nav') {
    return upcomingNavSpeedLimitFor(state.route, state.routeNext, state.telemetry, state.mph, prevKey, baseline)
  }
  return upcomingSpeedLimitFor(state.route, state.routeNext, state.telemetry, decimal, state.mph, prevKey, baseline)
}

/**
 * Quantized hook returning the active upcoming speed limit pill state with hysteresis.
 * - `'default'`: legacy Dashboard guidance card behavior (drops & increases, game-scaled distance).
 * - `'nav'`: full-screen navigation HUD behavior (drops only, speed-gated, cascaded, countdown progress).
 */
export function useUpcomingSpeedLimit(
  enabled = true,
  mode: UpcomingSpeedLimitMode = 'default',
): {
  snapshot: SpeedLimitSnapshot | null
  american: boolean
} {
  const { decimal } = useText()
  const american = useLive((state) => (state.game ?? state.truckersmpGame) === 'ats')

  const [snapshot, setSnapshot] = useState<SpeedLimitSnapshot | null>(() => {
    const state = useLive.getState()
    if (!enabled || !state.route?.speedLimits?.length || !state.telemetry) return null
    const rawLimit = roadSpeed(state.telemetry.navigationSpeedLimit, state.mph)
    if (mode === 'nav') {
      return upcomingNavSpeedLimitFor(state.route, state.routeNext, state.telemetry, state.mph, null, rawLimit)
    }
    return upcomingSpeedLimitFor(state.route, state.routeNext, state.telemetry, decimal, state.mph, null, rawLimit)
  })

  useEffect(() => {
    const baselineState = createSpeedLimitBaseline()
    let prevKey: string | null = null
    let prevTargetLimit: number | null = null
    let cancelled = false

    const sync = (state: ReturnType<typeof useLive.getState>) => {
      const next = computeSnapshot(enabled, mode, decimal, state, baselineState, prevKey, prevTargetLimit, Date.now())
      prevKey = next?.key ?? null
      prevTargetLimit = next?.limit ?? null
      setSnapshot((cur) => (sameSnapshot(cur, next) ? cur : next))
    }

    queueMicrotask(() => {
      if (!cancelled) sync(useLive.getState())
    })

    const unsub = useLive.subscribe((state, prev) => {
      if (
        state.route === prev.route &&
        state.routeNext === prev.routeNext &&
        state.telemetry === prev.telemetry &&
        state.mph === prev.mph
      ) {
        return
      }
      sync(state)
    })

    return () => {
      cancelled = true
      unsub()
    }
  }, [enabled, mode, decimal])

  return useMemo(() => ({ snapshot, american }), [snapshot, american])
}
