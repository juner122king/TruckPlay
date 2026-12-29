import { useRef } from 'react'
import { formatGameTime } from '../../../shared/format'
import { cabClock } from '../../../shared/host'
import { useMapData } from '../../maps/mapData'
import { useClockStyle } from '../../state/hooks'
import { go, useLive } from '../../state/store'
import { useText } from '../../state/text'
import { nearestCity } from '../destination'
import { isNight, nextChange, roads, weatherView } from '../weather'
import { WeatherGlyph } from '../WeatherGlyph'

/** Minimum truck movement (metres) before re-scanning map city labels for the weather widget. */
const WEATHER_CITY_MOVE_SQ = 500 * 500

/**
 * Dashboard Weather & Road Surface card:
 * Shows nearest city, current/turning weather + symbol, road surface wetness/trend, and next weather
 * change time. Tapping opens the full Weather app.
 */
export function WeatherCard() {
  const text = useText()
  const clockStyle = useClockStyle()
  const labels = useMapData()?.labels
  const weather = useLive((state) => state.weather)
  const cabTime = useLive((state) => (state.telemetry ? cabClock(state.telemetry, state.clockShift) : 0))
  const night = isNight(cabTime)

  const cachedCity = useRef<{
    labels: typeof labels
    x: number
    z: number
    place: ReturnType<typeof nearestCity>
  } | null>(null)

  const place = useLive((state) => {
    const t = state.telemetry
    if (!t || !labels) return null
    const prev = cachedCity.current
    if (prev && prev.labels === labels) {
      const dx = t.x - prev.x
      const dz = t.z - prev.z
      if (dx * dx + dz * dz < WEATHER_CITY_MOVE_SQ) return prev.place
    }
    const found = nearestCity([t.x, t.z], labels)
    cachedCity.current = { labels, x: t.x, z: t.z, place: found }
    return found
  })

  if (!weather) return null

  const view = weatherView(weather, night ? 0 : 720, place, text)
  const rain = weather.now === 'rain' || weather.coming === 'rain'
  const roadInfo = typeof weather.wetness === 'number' ? roads(weather.wetness, rain) : null
  const upcoming = nextChange(cabTime, weather.changeIn)
  const upcomingText = upcoming ? text.dashboard.weatherChange(formatGameTime(upcoming.at, clockStyle)) : null

  const roadLabel = roadInfo
    ? roadInfo.trend
      ? `${text.weatherApp.roadStates[roadInfo.state]} · ${text.weatherApp.roadTrends[roadInfo.trend]}`
      : text.weatherApp.roadStates[roadInfo.state]
    : null

  return (
    <article
      className={`widget glass dash-card weather symbol-${view.symbol}`}
      aria-label={[view.place, view.condition, roadLabel].filter(Boolean).join(', ')}
    >
      <button
        type="button"
        className="dash-card-btn weather-btn"
        onClick={() => go({ type: 'openApp', app: 'weather' })}
      >
        <div className="weather-text">
          {view.place && <div className="place">{view.place}</div>}
          <div className="condition">{view.condition}</div>
          {(roadLabel || upcomingText) && (
            <div className="weather-meta">
              {roadLabel && <span className={`weather-road state-${roadInfo?.state ?? 'dry'}`}>{roadLabel}</span>}
              {upcomingText && <span className="weather-next">{upcomingText}</span>}
            </div>
          )}
        </div>
        <WeatherGlyph symbol={view.symbol} size={74} />
      </button>
    </article>
  )
}
