import { SpeedLimitSign } from '../components/DialGauge'
import {
  type ClusterState,
  computeShiftHint,
  formatDistance,
  formatDuration,
  formatGearLabel,
  isZhLang,
  speedUnit,
  speedValue,
} from '../state/clusterStore'

interface Props {
  state: ClusterState
}

export function BarsView({ state }: Props) {
  const { telemetry: t, settings, profile, nav, mph, isAts, language } = state
  const zh = isZhLang(language)
  const spd = speedValue(t.speed, mph)
  const maxSpd = mph ? 90 : 140
  const spdPct = Math.min(100, (spd / maxSpd) * 100)
  const rpmLimit = t.rpmLimit && t.rpmLimit > 800 ? t.rpmLimit : 2500
  const rpmPct = Math.min(100, (t.engineRpm / rpmLimit) * 100)
  const gear = formatGearLabel(t)
  const shift = computeShiftHint(t)
  const cruise = t.cruiseControlSpeed > 0.5 ? speedValue(t.cruiseControlSpeed, mph) : null

  return (
    <div className="cl-bars-layout">
      {/* Left horizontal/angled speed bar */}
      <div className="cl-bar-panel">
        <div className="cl-bar-panel-head">
          <span>{zh ? '车速' : 'SPEED'}</span>
          <strong>
            {spd} {speedUnit(mph)}
          </strong>
        </div>
        <div className="cl-linear-track">
          <div
            className="cl-linear-fill"
            style={{ width: `${spdPct}%`, background: `linear-gradient(90deg, ${settings.accentColor}66, ${settings.accentColor})` }}
          />
        </div>
        <div className="cl-linear-ticks">
          <span>0</span>
          <span>{Math.round(maxSpd * 0.5)}</span>
          <span>{maxSpd}</span>
        </div>
        {cruise && <div className="cl-bar-subbadge cl-bar-cruise">CC {cruise}</div>}
      </div>

      {/* Large center speed + gear focal column */}
      <div className="cl-bars-center">
        {settings.showSpeedLimit && (
          <SpeedLimitSign
            limitMs={t.navigationSpeedLimit}
            nextLimitMs={nav?.nextSpeedLimit}
            mph={mph}
            isAts={isAts}
            currentSpeedMs={t.speed}
          />
        )}
        <div className="cl-bars-speed-num">{spd}</div>
        <div className="cl-bars-unit">{speedUnit(mph)}</div>
        {settings.showGear && (
          <div className="cl-bars-gear-row">
            <span className="cl-bars-gear" style={{ borderColor: settings.accentColor }}>
              {gear.mode}
              {gear.number}
            </span>
            {shift && <span className={`cl-shift-hint cl-shift-${shift}`}>{shift === 'up' ? '▲' : '▼'}</span>}
          </div>
        )}
        {t.navigationDistance > 50 && (
          <div className="cl-bars-eta">
            {formatDistance(t.navigationDistance, mph)} · {formatDuration(t.navigationTime)}
          </div>
        )}
      </div>

      {/* Right RPM / EV Power bar */}
      <div className="cl-bar-panel">
        <div className="cl-bar-panel-head">
          <span>{profile.electric ? (zh ? '电驱功率' : 'POWER') : zh ? '转速' : 'RPM'}</span>
          <strong>{profile.electric ? `${Math.round((t.effectiveThrottle ?? 0) * 420)} kW` : Math.round(t.engineRpm)}</strong>
        </div>
        <div className="cl-linear-track">
          <div
            className="cl-linear-fill"
            style={{
              width: `${profile.electric ? Math.round((t.effectiveThrottle ?? 0) * 100) : rpmPct}%`,
              background:
                rpmPct >= 80
                  ? 'linear-gradient(90deg, #f97316, #ef4444)'
                  : `linear-gradient(90deg, ${settings.accentColor}66, ${settings.accentColor})`,
            }}
          />
        </div>
        <div className="cl-linear-ticks">
          <span>0</span>
          <span>{profile.electric ? '225' : (rpmLimit / 2000).toFixed(1) + 'k'}</span>
          <span>{profile.electric ? '450' : (rpmLimit / 1000).toFixed(1) + 'k'}</span>
        </div>
        <div className="cl-bar-subbadge">
          {zh ? '油门' : 'THR'} {Math.round((t.effectiveThrottle ?? 0) * 100)}%
        </div>
      </div>
    </div>
  )
}
