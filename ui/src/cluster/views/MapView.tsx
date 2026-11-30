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

      {/* Top floating turn-by-turn guidance card */}
      {nav?.active && (
        <div className="cl-map-turn-banner">
          <div className="cl-map-turn-dist">
            {nav.distanceToTurn != null ? formatDistance(nav.distanceToTurn, mph) : formatDistance(t.navigationDistance, mph)}
          </div>
          <div className="cl-map-turn-road">{nav.roadName ?? (zh ? '沿导航路线行驶' : 'Continue on route')}</div>
          {nav.lanes.length > 0 && (
            <div className="cl-map-lanes">
              {nav.lanes.map((lane, i) => (
                <span key={i} className={`cl-lane-chip ${lane.recommended ? 'cl-lane-rec' : ''}`}>
                  {lane.directions.includes('left') ? '↰' : lane.directions.includes('right') ? '↱' : '↑'}
                </span>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Bottom translucent glass driving HUD */}
      <div className="cl-map-glass-hud">
        <div className="cl-map-hud-speed">
          <strong>{spd}</strong>
          <span>{speedUnit(mph)}</span>
        </div>
        {settings.showGear && (
          <span className="cl-center-pill">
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
        <div className="cl-map-hud-eta">
          <span>{t.navigationDistance > 50 ? formatDistance(t.navigationDistance, mph) : zh ? '无路线' : 'No Route'}</span>
          {t.navigationTime > 0 && <strong>{formatDuration(t.navigationTime)}</strong>}
        </div>
      </div>
    </div>
  )
}
