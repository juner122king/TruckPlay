import { CruiseGlyph } from '../components/ClusterGlyphs'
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

const SCALE_TICKS = Array.from({ length: 21 }, (_, i) => i)

export function BarsView({ state }: Props) {
  const { telemetry: t, settings, profile, nav, mph, isAts, language } = state
  const zh = isZhLang(language)
  const spd = speedValue(t.speed, mph)
  const maxSpd = mph ? 90 : 140
  const spdPct = Math.min(100, (spd / maxSpd) * 100)
  const rpmLimit = t.rpmLimit && t.rpmLimit > 800 ? t.rpmLimit : 2500
  const rpmPct = Math.min(100, (t.engineRpm / rpmLimit) * 100)
  const evPct = Math.round((t.effectiveThrottle ?? 0) * 100)
  const gear = formatGearLabel(t)
  const shift = computeShiftHint(t)
  const cruise = t.cruiseControlSpeed > 0.5 ? speedValue(t.cruiseControlSpeed, mph) : null
  const cruisePct = cruise != null ? Math.min(100, (cruise / maxSpd) * 100) : null
  const rightPct = profile.electric ? evPct : rpmPct
  const isRed = !profile.electric && rpmPct >= 80

  return (
    <div className="cl-bars-layout">
      {/* Left frameless linear speed instrument */}
      <div className="cl-bar-wing">
        <div className="cl-bar-wing-head">
          <span className="cl-bar-kicker">{zh ? '车速' : 'SPEED'}</span>
          <div className="cl-bar-readout">
            <strong>{spd}</strong>
            <span>{speedUnit(mph)}</span>
          </div>
        </div>

        <div className="cl-linear-scale">
          <div className="cl-linear-track">
            <div
              className="cl-linear-fill"
              style={{
                transform: `scaleX(${(spdPct / 100).toFixed(4)})`,
                background: `linear-gradient(90deg, color-mix(in oklab, ${settings.accentColor} 35%, transparent), ${settings.accentColor})`,
              }}
            />
            {cruisePct !== null && (
              <span className="cl-linear-marker" style={{ left: `${cruisePct}%` }} aria-hidden="true" />
            )}
          </div>
          <div className="cl-linear-ruler" aria-hidden="true">
            {SCALE_TICKS.map((idx) => (
              <i key={idx} className={idx % 5 === 0 ? 'cl-ruler-major' : 'cl-ruler-minor'} />
            ))}
          </div>
          <div className="cl-linear-labels">
            <span>0</span>
            <span>{Math.round(maxSpd * 0.25)}</span>
            <span>{Math.round(maxSpd * 0.5)}</span>
            <span>{Math.round(maxSpd * 0.75)}</span>
            <span>{maxSpd}</span>
          </div>
        </div>

        <div className="cl-bar-wing-foot">
          {cruise ? (
            <span className="cl-bar-cruise-inline">
              <CruiseGlyph className="cl-bar-svg" />
              CC {cruise} {speedUnit(mph)}
            </span>
          ) : (
            <span className="cl-bar-foot-muted">{zh ? '定速巡航待命' : 'Cruise Standby'}</span>
          )}
        </div>
      </div>

      {/* Center CarPlay Ultra typographic speed focal */}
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
            <span className="cl-bars-gear">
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

      {/* Right frameless linear RPM / EV Power instrument */}
      <div className="cl-bar-wing">
        <div className="cl-bar-wing-head">
          <span className="cl-bar-kicker">
            {profile.electric ? (zh ? '电驱输出' : 'POWER') : zh ? '发动机转速' : 'RPM'}
          </span>
          <div className="cl-bar-readout">
            <strong>{profile.electric ? Math.round((t.effectiveThrottle ?? 0) * 420) : Math.round(t.engineRpm)}</strong>
            <span>{profile.electric ? 'kW' : 'RPM'}</span>
          </div>
        </div>

        <div className="cl-linear-scale">
          <div className="cl-linear-track">
            {!profile.electric && <span className="cl-linear-eco" aria-hidden="true" />}
            {!profile.electric && <span className="cl-linear-redzone" aria-hidden="true" />}
            <div
              className="cl-linear-fill"
              style={{
                transform: `scaleX(${(rightPct / 100).toFixed(4)})`,
                background: isRed
                  ? 'linear-gradient(90deg, rgba(255,159,10,0.6), #FF453A)'
                  : profile.electric
                    ? 'linear-gradient(90deg, rgba(48,209,88,0.35), #30D158)'
                    : `linear-gradient(90deg, color-mix(in oklab, ${settings.accentColor} 35%, transparent), ${settings.accentColor})`,
              }}
            />
          </div>
          <div className="cl-linear-ruler" aria-hidden="true">
            {SCALE_TICKS.map((idx) => (
              <i
                key={idx}
                className={`${idx % 5 === 0 ? 'cl-ruler-major' : 'cl-ruler-minor'} ${!profile.electric && idx >= 16 ? 'cl-ruler-red' : ''}`}
              />
            ))}
          </div>
          <div className="cl-linear-labels">
            <span>0</span>
            <span>{profile.electric ? '110' : ((rpmLimit * 0.25) / 1000).toFixed(1)}</span>
            <span>{profile.electric ? '225' : ((rpmLimit * 0.5) / 1000).toFixed(1)}</span>
            <span>{profile.electric ? '340' : ((rpmLimit * 0.75) / 1000).toFixed(1)}</span>
            <span className={!profile.electric ? 'cl-label-red' : undefined}>
              {profile.electric ? '450' : `${(rpmLimit / 1000).toFixed(1)}k`}
            </span>
          </div>
        </div>

        <div className="cl-bar-wing-foot">
          <span className="cl-bar-foot-muted">
            {zh ? '油门开度' : 'Throttle'} <strong>{evPct}%</strong>
          </span>
        </div>
      </div>
    </div>
  )
}
