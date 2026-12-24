import { memo } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { useClusterStore } from '../state/clusterStore'
import { areWarningPropsEqual, readWarningFlags, type WarningFlags, type WarningStripProps } from './warningFlags'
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

function WarningStripContent({ f }: { f: WarningFlags }) {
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
}

export const WarningStrip = memo(function WarningStrip({ state }: WarningStripProps) {
  return <WarningStripContent f={readWarningFlags(state)} />
}, areWarningPropsEqual)

/** Store-connected warning strip that only re-renders when an indicator lamp or blinker state changes. */
export const LiveWarningStrip = memo(function LiveWarningStrip() {
  const f = useClusterStore(useShallow(readWarningFlags))
  return <WarningStripContent f={f} />
})
