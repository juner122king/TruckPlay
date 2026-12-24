import type { ClusterState } from '../state/clusterStore'
import { showCheckEngineWarning, showOilPressureWarning } from '../state/clusterStore'

export interface WarningStripProps {
  state: ClusterState
}

export function readWarningFlags(state: ClusterState) {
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

export type WarningFlags = ReturnType<typeof readWarningFlags>

export function areWarningPropsEqual(prev: WarningStripProps, next: WarningStripProps): boolean {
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
