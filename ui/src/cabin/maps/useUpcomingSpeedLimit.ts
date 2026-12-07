import { useEffect, useMemo, useRef } from 'react'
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

  const american = useLive((state) => (state.game ?? state.truckersmpGame) === 'ats')
  const snapshot = useLive(
    useShallow((state) => {
      if (!enabled || !state.route?.speedLimits?.length) return null
      return upcomingSpeedLimitFor(
        state.route,
        state.routeNext,
        state.telemetry,
        decimal,
        state.mph,
        prevKeyRef.current,
      )
    }),
  )

  useEffect(() => {
    prevKeyRef.current = snapshot?.key ?? null
  }, [snapshot?.key])

  return useMemo(() => ({ snapshot, american }), [snapshot, american])
}
