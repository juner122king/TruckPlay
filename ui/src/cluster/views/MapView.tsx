import { ClusterLaneArrow, ClusterManeuverGlyph } from '../components/ClusterGlyphs'
import { SpeedLimitSign } from '../components/DialGauge'
import {
  type ClusterState,
  formatDistance,
  formatDuration,
  formatGearLabel,
  isZhLang,
  speedUnit,
  speedValue,
} from '../state/clusterStore'
import { ClusterMiniMap } from './ClusterMiniMap'

interface Props {
  state: ClusterState
  preview?: boolean
}

export function MapView({ state, preview = false }: Props) {
  const { telemetry: t, settings, nav, mph, isAts, language } = state
  const zh = isZhLang(language)
  const spd = speedValue(t.speed, mph)
  const gear = formatGearLabel(t)

  return (
    <div className="cl-map-full">
      <ClusterMiniMap state={state} preview={preview} />
      <div className="cl-map-vignette" aria-hidden="true" />

      {/* Top floating CarPlay Ultra turn-by-turn guidance capsule */}
      {nav?.active && (
        <div className="cl-map-turn-banner">
          <ClusterManeuverGlyph turn={nav.turn} roundaboutExit={nav.roundaboutExit} className="cl-map-turn-svg" />
          <div className="cl-map-turn-copy">
            <div className="cl-map-turn-dist">
              {nav.distanceToTurn != null
                ? formatDistance(nav.distanceToTurn, mph)
                : formatDistance(t.navigationDistance, mph)}
            </div>
            <div className="cl-map-turn-road">{nav.roadName ?? (zh ? '沿导航路线行驶' : 'Continue on route')}</div>
          </div>
          {nav.lanes.length > 0 && (
            <div className="cl-map-lanes">
              {nav.lanes.map((lane, i) => (
                <span key={i} className={`cl-lane-chip ${lane.recommended ? 'cl-lane-rec' : ''}`}>
                  <ClusterLaneArrow directions={lane.directions} className="cl-lane-svg" />
                </span>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Bottom minimal dark floating driving pill */}
      <div className="cl-map-hud">
        <div className="cl-map-hud-speed">
          <strong>{spd}</strong>
          <span>{speedUnit(mph)}</span>
        </div>
        {settings.showGear && (
          <span className="cl-center-chip">
            {gear.mode}
            {gear.number}
          </span>
        )}
        {settings.showSpeedLimit && (
          <SpeedLimitSign
            limitMs={t.navigationSpeedLimit}
            nextLimitMs={nav?.nextSpeedLimit}
            mph={mph}
            isAts={isAts}
            currentSpeedMs={t.speed}
          />
        )}
        <span className="cl-bar-sep" aria-hidden="true" />
        <div className="cl-map-hud-eta">
          <strong>{t.navigationTime > 0 ? formatDuration(t.navigationTime) : zh ? '自由巡航' : 'Free Roam'}</strong>
          <span>{t.navigationDistance > 50 ? formatDistance(t.navigationDistance, mph) : zh ? '无路线' : 'No Route'}</span>
        </div>
      </div>
    </div>
  )
}
