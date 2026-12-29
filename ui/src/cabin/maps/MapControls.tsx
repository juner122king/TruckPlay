import { type ReactNode, useEffect, useRef, useState } from 'react'
import type { DashboardWidgetSide } from '../state/dashboardLayout'
import { useText } from '../state/text'
import { recentreOrResetLiveMap, useMapBrowsing, zoomLiveMap } from './liveMap'
import { MapScaleBar } from './MapScaleBar'

/**
 * Streamlined bottom-right corner controls for the standalone Maps app:
 * - Dynamic Recenter / Return button appears when browsing away from the truck, in route overview,
 *   or (as a compact auto-zoom reset button) while a manual zoom offset is active.
 * - Bottom row pairs the live map scale bar with a compact vertical `+/-` zoom capsule.
 */
export function MapControls() {
  const browsing = useMapBrowsing((state) => state.browsing)
  const overview = useMapBrowsing((state) => state.routeOverview)
  const customZoom = useMapBrowsing((state) => state.customZoom)
  const text = useText()
  return (
    <MapControlsView
      browsing={browsing}
      overview={overview}
      customZoom={customZoom}
      labels={text}
      scaleBar={<MapScaleBar />}
      onRecentre={recentreOrResetLiveMap}
      onZoom={zoomLiveMap}
    />
  )
}

export function MapControlsView({
  browsing,
  overview,
  customZoom = false,
  labels,
  scaleBar,
  onRecentre,
  onZoom,
}: {
  browsing: boolean
  overview: boolean
  customZoom?: boolean
  labels: {
    recentre: string
    returnToNavigation: string
    resetZoom?: string
    zoomIn: string
    zoomOut: string
  }
  scaleBar?: ReactNode
  onRecentre?: () => void
  onZoom?: (direction: 1 | -1) => void
}) {
  const isResetOnly = !browsing && !overview && customZoom
  const showRecentre = browsing || overview || customZoom
  const recentreLabel = overview
    ? labels.returnToNavigation
    : isResetOnly
      ? (labels.resetZoom ?? labels.recentre)
      : labels.recentre
  return (
    <div className="map-controls map-right-dock">
      {showRecentre && (
        <button
          type="button"
          className={`map-control map-recentre-pill glass${isResetOnly ? ' custom-zoom' : ''}`}
          data-action={isResetOnly ? 'reset-zoom' : 'recenter'}
          aria-label={recentreLabel}
          onClick={onRecentre}
        >
          {isResetOnly ? (
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d="M20 12a8 8 0 1 1-2.34-5.66" />
              <path d="M20 4.5v4.5h-4.5" />
              <circle className="map-recentre-core" cx="12" cy="12" r="2.2" />
            </svg>
          ) : (
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <circle cx="12" cy="12" r="6.5" />
              <path d="M12 2.5v3M12 18.5v3M2.5 12h3M18.5 12h3" />
              <circle className="map-recentre-core" cx="12" cy="12" r="2.5" />
            </svg>
          )}
        </button>
      )}
      <div className="map-right-dock-row">
        {scaleBar}
        <div className="map-zoom-compact glass" role="group" aria-label={`${labels.zoomIn} / ${labels.zoomOut}`}>
          <MapZoomButtons zoomInLabel={labels.zoomIn} zoomOutLabel={labels.zoomOut} onZoom={onZoom} />
        </div>
      </div>
    </div>
  )
}

/** How long the Dashboard's map controls stay bright after the player last used the map, ms. */
const DASHBOARD_IDLE_MS = 15_000

/**
 * The Dashboard map's integrated bottom-right glass capsule:
 * combines the manual widget-panel collapse/expand toggle with the live map zoom pair.
 * Fades out after 15 s idle (keeping a subtle accessible toggle when widgets are collapsed).
 */
export function DashboardMapControls({
  hasMapData = true,
  canToggleWidgets = false,
  widgetsCollapsed = false,
  widgetSide = 'right',
  onToggleWidgets,
}: {
  hasMapData?: boolean
  canToggleWidgets?: boolean
  widgetsCollapsed?: boolean
  widgetSide?: DashboardWidgetSide
  onToggleWidgets?: () => void
}) {
  const text = useText()
  const controls = useRef<HTMLDivElement>(null)
  const [shown, setShown] = useState(true)

  useEffect(() => {
    const tile = controls.current?.closest('.map-tile')
    if (!tile) return
    let timer = setTimeout(() => setShown(false), DASHBOARD_IDLE_MS)
    const used = () => {
      clearTimeout(timer)
      setShown(true)
      timer = setTimeout(() => setShown(false), DASHBOARD_IDLE_MS)
    }
    const events = ['pointermove', 'pointerdown', 'wheel'] as const
    for (const event of events) tile.addEventListener(event, used, { passive: true })
    return () => {
      clearTimeout(timer)
      for (const event of events) tile.removeEventListener(event, used)
    }
  }, [])

  if (!hasMapData && !canToggleWidgets) return null

  const classes = ['map-controls', 'dashboard-zoom']
  if (!shown) classes.push(widgetsCollapsed ? 'dimmed' : 'faded')

  const toggleLabel = widgetsCollapsed ? text.dashboard.expandWidgets : text.dashboard.collapseWidgets

  return (
    <div ref={controls} className={classes.join(' ')}>
      <div className="map-zoom glass dashboard-control-capsule">
        {canToggleWidgets && onToggleWidgets && (
          <>
            <button
              type="button"
              className={`map-control dashboard-panel-toggle${widgetsCollapsed ? ' is-collapsed' : ''}`}
              data-control="toggle-widgets"
              aria-label={toggleLabel}
              aria-pressed={widgetsCollapsed}
              title={toggleLabel}
              onClick={onToggleWidgets}
            >
              <PanelToggleGlyph side={widgetSide} collapsed={widgetsCollapsed} />
            </button>
            {hasMapData && <span className="map-zoom-divider" aria-hidden />}
          </>
        )}
        {hasMapData && <MapZoomButtons zoomInLabel={text.zoomIn} zoomOutLabel={text.zoomOut} />}
      </div>
    </div>
  )
}

function PanelToggleGlyph({ side, collapsed }: { side: DashboardWidgetSide; collapsed: boolean }) {
  // Points inward to expand widgets, or outward to collapse them.
  const pointRight = side === 'right' ? !collapsed : collapsed
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <rect x="3.5" y="4.5" width="17" height="15" rx="3.2" />
      {side === 'right' ? <path d="M14.5 4.5v15" /> : <path d="M9.5 4.5v15" />}
      {pointRight ? <path d="m7.5 9.5 2.5 2.5-2.5 2.5" /> : <path d="m16.5 9.5-2.5 2.5 2.5 2.5" />}
    </svg>
  )
}

/** Zoom in and out a step, shared by the compact navigation capsule and the Dashboard's standalone glass pair. */
function MapZoomButtons({
  zoomInLabel,
  zoomOutLabel,
  onZoom = zoomLiveMap,
}: {
  zoomInLabel: string
  zoomOutLabel: string
  onZoom?: (direction: 1 | -1) => void
}) {
  return (
    <>
      <button
        type="button"
        className="map-control"
        data-control="zoom-in"
        aria-label={zoomInLabel}
        onClick={() => onZoom(1)}
      >
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="M12 5v14M5 12h14" />
        </svg>
      </button>
      <span className="map-zoom-divider" aria-hidden />
      <button
        type="button"
        className="map-control"
        data-control="zoom-out"
        aria-label={zoomOutLabel}
        onClick={() => onZoom(-1)}
      >
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="M5 12h14" />
        </svg>
      </button>
    </>
  )
}
