import { useEffect, useMemo, useRef } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { roadSpeed } from '../../shared/format'
import { useLive } from '../state/store'
import { useText } from '../state/text'
import {
  createSpeedLimitBaseline,
  resolveStableSpeedLimit,
  type SpeedLimitSnapshot,
  upcomingSpeedLimitFor,
} from './upcomingSpeedLimit'

/** Quantized hook returning the active upcoming speed limit pill state (drops and increases) with hysteresis. */
export function useUpcomingSpeedLimit(enabled = true): {
  snapshot: SpeedLimitSnapshot | null
  american: boolean
} {
  const { decimal } = useText()
  const prevKeyRef = useRef<string | null>(null)
  const prevTargetLimitRef = useRef<number | null>(null)
  const baselineRef = useRef(createSpeedLimitBaseline())

  const { american, route, routeNext, telemetry, mph } = useLive(
    useShallow((state) => ({
      american: (state.game ?? state.truckersmpGame) === 'ats',
      route: enabled ? state.route : null,
      routeNext: enabled ? state.routeNext : 0,
      telemetry: enabled ? state.telemetry : null,
      mph: state.mph,
    })),
  )

  const snapshot = useMemo(() => {
    if (!enabled || !route?.speedLimits?.length || !telemetry) {
      return null
    }
    const rawLimit = roadSpeed(telemetry.navigationSpeedLimit, mph)
    const baseline = resolveStableSpeedLimit(
      baselineRef.current,
      route.id,
      rawLimit,
      prevTargetLimitRef.current,
      Date.now(),
    )
    return upcomingSpeedLimitFor(route, routeNext, telemetry, decimal, mph, prevKeyRef.current, baseline)
  }, [enabled, route, routeNext, telemetry, decimal, mph])

  useEffect(() => {
    if (!enabled || !route?.speedLimits?.length || !telemetry) {
      resolveStableSpeedLimit(baselineRef.current, null, 0, null, Date.now())
    }
    prevKeyRef.current = snapshot?.key ?? null
    prevTargetLimitRef.current = snapshot?.limit ?? null
  }, [enabled, route, telemetry, snapshot?.key, snapshot?.limit])

  return useMemo(() => ({ snapshot, american }), [snapshot, american])
}
