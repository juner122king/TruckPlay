import { AssistCanvas } from '../assist/AssistCanvas'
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

interface Props {
  state: ClusterState
  preview?: boolean
}

export function AssistView({ state, preview = false }: Props) {
  const { telemetry: t, settings, nav, mph, isAts, language } = state
  const zh = isZhLang(language)
  const spd = speedValue(t.speed, mph)
  const gear = formatGearLabel(t)
  const cruise = t.cruiseControlSpeed > 0.5 ? speedValue(t.cruiseControlSpeed, mph) : null

  return (
    <div className="cl-assist-view">
      <AssistCanvas state={state} preview={preview} />

      {/* Top-left clean Tesla-style floating speed + gear + speed limit HUD */}
      <div className="cl-assist-hud-left">
        <div className="cl-assist-speed-row">
          <span className="cl-assist-speed">{spd}</span>
          <div className="cl-assist-speed-meta">
            <span>{speedUnit(mph)}</span>
            {settings.showGear && (
              <strong style={{ color: settings.accentColor }}>
                {gear.mode}
                {gear.number}
              </strong>
            )}
          </div>
        </div>
        <div className="cl-assist-badges">
          {settings.showSpeedLimit && (
            <SpeedLimitSign
              limitMs={t.navigationSpeedLimit}
              nextLimitMs={nav?.nextSpeedLimit}
              mph={mph}
              isAts={isAts}
              currentSpeedMs={t.speed}
            />
          )}
          {cruise && <span className="cl-bar-pill cl-bar-cruise">ACC {cruise}</span>}
        </div>
      </div>

      {/* Top-right compact floating turn guidance pill */}
      {(nav?.active || t.navigationDistance > 50) && (
        <div className="cl-assist-hud-right">
          <div className="cl-assist-nav-dist">
            {nav?.distanceToTurn != null
              ? formatDistance(nav.distanceToTurn, mph)
              : formatDistance(t.navigationDistance, mph)}
          </div>
          <div className="cl-assist-nav-road">{nav?.roadName ?? (zh ? '按路线行驶' : 'Follow Route')}</div>
          {t.navigationTime > 0 && (
            <div className="cl-assist-nav-eta">
              {formatDistance(t.navigationDistance, mph)} · {formatDuration(t.navigationTime)}
            </div>
          )}
        </div>
      )}
    </div>
  )
}
