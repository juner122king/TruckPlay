import { memo } from 'react'
import {
  type ClusterState,
  computeShiftHint,
  formatArrivalClock,
  formatDistance,
  formatDuration,
  formatGearLabel,
  isZhLang,
  speedUnit,
  speedValue,
} from '../state/clusterStore'
import { SpeedLimitSign } from './DialGauge'
import { GearBadge } from './GearBadge'

interface Props {
  state: ClusterState
  variant?: 'inline' | 'floating'
  showEta?: boolean
}

export const DriveRail = memo(function DriveRail({ state, variant = 'inline', showEta = false }: Props) {
  const { telemetry: t, settings, truck, engine, nav, mph, isAts, language } = state
  const zh = isZhLang(language)
  const spd = speedValue(t.speed, mph)
  const gear = formatGearLabel(t)
  const gearText = `${gear.mode}${gear.number}`
  const shiftHint = computeShiftHint(t, engine, truck?.id)
  const arrivalClock = formatArrivalClock(t.gameTime, t.multiplayerTimeOffset, t.navigationTime)
  const hasRoute = t.navigationDistance > 50 || t.navigationTime > 0

  return (
    <div className={`cl-drive-rail ${variant === 'floating' ? 'cl-drive-rail-floating' : ''}`}>
      <div className="cl-rail-speed">{spd}</div>
      <div className="cl-rail-unit">{speedUnit(mph)}</div>

      <div className="cl-rail-meta">
        <GearBadge label={gearText} shiftHint={shiftHint} visible={settings.showGear} />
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

      {showEta && (
        <div className="cl-rail-eta">
          {hasRoute ? (
            <>
              {arrivalClock && (
                <span className="cl-rail-eta-arrival">
                  {arrivalClock} {zh ? '到达' : 'ETA'}
                </span>
              )}
              <span>
                {t.navigationTime > 0 ? `${formatDuration(t.navigationTime)} · ` : ''}
                {formatDistance(t.navigationDistance, mph)}
              </span>
            </>
          ) : (
            <span>{zh ? '自由巡航' : 'Free Roam'}</span>
          )}
        </div>
      )}
    </div>
  )
})
