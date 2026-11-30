import { ClusterManeuverGlyph } from '../components/ClusterGlyphs'
import { DialGauge, SpeedLimitSign } from '../components/DialGauge'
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

export function MapDialsView({ state, preview = false }: Props) {
  const { telemetry: t, settings, nav, mph, isAts, language } = state
  const zh = isZhLang(language)
  const spd = speedValue(t.speed, mph)
  const maxSpd = mph ? 90 : 140
  const cruiseSpd = t.cruiseControlSpeed > 0.5 ? speedValue(t.cruiseControlSpeed, mph) : null
  const gear = formatGearLabel(t)

  return (
    <div className="cl-mapdials-layout">
      <div className="cl-mapdials-left">
        <DialGauge
          value={spd}
          max={maxSpd}
          label={speedUnit(mph)}
          accent={settings.accentColor}
          style={settings.gaugeStyle}
          targetValue={cruiseSpd}
          badge={settings.showGear ? `${gear.mode}${gear.number}` : null}
          majorTicks={mph ? 9 : 7}
        />
      </div>

      <div className="cl-mapdials-right">
        <ClusterMiniMap state={state} preview={preview} />
        <div className="cl-mapdials-fade" aria-hidden="true" />

        <div className="cl-mapdials-overlay">
          {nav?.active && (
            <ClusterManeuverGlyph
              turn={nav.turn}
              roundaboutExit={nav.roundaboutExit}
              className="cl-mapdials-maneuver"
            />
          )}
          <div className="cl-mapdials-info">
            <div className="cl-mapdials-road">
              {nav?.roadName ??
                (t.navigationDistance > 50 ? (zh ? '导航进行中' : 'Navigating') : zh ? '自由巡航' : 'Free Roam')}
            </div>
            <div className="cl-mapdials-eta">
              {t.navigationDistance > 50
                ? `${formatDistance(t.navigationDistance, mph)} · ${formatDuration(t.navigationTime)}`
                : `${Math.round(t.engineRpm)} RPM`}
            </div>
          </div>
          {settings.showSpeedLimit && (
            <SpeedLimitSign
              limitMs={t.navigationSpeedLimit}
              nextLimitMs={nav?.nextSpeedLimit}
              mph={mph}
              isAts={isAts}
              currentSpeedMs={t.speed}
            />
          )}
        </div>
      </div>
    </div>
  )
}
