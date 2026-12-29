import { useState } from 'react'
import { formatTripDistance } from '../../../shared/format'
import { effectiveNavigationDistance } from '../../maps/guidanceDistance'
import { useMapScale } from '../../maps/mapData'
import { nameOf, usePlaces } from '../../maps/places'
import { addNearestStop, type QuickStopCategory } from '../../maps/quickStop'
import { useLive } from '../../state/store'
import { useText } from '../../state/text'

const QUICK_CATEGORIES: readonly QuickStopCategory[] = ['fuel', 'rest', 'service']

/**
 * Dashboard Quick Stops card:
 * One-tap Fuel / Rest / Service buttons that route directly to the nearest matching stop along the active
 * route (or nearby when free-driving) via `addNearestStop` and show confirmation feedback on the map.
 */
export function QuickStopsCard({ onNotify }: { onNotify?: (message: string) => void }) {
  const text = useText()
  const places = usePlaces()
  const scale = useMapScale()
  const hasRoute = useLive((state) => state.route !== null && effectiveNavigationDistance(state) > 0)
  const [busy, setBusy] = useState<QuickStopCategory | null>(null)

  const title = hasRoute ? text.destinations.quickStops.alongTitle : text.destinations.quickStops.nearbyTitle

  const handleStop = async (category: QuickStopCategory) => {
    if (busy) return
    setBusy(category)
    try {
      const live = useLive.getState()
      const result = await addNearestStop(places, category, {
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
      setBusy(null)
    }
  }

  return (
    <article className="widget glass dash-card quick-stops" aria-label={title}>
      <div className="dash-card-head">
        <span className="dash-card-title">{title}</span>
      </div>
      <div className="qs-actions">
        {QUICK_CATEGORIES.map((category) => (
          <button
            key={category}
            type="button"
            className={`qs-btn pitstop-${category}${busy === category ? ' busy' : ''}`}
            disabled={busy !== null || !places}
            onClick={() => void handleStop(category)}
          >
            <span className="qs-icon" aria-hidden="true">
              <QuickStopGlyph category={category} />
            </span>
            <span className="qs-label">
              {busy === category ? text.destinations.quickStops.searching : text.destinations.quickStops[category]}
            </span>
          </button>
        ))}
      </div>
    </article>
  )
}

function QuickStopGlyph({ category }: { category: QuickStopCategory }) {
  switch (category) {
    case 'fuel':
      return (
        <svg viewBox="0 0 24 24">
          <path d="M5 20V6.5A2.5 2.5 0 0 1 7.5 4h5A2.5 2.5 0 0 1 15 6.5V20M3.5 20h13" />
          <path d="M7.5 8h5v4h-5z" />
          <path d="M15 9.5h1.5a2 2 0 0 1 2 2v4a1.5 1.5 0 0 0 3 0v-5l-2.5-2.5" />
        </svg>
      )
    case 'rest':
      return (
        <svg viewBox="0 0 24 24">
          <path d="M4 18V7.5M4 14h16v4M4 12.5h5.5a2.5 2.5 0 0 1 2.5 2.5v-1h8v-1.5a3 3 0 0 0-3-3h-5.5" />
          <circle cx="8" cy="9.5" r="1.6" />
        </svg>
      )
    case 'service':
      return (
        <svg viewBox="0 0 24 24">
          <path d="M14.7 6.3a4.5 4.5 0 0 0-5.8 5.8l-4.6 4.6a1.6 1.6 0 0 0 2.3 2.3l4.6-4.6a4.5 4.5 0 0 0 5.8-5.8l-2.3 2.3-2.3-2.3 2.3-2.3Z" />
        </svg>
      )
  }
}
