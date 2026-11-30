import type { ClusterState } from '../state/clusterStore'
import { showCheckEngineWarning, showOilPressureWarning } from '../state/clusterStore'
import {
  AdBlueGlyph,
  AirPressureGlyph,
  BatteryGlyph,
  BeaconGlyph,
  CheckEngineGlyph,
  CoolantTempGlyph,
  DiffLockGlyph,
  EngineBrakeGlyph,
  FuelPumpGlyph,
  HighBeamGlyph,
  LiftAxleGlyph,
  LowBeamGlyph,
  OilCanGlyph,
  ParkingBrakeGlyph,
  PosLightGlyph,
  RetarderGlyph,
  TurnSignalGlyph,
  WiperGlyph,
} from './ClusterGlyphs'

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
        <TurnSignalGlyph dir="left" className="cl-blinker-svg" />
      </div>

      {settings.showWarnings && (
        <div className="cl-lamps" role="status" aria-label="Vehicle indicators">
          {t.parkingBrake && (
            <span className="cl-lamp cl-lamp-red" title="Parking Brake">
              <ParkingBrakeGlyph className="cl-lamp-svg" />
            </span>
          )}
          {t.highBeam ? (
            <span className="cl-lamp cl-lamp-blue" title="High Beam">
              <HighBeamGlyph className="cl-lamp-svg" />
            </span>
          ) : t.lowBeam ? (
            <span className="cl-lamp cl-lamp-green" title="Low Beam">
              <LowBeamGlyph className="cl-lamp-svg" />
            </span>
          ) : t.lightParking ? (
            <span className="cl-lamp cl-lamp-green" title="Position Lights">
              <PosLightGlyph className="cl-lamp-svg" />
            </span>
          ) : null}
          {retarderActive && (
            <span className="cl-lamp cl-lamp-amber" title={`Retarder ${t.retarderLevel}`}>
              <RetarderGlyph className="cl-lamp-svg" />
              <span className="cl-lamp-num">{t.retarderLevel}</span>
            </span>
          )}
          {t.motorBrake && (
            <span className="cl-lamp cl-lamp-amber" title="Engine Brake">
              <EngineBrakeGlyph className="cl-lamp-svg" />
            </span>
          )}
          {t.differentialLock && (
            <span className="cl-lamp cl-lamp-amber" title="Differential Lock">
              <DiffLockGlyph className="cl-lamp-svg" />
            </span>
          )}
          {t.liftAxleIndicator && (
            <span className="cl-lamp cl-lamp-amber" title="Lift Axle">
              <LiftAxleGlyph className="cl-lamp-svg" />
            </span>
          )}
          {t.trailerLiftAxleIndicator && (
            <span className="cl-lamp cl-lamp-amber" title="Trailer Lift Axle">
              <LiftAxleGlyph className="cl-lamp-svg" />
              <span className="cl-lamp-num">T</span>
            </span>
          )}
          {t.lightBeacon && (
            <span className="cl-lamp cl-lamp-amber" title="Warning Beacon">
              <BeaconGlyph className="cl-lamp-svg" />
            </span>
          )}
          {t.wipers && (
            <span className="cl-lamp cl-lamp-cyan" title="Wipers">
              <WiperGlyph className="cl-lamp-svg" />
            </span>
          )}
          {airWarn && (
            <span className="cl-lamp cl-lamp-red" title="Low Air Pressure">
              <AirPressureGlyph className="cl-lamp-svg" />
            </span>
          )}
          {oilWarn && (
            <span className="cl-lamp cl-lamp-red" title="Oil Pressure">
              <OilCanGlyph className="cl-lamp-svg" />
            </span>
          )}
          {waterWarn && (
            <span className="cl-lamp cl-lamp-red" title="Coolant Temperature">
              <CoolantTempGlyph className="cl-lamp-svg" />
            </span>
          )}
          {battWarn && (
            <span className="cl-lamp cl-lamp-red" title="Battery Voltage">
              <BatteryGlyph className="cl-lamp-svg" />
            </span>
          )}
          {checkEngine && (
            <span className="cl-lamp cl-lamp-amber" title="Check Engine">
              <CheckEngineGlyph className="cl-lamp-svg" />
            </span>
          )}
          {fuelWarn && (
            <span className="cl-lamp cl-lamp-amber" title="Low Fuel">
              <FuelPumpGlyph className="cl-lamp-svg" />
            </span>
          )}
          {adblueWarn && (
            <span className="cl-lamp cl-lamp-amber" title="Low AdBlue">
              <AdBlueGlyph className="cl-lamp-svg" />
            </span>
          )}
        </div>
      )}

      <div className={`cl-blinker ${rightBlink ? 'cl-blinker-on' : ''}`} aria-label="Right indicator">
        <TurnSignalGlyph dir="right" className="cl-blinker-svg" />
      </div>
    </div>
  )
}
