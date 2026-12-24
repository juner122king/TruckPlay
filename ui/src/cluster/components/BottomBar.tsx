import { memo } from 'react'
import { useShallow } from 'zustand/react/shallow'
import {
  type BottomBarTone,
  type ClusterState,
  formatClock,
  formatPressure,
  formatTemperature,
  isZhLang,
  resolveBottomBarTones,
  speedUnit,
  speedValue,
  useClusterStore,
} from '../state/clusterStore'
import {
  AdBlueGlyph,
  AirPressureGlyph,
  CoolantTempGlyph,
  CruiseGlyph,
  EvBoltGlyph,
  FuelPumpGlyph,
  WeatherGlyph,
} from './ClusterGlyphs'

interface Props {
  state: ClusterState
}

function valueToneClass(base: string, tone: BottomBarTone): string {
  return tone === 'warn' || tone === 'danger' ? `${base} cl-text-${tone}` : base
}

function readBottomBarValues(state: ClusterState) {
  const { telemetry: t, settings, weather, mph, language, profile } = state
  const zh = isZhLang(language)
  const fuelPct =
    t.fuelCapacity && t.fuelCapacity > 0
      ? Math.max(0, Math.min(100, Math.round((t.fuel / t.fuelCapacity) * 100)))
      : Math.max(0, Math.min(100, Math.round(t.fuelRange / 20)))
  const odoRounded = t.odometer ? (mph ? Math.round(t.odometer * 0.621371) : Math.round(t.odometer)) : -1
  const clockMin = ((Math.floor(t.gameTime + t.multiplayerTimeOffset) % 1440) + 1440) % 1440
  const cruiseVal = t.cruiseControlSpeed > 0.5 ? speedValue(t.cruiseControlSpeed, mph) : -1
  const airTenths = t.brakeAirPressure ? Math.round(t.brakeAirPressure * (mph ? 10 : 0.689476)) : -1
  const airRaw = t.brakeAirPressure ?? 0
  const waterRounded = t.waterTemperature ? Math.round(t.waterTemperature) : -999
  const hasAdblue = !profile.electric && ((t.adblueCapacity != null && t.adblueCapacity > 0) || t.adblue != null)
  const adbluePct = hasAdblue
    ? t.adblueCapacity && t.adblueCapacity > 0
      ? Math.max(0, Math.min(100, Math.round(((t.adblue ?? 0) / t.adblueCapacity) * 100)))
      : Math.max(0, Math.min(100, Math.round(t.adblue ?? 0)))
    : -1
  const tones = resolveBottomBarTones(t, fuelPct, adbluePct, airRaw, waterRounded)
  const weatherKind: 'sun' | 'moon' | 'rain' = weather?.now === 'rain' ? 'rain' : t.lowBeam ? 'moon' : 'sun'

  return {
    barStyle: settings.barStyle,
    electric: profile.electric,
    zh,
    mph,
    fuelPct,
    odoRounded,
    clockMin,
    cruiseVal,
    airTenths,
    waterRounded,
    adbluePct,
    toneFuel: tones.fuel,
    toneAdblue: tones.adblue,
    toneAir: tones.air,
    toneWater: tones.water,
    weatherKind,
  }
}

type BottomBarValues = ReturnType<typeof readBottomBarValues>

function areBottomBarPropsEqual(prev: Props, next: Props): boolean {
  const a = readBottomBarValues(prev.state)
  const b = readBottomBarValues(next.state)
  return (
    a.barStyle === b.barStyle &&
    a.electric === b.electric &&
    a.zh === b.zh &&
    a.mph === b.mph &&
    a.fuelPct === b.fuelPct &&
    a.odoRounded === b.odoRounded &&
    a.clockMin === b.clockMin &&
    a.cruiseVal === b.cruiseVal &&
    a.airTenths === b.airTenths &&
    a.waterRounded === b.waterRounded &&
    a.adbluePct === b.adbluePct &&
    a.toneFuel === b.toneFuel &&
    a.toneAdblue === b.toneAdblue &&
    a.toneAir === b.toneAir &&
    a.toneWater === b.toneWater &&
    a.weatherKind === b.weatherKind
  )
}

function BottomBarContent({ v }: { v: BottomBarValues }) {
  const odoVal =
    v.odoRounded >= 0 ? (v.mph ? `${v.odoRounded.toLocaleString()} mi` : `${v.odoRounded.toLocaleString()} km`) : '—'
  const clock = formatClock(v.clockMin, 0)
  const cruise = v.cruiseVal >= 0 ? `${v.cruiseVal} ${speedUnit(v.mph)}` : null
  const airFormatted =
    v.airTenths >= 0 ? formatPressure(v.mph ? v.airTenths / 10 : v.airTenths / 0.689476, v.mph) : null
  const waterFormatted = v.waterRounded !== -999 ? formatTemperature(v.waterRounded, v.mph) : null

  const fuelSvgClass = `cl-bar-svg cl-bar-svg-${v.toneFuel}`
  const fuelValClass = valueToneClass('cl-bar-strong', v.toneFuel)

  if (v.barStyle === 'minimal') {
    return (
      <footer className="cl-bottom-bar cl-bottom-minimal">
        <span className="cl-bar-item">
          {v.electric ? <EvBoltGlyph className={fuelSvgClass} /> : <FuelPumpGlyph className={fuelSvgClass} />}
          <span className={fuelValClass}>{v.fuelPct}%</span>
        </span>
        <div className="cl-bar-group">
          {cruise && (
            <span className="cl-bar-cruise-inline">
              <CruiseGlyph className="cl-bar-svg" />
              {cruise}
            </span>
          )}
          <span className="cl-bar-item">
            <WeatherGlyph kind={v.weatherKind} className="cl-bar-svg cl-bar-svg-muted" />
            <span className="cl-bar-strong">{clock}</span>
          </span>
        </div>
      </footer>
    )
  }

  return (
    <footer className="cl-bottom-bar">
      <div className="cl-bar-group">
        <div className="cl-bar-fuel">
          {v.electric ? <EvBoltGlyph className={fuelSvgClass} /> : <FuelPumpGlyph className={fuelSvgClass} />}
          <div
            className="cl-bar-meter"
            role="meter"
            aria-label={v.electric ? 'Battery level' : 'Fuel level'}
            aria-valuenow={v.fuelPct}
            aria-valuemin={0}
            aria-valuemax={100}
          >
            <div
              className={`cl-bar-meter-fill cl-fill-${v.toneFuel}`}
              style={{
                transform: `scaleX(${(v.fuelPct / 100).toFixed(4)})`,
              }}
            />
          </div>
          <span className={fuelValClass}>{v.fuelPct}%</span>
        </div>

        {v.adbluePct >= 0 && (
          <>
            <span className="cl-bar-sep cl-bar-secondary" aria-hidden="true" />
            <span className="cl-bar-item cl-bar-secondary" title="AdBlue">
              <AdBlueGlyph className={`cl-bar-svg cl-bar-svg-${v.toneAdblue}`} />
              <span className={valueToneClass('cl-bar-val', v.toneAdblue)}>{v.adbluePct}%</span>
            </span>
          </>
        )}

        {airFormatted && (
          <>
            <span className="cl-bar-sep cl-bar-secondary" aria-hidden="true" />
            <span className="cl-bar-item cl-bar-secondary" title={v.zh ? '制动气压' : 'Brake Air Pressure'}>
              <AirPressureGlyph className={`cl-bar-svg cl-bar-svg-${v.toneAir}`} />
              <span className={valueToneClass('cl-bar-val', v.toneAir)}>
                {airFormatted.value} {airFormatted.unit}
              </span>
            </span>
          </>
        )}

        {waterFormatted && (
          <>
            <span className="cl-bar-sep cl-bar-secondary" aria-hidden="true" />
            <span className="cl-bar-item cl-bar-secondary" title={v.zh ? '冷却液温度' : 'Coolant Temperature'}>
              <CoolantTempGlyph className={`cl-bar-svg cl-bar-svg-${v.toneWater}`} />
              <span className={valueToneClass('cl-bar-val', v.toneWater)}>
                {waterFormatted.value}
                {waterFormatted.unit}
              </span>
            </span>
          </>
        )}
      </div>

      <div className="cl-bar-group">
        {cruise && (
          <span className="cl-bar-cruise-inline">
            <CruiseGlyph className="cl-bar-svg" />
            {cruise}
          </span>
        )}
        <span className="cl-bar-item">
          <WeatherGlyph kind={v.weatherKind} className="cl-bar-svg cl-bar-svg-muted" />
          <span className="cl-bar-strong">{clock}</span>
        </span>
        <span className="cl-bar-sep cl-bar-secondary" aria-hidden="true" />
        <span className="cl-bar-muted cl-bar-secondary">{odoVal}</span>
      </div>
    </footer>
  )
}

export const BottomBar = memo(function BottomBar({ state }: Props) {
  return <BottomBarContent v={readBottomBarValues(state)} />
}, areBottomBarPropsEqual)

/** Store-connected bottom bar that only re-renders when quantized fuel/clock/pressure/temp values change. */
export const LiveBottomBar = memo(function LiveBottomBar() {
  const v = useClusterStore(useShallow(readBottomBarValues))
  return <BottomBarContent v={v} />
})
