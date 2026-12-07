import { useEffect, useRef } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { useLive } from '../state/store'
import { useText } from '../state/text'
import { type SpeedLimitSnapshot, upcomingSpeedLimitFor } from './upcomingSpeedLimit'

/** Quantized hook returning the active upcoming speed limit pill state (drops and increases) with hysteresis. */
export function useUpcomingSpeedLimit(enabled = true): {
  snapshot: SpeedLimitSnapshot | null
  american: boolean
} {
  const { decimal } = useText()
  const prevKeyRef = useRef<string | null>(null)

  const result = useLive(
    useShallow((state) => {
      const american = (state.game ?? state.truckersmpGame) === 'ats'
      if (!enabled || !state.route?.speedLimits?.length) {
        return { snapshot: null, american }
      }
      const snapshot = upcomingSpeedLimitFor(
        state.route,
        state.routeNext,
        state.telemetry,
        decimal,
        state.mph,
        prevKeyRef.current,
      )
      return { snapshot, american }
    }),
  )

  useEffect(() => {
    prevKeyRef.current = result.snapshot?.key ?? null
  }, [result.snapshot?.key])

  return result
}
