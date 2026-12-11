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

  const american = useLive((state) => (state.game ?? state.truckersmpGame) === 'ats')
  const snapshot = useLive(
    useShallow((state) => {
      if (!enabled || !state.route?.speedLimits?.length || !state.telemetry) {
        resolveStableSpeedLimit(baselineRef.current, null, 0, null, Date.now())
        return null
      }
      const rawLimit = roadSpeed(state.telemetry.navigationSpeedLimit, state.mph)
      const baseline = resolveStableSpeedLimit(
        baselineRef.current,
        state.route.id,
        rawLimit,
        prevTargetLimitRef.current,
        Date.now(),
      )
      return upcomingSpeedLimitFor(
        state.route,
        state.routeNext,
        state.telemetry,
        decimal,
        state.mph,
        prevKeyRef.current,
        baseline,
      )
    }),
  )

  useEffect(() => {
    prevKeyRef.current = snapshot?.key ?? null
    prevTargetLimitRef.current = snapshot?.limit ?? null
  }, [snapshot?.key, snapshot?.limit])

  return useMemo(() => ({ snapshot, american }), [snapshot, american])
}
