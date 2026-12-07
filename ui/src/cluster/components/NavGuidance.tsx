import { memo } from 'react'
import { type ClusterState, formatArrivalClock, formatDistance, formatDuration, isZhLang } from '../state/clusterStore'
import { ClusterLaneArrow, ClusterManeuverGlyph } from './ClusterGlyphs'

interface Props {
  state: ClusterState
  variant: 'banner' | 'floating' | 'center' | 'overlay'
  avoidOverlap?: boolean
  fallbackStandby?: boolean
}

export const NavGuidance = memo(function NavGuidance({
  state,
  variant,
  avoidOverlap = false,
  fallbackStandby = false,
}: Props) {
  const { telemetry: t, nav, mph, language } = state
  const zh = isZhLang(language)
  const hasNav = Boolean(nav?.active || t.navigationDistance > 50)
  const arrivalClock = formatArrivalClock(t.gameTime, t.multiplayerTimeOffset, t.navigationTime)
  const lanes = nav?.lanes ?? []

  if (!hasNav) {
    if (variant === 'overlay') {
      return (
        <div className="cl-mapdials-overlay">
          <div className="cl-mapdials-info">
            <div className="cl-mapdials-road">{zh ? '自由巡航' : 'Free Roam'}</div>
            <div className="cl-mapdials-eta">{Math.round(t.engineRpm)} RPM</div>
          </div>
        </div>
      )
    }
    if (!fallbackStandby) return null
    return (
      <div className="cl-center-focus">
        <div className="cl-center-kicker">{zh ? '巡航待命' : 'READY'}</div>
        <div className="cl-center-sub">{zh ? '未设置导航路线' : 'No active route'}</div>
      </div>
    )
  }

  const turnDist =
    nav?.distanceToTurn != null ? formatDistance(nav.distanceToTurn, mph) : formatDistance(t.navigationDistance, mph)
  const roadName = nav?.roadName ?? (zh ? '沿路线行驶' : 'Continue on route')
  const avoidClass = avoidOverlap ? 'cl-nav-avoid' : ''

  const etaRow =
    t.navigationTime > 0 || t.navigationDistance > 50 ? (
      <div className="cl-nav-eta-line">
        {arrivalClock && (
          <>
            <strong className="cl-eta-arrival">
              {arrivalClock} {zh ? '到达' : 'ETA'}
            </strong>
            <span className="cl-eta-dot" aria-hidden="true">
              ·
            </span>
          </>
        )}
        {t.navigationTime > 0 && (
          <>
            <span>{formatDuration(t.navigationTime)}</span>
            <span className="cl-eta-dot" aria-hidden="true">
              ·
            </span>
          </>
        )}
        <span>{formatDistance(t.navigationDistance, mph)}</span>
      </div>
    ) : null

  const lanesEl =
    lanes.length > 0 ? (
      <div className="cl-map-lanes">
        {lanes.map((lane, i) => (
          <span key={i} className={`cl-lane-chip ${lane.recommended ? 'cl-lane-rec' : ''}`}>
            <ClusterLaneArrow directions={lane.directions} className="cl-lane-svg" />
          </span>
        ))}
      </div>
    ) : null

  if (variant === 'banner') {
    return (
      <div className={`cl-nav-banner ${avoidClass}`}>
        <ClusterManeuverGlyph turn={nav?.turn} roundaboutExit={nav?.roundaboutExit} className="cl-nav-svg" />
        <div className="cl-nav-copy">
          <div className="cl-nav-dist">{turnDist}</div>
          <div className="cl-nav-road">{roadName}</div>
        </div>
        {lanesEl}
      </div>
    )
  }

  if (variant === 'floating') {
    return (
      <div className={`cl-nav-floating ${avoidClass}`}>
        <div className="cl-nav-floating-primary">
          <ClusterManeuverGlyph turn={nav?.turn} roundaboutExit={nav?.roundaboutExit} className="cl-nav-svg" />
          <span className="cl-nav-dist">{turnDist}</span>
        </div>
        <div className="cl-nav-road">{roadName}</div>
        {etaRow}
        {lanesEl}
      </div>
    )
  }

  if (variant === 'overlay') {
    return (
      <div className="cl-mapdials-overlay">
        <ClusterManeuverGlyph turn={nav?.turn} roundaboutExit={nav?.roundaboutExit} className="cl-mapdials-maneuver" />
        <div className="cl-mapdials-info">
          <div className="cl-mapdials-road">
            {turnDist} · {roadName}
          </div>
          {etaRow && <div className="cl-mapdials-eta">{etaRow}</div>}
        </div>
        {lanesEl}
      </div>
    )
  }

  return (
    <div className="cl-center-focus">
      <ClusterManeuverGlyph turn={nav?.turn} roundaboutExit={nav?.roundaboutExit} className="cl-center-maneuver" />
      <div className="cl-center-nav-dist">{turnDist}</div>
      <div className="cl-center-sub">{roadName}</div>
      {etaRow}
      {lanesEl}
    </div>
  )
})
