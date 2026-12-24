import { lazy, memo, Suspense, useMemo } from 'react'
import { resolveEffectiveAccent } from '../clusterMeta'
import { ClusterManeuverGlyph, MusicNoteGlyph } from '../components/ClusterGlyphs'
import { DialGauge, SpeedLimitSign } from '../components/DialGauge'
import { GearBadge } from '../components/GearBadge'
import { NavGuidance } from '../components/NavGuidance'
import {
  type ClusterState,
  computeRpmScale,
  computeShiftHint,
  formatArrivalClock,
  formatDistance,
  formatDuration,
  formatFuelConsumption,
  formatGearLabel,
  isOverspeed,
  isZhLang,
  speedUnit,
  speedValue,
} from '../state/clusterStore'
const ClusterMiniMap = lazy(() => import('./ClusterMiniMap').then((m) => ({ default: m.ClusterMiniMap })))

interface Props {
  state: ClusterState
  preview?: boolean
  sweepProgress?: number | null
}

const formatRpmHundred = (v: number): string => String(Math.round(v / 100))

export const DialsView = memo(function DialsView({ state, preview = false, sweepProgress = null }: Props) {
  const { telemetry: t, settings, profile, truck, engine, nav, media, job, trip, mph, isAts, language } = state
  const zh = isZhLang(language)
  const spd = speedValue(t.speed, mph)
  const maxSpd = mph ? 90 : 140
  const rpm = computeRpmScale(t, engine, truck?.id)
  const gear = formatGearLabel(t)
  const gearText = `${gear.mode}${gear.number}`
  const shiftHint = computeShiftHint(t, engine, truck?.id)
  const cruiseSpd = t.cruiseControlSpeed > 0.5 ? speedValue(t.cruiseControlSpeed, mph) : null
  const arrivalClock = formatArrivalClock(t.gameTime, t.multiplayerTimeOffset, t.navigationTime)

  const overLimit = isOverspeed(t.speed, t.navigationSpeedLimit, mph)
  const nextSpeedLimit = nav?.nextSpeedLimit
  const speedLimitSlot = useMemo(
    () =>
      settings.showSpeedLimit ? (
        <SpeedLimitSign
          limitMs={t.navigationSpeedLimit}
          nextLimitMs={nextSpeedLimit}
          mph={mph}
          isAts={isAts}
          currentSpeedMs={overLimit ? t.navigationSpeedLimit + 10 : 0}
        />
      ) : null,
    [settings.showSpeedLimit, t.navigationSpeedLimit, nextSpeedLimit, mph, isAts, overLimit],
  )

  const renderCenter = () => {
    switch (settings.centerContent) {
      case 'speed':
        return (
          <div className="cl-center-focus">
            <div className="cl-center-hero">{spd}</div>
            <div className="cl-center-unit">{speedUnit(mph)}</div>
            <GearBadge label={gearText} visible={settings.showGear} />
          </div>
        )
      case 'gear':
        return (
          <div className="cl-center-focus">
            <div className="cl-center-kicker">{zh ? '当前档位' : 'GEAR'}</div>
            <div className="cl-center-hero">{gearText}</div>
            <div className="cl-center-sub">{Math.round(t.engineRpm)} RPM</div>
          </div>
        )
      case 'map':
        return (
          <div className="cl-center-map-wrap">
            <Suspense fallback={null}>
              <ClusterMiniMap state={state} preview={preview} compact />
            </Suspense>
            {nav?.active && nav.distanceToTurn != null && (
              <div className="cl-center-map-badge">
                <ClusterManeuverGlyph
                  turn={nav.turn}
                  roundaboutExit={nav.roundaboutExit}
                  className="cl-inline-maneuver"
                />
                <span>{formatDistance(nav.distanceToTurn, mph)}</span>
              </div>
            )}
          </div>
        )
      case 'music':
        return (
          <div className="cl-center-focus">
            <div className="cl-center-kicker cl-kicker-icon">
              <MusicNoteGlyph className="cl-kicker-svg" />
              <span>{media?.source ?? (zh ? '媒体播放' : 'MEDIA')}</span>
            </div>
            <div className="cl-center-title">{media?.title ?? (zh ? '未在播放' : 'Not Playing')}</div>
            <div className="cl-center-sub">{media?.artist ?? '—'}</div>
          </div>
        )
      case 'trip': {
        const avgConsL100 =
          trip.distanceKm > 0.5 ? (trip.fuelUsedL / trip.distanceKm) * 100 : (t.fuelAvgConsumption ?? 0) * 100
        const fuelFmt = formatFuelConsumption(avgConsL100, mph)
        return (
          <div className="cl-center-focus cl-center-ledger">
            <div className="cl-center-kicker">{zh ? '本次行程' : 'TRIP'}</div>
            <div className="cl-center-kv">
              <span>{zh ? '里程' : 'Dist'}</span>
              <strong>
                {mph ? `${(trip.distanceKm * 0.621371).toFixed(1)} mi` : `${trip.distanceKm.toFixed(1)} km`}
              </strong>
            </div>
            {!profile.electric && (
              <div className="cl-center-kv">
                <span>{zh ? '能耗' : 'Avg'}</span>
                <strong>
                  {fuelFmt.value} {fuelFmt.unit}
                </strong>
              </div>
            )}
            <div className="cl-center-kv">
              <span>{zh ? '用时' : 'Time'}</span>
              <strong>{formatDuration(trip.elapsedSeconds)}</strong>
            </div>
          </div>
        )
      }
      case 'job':
        return (
          <div className="cl-center-focus">
            <div className="cl-center-kicker">{zh ? '当前任务' : 'ACTIVE JOB'}</div>
            {job?.active ? (
              <>
                <div className="cl-center-title">{job.cargo}</div>
                <div className="cl-center-sub">{job.destinationCity}</div>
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
                  <span>{formatDistance(t.navigationDistance, mph)}</span>
                </div>
              </>
            ) : (
              <div className="cl-center-sub">{zh ? '自由驾驶模式' : 'Free Roam'}</div>
            )}
          </div>
        )
      case 'navigation':
      default:
        return <NavGuidance state={state} variant="center" fallbackStandby />
    }
  }

  const evPower = Math.round(((t.effectiveThrottle ?? 0) - (t.effectiveBrake ?? 0) * 0.65) * 420)
  const effectiveAccent = resolveEffectiveAccent(settings, truck)

  return (
    <div className="cl-dials-layout">
      <div className="cl-dial-col">
        <DialGauge
          value={spd}
          max={maxSpd}
          label={speedUnit(mph)}
          accent={effectiveAccent}
          style={settings.gaugeStyle}
          sweepProgress={sweepProgress}
          targetValue={cruiseSpd}
          bottomSlot={speedLimitSlot}
          majorTicks={mph ? 9 : 7}
        />
      </div>

      <div className="cl-center-col">{renderCenter()}</div>

      <div className="cl-dial-col">
        {profile.electric ? (
          <DialGauge
            value={Math.abs(evPower)}
            max={450}
            displayValue={String(evPower)}
            label="kW"
            sublabel={evPower < 0 ? (zh ? '能量回收' : 'REGEN') : zh ? '电驱输出' : 'POWER'}
            accent={effectiveAccent}
            style={settings.gaugeStyle}
            sweepProgress={sweepProgress}
            badge={settings.showGear ? gearText : null}
            majorTicks={6}
            evMode
          />
        ) : (
          <DialGauge
            value={Math.round(t.engineRpm)}
            max={rpm.maxRpm}
            label="×100 RPM"
            accent={effectiveAccent}
            style={settings.gaugeStyle}
            sweepProgress={sweepProgress}
            ecoBand={rpm.ecoBand}
            redlineStart={rpm.redlineStart}
            badge={settings.showGear ? gearText : null}
            shiftHint={shiftHint}
            majorTicks={rpm.majorTicks}
            tickFormatter={formatRpmHundred}
          />
        )}
      </div>
    </div>
  )
})
