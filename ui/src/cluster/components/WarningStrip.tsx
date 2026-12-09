import { memo } from 'react'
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

function readWarningFlags(state: ClusterState) {
  const { telemetry: t, settings, profile, engineStartedAt, nowMs, oilGraceElapsed } = state
  const showBlinkers =
    settings.indicatorsMode === 'on' || (settings.indicatorsMode === 'auto' && !profile.physicalBlinkers)
  const leftBlink = showBlinkers && (t.leftBlinker || Boolean(t.hazardWarning))
  const rightBlink = showBlinkers && (t.rightBlinker || Boolean(t.hazardWarning))
  const showWarnings = settings.showWarnings

  if (!showWarnings && !leftBlink && !rightBlink) {
    return {
      empty: true,
      showWarnings: false,
      leftBlink: false,
      rightBlink: false,
      parkingBrake: false,
      beam: 0,
      retarderLevel: 0,
      motorBrake: false,
      motorBrakeLevel: 0,
      motorBrakeSteps: 0,
      differentialLock: false,
      liftAxleIndicator: false,
      trailerLiftAxleIndicator: false,
      lightBeacon: false,
      wipers: false,
      airWarn: false,
      oilWarn: false,
      waterWarn: false,
      battWarn: false,
      checkEngine: false,
      fuelWarn: false,
      adblueWarn: false,
    }
  }

  const oilWarn =
    oilGraceElapsed !== undefined
      ? Boolean(t.electricEnabled && t.engineEnabled && t.oilPressureWarning && oilGraceElapsed)
      : showOilPressureWarning(t, engineStartedAt, nowMs)
  const beam = t.highBeam ? 3 : t.lowBeam ? 2 : t.lightParking ? 1 : 0

  return {
    empty: false,
    showWarnings,
    leftBlink,
    rightBlink,
    parkingBrake: Boolean(t.parkingBrake),
    beam,
    retarderLevel: t.retarderLevel ?? 0,
    motorBrake: Boolean(t.motorBrake),
    motorBrakeLevel: t.motorBrakeLevel ?? 0,
    motorBrakeSteps: t.motorBrakeSteps ?? 0,
    differentialLock: Boolean(t.differentialLock),
    liftAxleIndicator: Boolean(t.liftAxleIndicator),
    trailerLiftAxleIndicator: Boolean(t.trailerLiftAxleIndicator),
    lightBeacon: Boolean(t.lightBeacon),
    wipers: Boolean(t.wipers),
    airWarn: Boolean(t.brakeAirPressureWarning || t.brakeAirPressureEmergency),
    oilWarn,
    waterWarn: Boolean(t.waterTemperatureWarning),
    battWarn: Boolean(t.batteryVoltageWarning),
    checkEngine: showCheckEngineWarning(t),
    fuelWarn: Boolean(t.fuelWarning || (t.fuelCapacity && t.fuelCapacity > 0 && t.fuel / t.fuelCapacity < 0.14)),
    adblueWarn: Boolean(t.adblueWarning),
  }
}

export function areWarningPropsEqual(prev: Props, next: Props): boolean {
  const a = readWarningFlags(prev.state)
  const b = readWarningFlags(next.state)
  return (
    a.empty === b.empty &&
    a.showWarnings === b.showWarnings &&
    a.leftBlink === b.leftBlink &&
    a.rightBlink === b.rightBlink &&
    a.parkingBrake === b.parkingBrake &&
    a.beam === b.beam &&
    a.retarderLevel === b.retarderLevel &&
    a.motorBrake === b.motorBrake &&
    a.motorBrakeLevel === b.motorBrakeLevel &&
    a.motorBrakeSteps === b.motorBrakeSteps &&
    a.differentialLock === b.differentialLock &&
    a.liftAxleIndicator === b.liftAxleIndicator &&
    a.trailerLiftAxleIndicator === b.trailerLiftAxleIndicator &&
    a.lightBeacon === b.lightBeacon &&
    a.wipers === b.wipers &&
    a.airWarn === b.airWarn &&
    a.oilWarn === b.oilWarn &&
    a.waterWarn === b.waterWarn &&
    a.battWarn === b.battWarn &&
    a.checkEngine === b.checkEngine &&
    a.fuelWarn === b.fuelWarn &&
    a.adblueWarn === b.adblueWarn
  )
}

export const WarningStrip = memo(function WarningStrip({ state }: Props) {
  const f = readWarningFlags(state)

  if (f.empty) {
    return <div className="cl-warning-strip" />
  }

  const showMotorBrakeStage = f.motorBrakeLevel > 0 && f.motorBrakeSteps > 1

  return (
    <div className="cl-warning-strip">
      <div className={`cl-blinker ${f.leftBlink ? 'cl-blinker-on' : ''}`} aria-label="Left indicator">
        <TurnSignalGlyph dir="left" className="cl-blinker-svg" />
      </div>

      {f.showWarnings && (
        <div className="cl-lamps" role="status" aria-label="Vehicle indicators">
          {f.parkingBrake && (
            <span className="cl-lamp cl-lamp-red" title="Parking Brake">
              <ParkingBrakeGlyph className="cl-lamp-svg" />
            </span>
          )}
          {f.beam === 3 ? (
            <span className="cl-lamp cl-lamp-blue" title="High Beam">
              <HighBeamGlyph className="cl-lamp-svg" />
            </span>
          ) : f.beam === 2 ? (
            <span className="cl-lamp cl-lamp-green" title="Low Beam">
              <LowBeamGlyph className="cl-lamp-svg" />
            </span>
          ) : f.beam === 1 ? (
            <span className="cl-lamp cl-lamp-green" title="Position Lights">
              <PosLightGlyph className="cl-lamp-svg" />
            </span>
          ) : null}
          {f.retarderLevel > 0 && (
            <span className="cl-lamp cl-lamp-amber" title={`Retarder ${f.retarderLevel}`}>
              <RetarderGlyph className="cl-lamp-svg" />
              <span className="cl-lamp-num">{f.retarderLevel}</span>
            </span>
          )}
          {f.motorBrake && (
            <span
              className="cl-lamp cl-lamp-amber"
              title={showMotorBrakeStage ? `Engine Brake ${f.motorBrakeLevel}` : 'Engine Brake'}
            >
              <EngineBrakeGlyph className="cl-lamp-svg" />
              {showMotorBrakeStage && <span className="cl-lamp-num">{f.motorBrakeLevel}</span>}
            </span>
          )}
          {f.differentialLock && (
            <span className="cl-lamp cl-lamp-amber" title="Differential Lock">
              <DiffLockGlyph className="cl-lamp-svg" />
            </span>
          )}
          {f.liftAxleIndicator && (
            <span className="cl-lamp cl-lamp-amber" title="Lift Axle">
              <LiftAxleGlyph className="cl-lamp-svg" />
            </span>
          )}
          {f.trailerLiftAxleIndicator && (
            <span className="cl-lamp cl-lamp-amber" title="Trailer Lift Axle">
              <LiftAxleGlyph className="cl-lamp-svg" />
              <span className="cl-lamp-num">T</span>
            </span>
          )}
          {f.lightBeacon && (
            <span className="cl-lamp cl-lamp-amber" title="Warning Beacon">
              <BeaconGlyph className="cl-lamp-svg" />
            </span>
          )}
          {f.wipers && (
            <span className="cl-lamp cl-lamp-cyan" title="Wipers">
              <WiperGlyph className="cl-lamp-svg" />
            </span>
          )}
          {f.airWarn && (
            <span className="cl-lamp cl-lamp-red" title="Low Air Pressure">
              <AirPressureGlyph className="cl-lamp-svg" />
            </span>
          )}
          {f.oilWarn && (
            <span className="cl-lamp cl-lamp-red" title="Oil Pressure">
              <OilCanGlyph className="cl-lamp-svg" />
            </span>
          )}
          {f.waterWarn && (
            <span className="cl-lamp cl-lamp-red" title="Coolant Temperature">
              <CoolantTempGlyph className="cl-lamp-svg" />
            </span>
          )}
          {f.battWarn && (
            <span className="cl-lamp cl-lamp-red" title="Battery Voltage">
              <BatteryGlyph className="cl-lamp-svg" />
            </span>
          )}
          {f.checkEngine && (
            <span className="cl-lamp cl-lamp-amber" title="Check Engine">
              <CheckEngineGlyph className="cl-lamp-svg" />
            </span>
          )}
          {f.fuelWarn && (
            <span className="cl-lamp cl-lamp-amber" title="Low Fuel">
              <FuelPumpGlyph className="cl-lamp-svg" />
            </span>
          )}
          {f.adblueWarn && (
            <span className="cl-lamp cl-lamp-amber" title="Low AdBlue">
              <AdBlueGlyph className="cl-lamp-svg" />
            </span>
          )}
        </div>
      )}

      <div className={`cl-blinker ${f.rightBlink ? 'cl-blinker-on' : ''}`} aria-label="Right indicator">
        <TurnSignalGlyph dir="right" className="cl-blinker-svg" />
      </div>
    </div>
  )
}, areWarningPropsEqual)
