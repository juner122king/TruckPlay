import { memo } from 'react'
import { resolveEffectiveAccent } from '../clusterMeta'
import { CruiseGlyph } from '../components/ClusterGlyphs'
import { SpeedLimitSign } from '../components/DialGauge'
import { GearBadge } from '../components/GearBadge'
import {
  type ClusterState,
  computeRpmScale,
  computeShiftHint,
  formatArrivalClock,
  formatDistance,
  formatDuration,
  formatGearLabel,
  formatRoadGrade,
  isZhLang,
  speedUnit,
  speedValue,
} from '../state/clusterStore'

interface Props {
  state: ClusterState
}

const SPEED_TICKS = Array.from({ length: 21 }, (_, i) => i)

export const BarsView = memo(function BarsView({ state }: Props) {
  const { telemetry: t, settings, profile, truck, engine, nav, mph, isAts, language } = state
  const zh = isZhLang(language)
  const spd = speedValue(t.speed, mph)
  const maxSpd = mph ? 90 : 140
  const spdPct = Math.min(100, (spd / maxSpd) * 100)

  const rpm = computeRpmScale(t, engine, truck?.id)
  const rpmMajors = rpm.majorTicks
  const rpmTickCount = rpmMajors * 4 + 1
  const rpmRatio = Math.min(1, Math.max(0, t.engineRpm / rpm.maxRpm))
  const rpmPct = rpmRatio * 100

  const evPower = Math.round(((t.effectiveThrottle ?? 0) - (t.effectiveBrake ?? 0) * 0.65) * 420)
  const evPct = Math.min(100, (Math.abs(evPower) / 450) * 100)
  const evRegen = profile.electric && evPower < 0

  const gear = formatGearLabel(t)
  const gearText = `${gear.mode}${gear.number}`
  const shift = computeShiftHint(t, engine, truck?.id)
  const cruise = t.cruiseControlSpeed > 0.5 ? speedValue(t.cruiseControlSpeed, mph) : null
  const cruisePct = cruise != null ? Math.min(100, (cruise / maxSpd) * 100) : null
  const rightPct = profile.electric ? evPct : rpmPct
  const isRed = !profile.electric && rpmRatio >= rpm.redlineStart
  const arrivalClock = formatArrivalClock(t.gameTime, t.multiplayerTimeOffset, t.navigationTime)
  const effectiveAccent = resolveEffectiveAccent(settings, truck)
  const grade = formatRoadGrade(state.roadGradePct ?? 0)

  return (
    <div className="cl-bars-layout">
      {/* Left frameless linear speed scale (target dot without duplicated speed readout) */}
      <div className="cl-bar-wing">
        <div className="cl-bar-wing-head">
          <span className="cl-bar-kicker">{zh ? '车速标尺' : 'SPEED'}</span>
          <span className="cl-bar-kicker">{speedUnit(mph)}</span>
        </div>

        <div className="cl-linear-scale">
          <div className="cl-linear-track">
            <div
              className="cl-linear-fill"
              style={{
                transform: `scaleX(${(spdPct / 100).toFixed(4)})`,
                background: `linear-gradient(90deg, color-mix(in oklab, ${effectiveAccent} 35%, transparent), ${effectiveAccent})`,
              }}
            />
            {cruisePct !== null && (
              <span className="cl-linear-marker" style={{ left: `${cruisePct}%` }} aria-hidden="true" />
            )}
          </div>
          <div className="cl-linear-ruler" aria-hidden="true">
            {SPEED_TICKS.map((idx) => (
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
          {cruise !== null ? (
            <span className="cl-bar-cruise-inline">
              <CruiseGlyph className="cl-bar-svg" />
              {zh ? '巡航目标已设' : 'Cruise Target Set'}
            </span>
          ) : (
            <span className="cl-bar-foot-muted">{zh ? '定速巡航待命' : 'Cruise Standby'}</span>
          )}
        </div>
      </div>

      {/* Center typographic speed hero with SpeedLimit above and neutral GearBadge below */}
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
        <div className="cl-bars-meta-row">
          <GearBadge label={gearText} shiftHint={shift} visible={settings.showGear} />
          {grade && (
            <span className={`cl-grade-chip cl-grade-${grade.dir}`}>
              {grade.dir === 'up' ? '↗' : '↘'} {grade.label}
            </span>
          )}
        </div>
        {(t.navigationDistance > 50 || t.navigationTime > 0) && (
          <div className="cl-bars-eta">
            <span className="cl-nav-eta-line">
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
            </span>
          </div>
        )}
      </div>

      {/* Right frameless linear RPM / EV Power scale */}
      <div className="cl-bar-wing">
        <div className="cl-bar-wing-head">
          <span className="cl-bar-kicker">
            {profile.electric
              ? evRegen
                ? zh
                  ? '能量回收'
                  : 'REGEN'
                : zh
                  ? '电驱输出'
                  : 'POWER'
              : zh
                ? '发动机转速 · ×100'
                : 'RPM ×100'}
          </span>
          <div className="cl-bar-readout">
            <strong>{profile.electric ? evPower : Math.round(t.engineRpm)}</strong>
            <span>{profile.electric ? 'kW' : 'RPM'}</span>
          </div>
        </div>

        <div className="cl-linear-scale">
          <div className="cl-linear-track">
            {!profile.electric && (
              <span
                className="cl-linear-eco"
                style={{
                  left: `${(rpm.ecoBand[0] * 100).toFixed(2)}%`,
                  width: `${((rpm.ecoBand[1] - rpm.ecoBand[0]) * 100).toFixed(2)}%`,
                }}
                aria-hidden="true"
              />
            )}
            {!profile.electric && (
              <span
                className="cl-linear-redzone"
                style={{ left: `${(rpm.redlineStart * 100).toFixed(2)}%` }}
                aria-hidden="true"
              />
            )}
            <div
              className="cl-linear-fill"
              style={{
                transform: `scaleX(${(rightPct / 100).toFixed(4)})`,
                background: isRed
                  ? 'linear-gradient(90deg, rgba(255,159,10,0.6), var(--cl-red))'
                  : profile.electric
                    ? 'linear-gradient(90deg, rgba(48,209,88,0.35), var(--cl-green))'
                    : `linear-gradient(90deg, color-mix(in oklab, ${effectiveAccent} 35%, transparent), ${effectiveAccent})`,
              }}
            />
          </div>
          <div className="cl-linear-ruler" aria-hidden="true">
            {profile.electric
              ? SPEED_TICKS.map((idx) => (
                  <i key={idx} className={idx % 5 === 0 ? 'cl-ruler-major' : 'cl-ruler-minor'} />
                ))
              : Array.from({ length: rpmTickCount }, (_, idx) => {
                  const isRedTick = idx / (rpmTickCount - 1) >= rpm.redlineStart
                  return (
                    <i
                      key={idx}
                      className={`${idx % 4 === 0 ? 'cl-ruler-major' : 'cl-ruler-minor'} ${isRedTick ? 'cl-ruler-red' : ''}`}
                    />
                  )
                })}
          </div>
          <div className="cl-linear-labels">
            {profile.electric ? (
              <>
                <span>0</span>
                <span>110</span>
                <span>225</span>
                <span>340</span>
                <span>450</span>
              </>
            ) : (
              Array.from({ length: rpmMajors + 1 }, (_, i) => {
                const frac = i / rpmMajors
                const isRedLabel = frac >= rpm.redlineStart
                const label = Math.round((i * rpm.tickStep) / 100)
                return (
                  <span key={label} className={isRedLabel ? 'cl-label-red' : undefined}>
                    {label}
                  </span>
                )
              })
            )}
          </div>
        </div>

        <div className="cl-bar-wing-foot">
          {profile.electric ? (
            <span className="cl-bar-foot-muted">
              {evRegen ? (zh ? '制动能量回充中' : 'Regenerative Braking') : zh ? '电驱动力输出' : 'Electric Drive'}
            </span>
          ) : (
            <span className="cl-bar-foot-muted">
              {zh ? '油门响应 ' : 'Throttle '}
              <strong>{Math.round((t.effectiveThrottle ?? 0) * 100)}%</strong>
            </span>
          )}
        </div>
      </div>
    </div>
  )
})
