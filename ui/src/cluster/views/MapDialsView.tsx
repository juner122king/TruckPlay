import { DialGauge, SpeedLimitSign } from '../components/DialGauge'
import { NavGuidance } from '../components/NavGuidance'
import { type ClusterState, computeShiftHint, formatGearLabel, speedUnit, speedValue } from '../state/clusterStore'
import { ClusterMiniMap } from './ClusterMiniMap'

interface Props {
  state: ClusterState
  preview?: boolean
  sweepProgress?: number | null
}

export function MapDialsView({ state, preview = false, sweepProgress = null }: Props) {
  const { telemetry: t, settings, truck, engine, nav, mph, isAts } = state
  const spd = speedValue(t.speed, mph)
  const maxSpd = mph ? 90 : 140
  const cruiseSpd = t.cruiseControlSpeed > 0.5 ? speedValue(t.cruiseControlSpeed, mph) : null
  const gear = formatGearLabel(t)
  const gearText = `${gear.mode}${gear.number}`
  const shiftHint = computeShiftHint(t, engine, truck?.id)

  const speedLimitSlot = settings.showSpeedLimit ? (
    <SpeedLimitSign
      limitMs={t.navigationSpeedLimit}
      nextLimitMs={nav?.nextSpeedLimit}
      mph={mph}
      isAts={isAts}
      currentSpeedMs={t.speed}
    />
  ) : null

  return (
    <div className="cl-mapdials-layout">
      <div className="cl-mapdials-left">
        <DialGauge
          value={spd}
          max={maxSpd}
          label={speedUnit(mph)}
          accent={settings.accentColor}
          style={settings.gaugeStyle}
          sweepProgress={sweepProgress}
          targetValue={cruiseSpd}
          badge={settings.showGear ? gearText : null}
          shiftHint={shiftHint}
          bottomSlot={speedLimitSlot}
          majorTicks={mph ? 9 : 7}
        />
      </div>

      <div className="cl-mapdials-right">
        <ClusterMiniMap state={state} preview={preview} />
        <div className="cl-mapdials-fade" aria-hidden="true" />
        <NavGuidance state={state} variant="overlay" />
      </div>
    </div>
  )
}
