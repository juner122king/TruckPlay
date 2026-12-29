import { useMemo } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { effectiveNavigationDistance } from '../maps/guidanceDistance'
import { useMapData } from '../maps/mapData'
import { type DashboardWidget, resolveVisibleDashboardWidgets } from '../state/dashboardLayout'
import { useClockStyle } from '../state/hooks'
import { useCabin, useLive } from '../state/store'
import { useText } from '../state/text'
import { destinationView } from './destination'
import { useVehicleUrgent } from './vehicle'

/* What the Dashboard's widget column shows, for the widgets (widgets.tsx) and the Dashboard itself. */

/** The destination widget's view (`EMPTY` without one). */
export function useDestinationView() {
  const text = useText()
  const labels = useMapData()?.labels
  const clock = useClockStyle()
  return useLive(
    useShallow((state) => {
      const end = state.route?.nodes.at(-1)?.position ?? null
      const view = destinationView(
        state.job,
        end,
        state.telemetry,
        labels ?? [],
        text,
        state.clockShift,
        clock,
        state.mph,
      )
      return view ?? EMPTY
    }),
  )
}

/** No destination (one object, so the store's shallow comparison sees "still nothing"). */
export const EMPTY = { kicker: '', title: '', subtitle: null, detail: '', late: false }

/** Lightweight boolean check for whether the destination widget has anything to display (no city scan/formatting). */
export function useHasDestination(): boolean {
  return useLive(
    (state) =>
      state.job !== null ||
      Boolean(state.route && state.route.nodes.length > 0 && effectiveNavigationDistance(state) > 0),
  )
}

/** Resolves the currently visible widgets in user priority order (with optional urgent vehicle elevation). */
export function useVisibleDashboardWidgets(maxSlots: number): DashboardWidget[] {
  const enabled = useCabin((state) => state.dashboardWidgets)
  const layout = useCabin((state) => state.dashboardLayout)
  const hasDestination = useHasDestination()
  const hasTelemetry = useLive((state) => state.telemetry !== null)
  const hasWeather = useLive((state) => state.weather !== null)
  const hasMapData = Boolean(useMapData())
  const urgentVehicle = useVehicleUrgent()

  return useMemo(
    () =>
      resolveVisibleDashboardWidgets({
        order: layout.order,
        enabled,
        available: {
          nowPlaying: true,
          destination: hasDestination,
          vehicle: hasTelemetry,
          weather: hasWeather,
          quickStops: hasMapData || hasTelemetry,
        },
        urgent: {
          vehicle: urgentVehicle,
        },
        elevateAlerts: layout.elevateAlerts,
        maxSlots,
      }),
    [
      layout.order,
      layout.elevateAlerts,
      enabled,
      hasDestination,
      hasTelemetry,
      hasWeather,
      hasMapData,
      urgentVehicle,
      maxSlots,
    ],
  )
}
