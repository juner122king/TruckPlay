import type { ClusterState } from '../state/clusterStore'
import { showCheckEngineWarning, showOilPressureWarning } from '../state/clusterStore'

interface Props {
  state: ClusterState
}

export function WarningStrip({ state }: Props) {
  const { telemetry: t, settings, profile, engineStartedAt, nowMs } = state
  const showBlinkers =
    settings.indicatorsMode === 'on' || (settings.indicatorsMode === 'auto' && !profile.physicalBlinkers)
  const leftBlink = showBlinkers && (t.leftBlinker || Boolean(t.hazardWarning))
  const rightBlink = showBlinkers && (t.rightBlinker || Boolean(t.hazardWarning))

  if (!settings.showWarnings && !leftBlink && !rightBlink) {
    return <div className="cl-warning-strip" />
  }

  const oilWarn = showOilPressureWarning(t, engineStartedAt, nowMs)
  const checkEngine = showCheckEngineWarning(t)
  const airWarn = Boolean(t.brakeAirPressureWarning || t.brakeAirPressureEmergency)
  const fuelWarn = Boolean(t.fuelWarning || (t.fuelCapacity && t.fuelCapacity > 0 && t.fuel / t.fuelCapacity < 0.14))
  const adblueWarn = Boolean(t.adblueWarning)
  const waterWarn = Boolean(t.waterTemperatureWarning)
  const battWarn = Boolean(t.batteryVoltageWarning)
  const retarderActive = (t.retarderLevel ?? 0) > 0

  return (
    <div className="cl-warning-strip">
      <div className={`cl-blinker ${leftBlink ? 'cl-blinker-on' : ''}`} aria-label="Left indicator">
        ◀
      </div>

      {settings.showWarnings && (
        <div className="cl-lamps">
          {t.parkingBrake && <span className="cl-lamp cl-lamp-red">P</span>}
          {t.highBeam ? (
            <span className="cl-lamp cl-lamp-blue">HIGH</span>
          ) : t.lowBeam ? (
            <span className="cl-lamp cl-lamp-green">LOW</span>
          ) : t.lightParking ? (
            <span className="cl-lamp cl-lamp-green">POS</span>
          ) : null}
          {retarderActive && <span className="cl-lamp cl-lamp-amber">RET {t.retarderLevel}</span>}
          {t.motorBrake && <span className="cl-lamp cl-lamp-amber">ENG BRK</span>}
          {t.differentialLock && <span className="cl-lamp cl-lamp-amber">DIFF</span>}
          {t.liftAxleIndicator && <span className="cl-lamp cl-lamp-amber">AXLE</span>}
          {t.trailerLiftAxleIndicator && <span className="cl-lamp cl-lamp-amber">TRL AXLE</span>}
          {t.lightBeacon && <span className="cl-lamp cl-lamp-amber">BEACON</span>}
          {t.wipers && <span className="cl-lamp cl-lamp-cyan">WIPER</span>}
          {airWarn && <span className="cl-lamp cl-lamp-red">AIR</span>}
          {oilWarn && <span className="cl-lamp cl-lamp-red">OIL</span>}
          {waterWarn && <span className="cl-lamp cl-lamp-red">TEMP</span>}
          {battWarn && <span className="cl-lamp cl-lamp-red">BATT</span>}
          {checkEngine && <span className="cl-lamp cl-lamp-amber">CHECK</span>}
          {fuelWarn && <span className="cl-lamp cl-lamp-amber">FUEL</span>}
          {adblueWarn && <span className="cl-lamp cl-lamp-amber">ADBLUE</span>}
        </div>
      )}

      <div className={`cl-blinker ${rightBlink ? 'cl-blinker-on' : ''}`} aria-label="Right indicator">
        ▶
      </div>
    </div>
  )
}
