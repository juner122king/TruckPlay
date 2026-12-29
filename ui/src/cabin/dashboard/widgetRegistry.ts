import type { ComponentType } from 'react'
import type { DashboardWidget } from '../state/dashboardLayout'
import { DestinationCard } from './widgets/DestinationCard'
import { NowPlayingCard } from './widgets/NowPlayingCard'
import { QuickStopsCard } from './widgets/QuickStopsCard'
import { VehicleCard } from './widgets/VehicleCard'
import { WeatherCard } from './widgets/WeatherCard'

export interface DashboardWidgetProps {
  onNotify?: (message: string) => void
}

/** Declarative widget registry mapping each configurable `DashboardWidget` ID to its card component. */
export const WIDGET_REGISTRY: Record<DashboardWidget, ComponentType<DashboardWidgetProps>> = {
  nowPlaying: NowPlayingCard,
  destination: DestinationCard,
  vehicle: VehicleCard,
  weather: WeatherCard,
  quickStops: QuickStopsCard,
}
