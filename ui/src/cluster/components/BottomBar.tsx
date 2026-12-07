import { memo } from 'react'
import { getDesignLabel } from '../clusterMeta'
import {
  type ClusterState,
  formatClock,
  formatPressure,
  formatTemperature,
  isZhLang,
  speedUnit,
  speedValue,
} from '../state/clusterStore'
import { CruiseGlyph, EvBoltGlyph, FuelPumpGlyph, WeatherGlyph } from './ClusterGlyphs'

interface Props {
  state: ClusterState
}

function readBottomBarValues(state: ClusterState) {
  const { telemetry: t, settings, weather, mph, language, profile } = state
  const zh = isZhLang(language)
  const fuelPct =
    t.fuelCapacity && t.fuelCapacity > 0
      ? Math.max(0, Math.min(100, Math.round((t.fuel / t.fuelCapacity) * 100)))
      : Math.max(0, Math.min(100, Math.round(t.fuelRange / 20)))
  const rangeRounded = mph ? Math.round(t.fuelRange * 0.621371) : Math.round(t.fuelRange)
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
  const adblueWarn = Boolean(t.adblueWarning || (adbluePct >= 0 && adbluePct < 15))
  const weatherKind: 'sun' | 'moon' | 'rain' = weather?.now === 'rain' ? 'rain' : t.lowBeam ? 'moon' : 'sun'

  return {
    barStyle: settings.barStyle,
    activeDesign: settings.activeDesign,
    electric: profile.electric,
    zh,
    mph,
    fuelPct,
    rangeRounded,
    odoRounded,
    clockMin,
    cruiseVal,
    airTenths,
    airRaw,
    waterRounded,
    adbluePct,
    adblueWarn,
    weatherKind,
  }
}

function areBottomBarPropsEqual(prev: Props, next: Props): boolean {
  const a = readBottomBarValues(prev.state)
  const b = readBottomBarValues(next.state)
  return (
    a.barStyle === b.barStyle &&
    a.activeDesign === b.activeDesign &&
    a.electric === b.electric &&
    a.zh === b.zh &&
    a.mph === b.mph &&
    a.fuelPct === b.fuelPct &&
    a.rangeRounded === b.rangeRounded &&
    a.odoRounded === b.odoRounded &&
    a.clockMin === b.clockMin &&
    a.cruiseVal === b.cruiseVal &&
    a.airTenths === b.airTenths &&
    a.waterRounded === b.waterRounded &&
    a.adbluePct === b.adbluePct &&
    a.adblueWarn === b.adblueWarn &&
    a.weatherKind === b.weatherKind
  )
}

export const BottomBar = memo(function BottomBar({ state }: Props) {
  const v = readBottomBarValues(state)
  const rangeVal = v.mph ? `${v.rangeRounded} mi` : `${v.rangeRounded} km`
  const odoVal =
    v.odoRounded >= 0 ? (v.mph ? `${v.odoRounded.toLocaleString()} mi` : `${v.odoRounded.toLocaleString()} km`) : '—'
  const clock = formatClock(v.clockMin, 0)
  const cruise = v.cruiseVal >= 0 ? `${v.cruiseVal} ${speedUnit(v.mph)}` : null
  const viewLabel = getDesignLabel(v.activeDesign, v.zh)
  const airFormatted = v.airTenths >= 0 ? formatPressure(v.airRaw, v.mph) : null
  const waterFormatted = v.waterRounded !== -999 ? formatTemperature(v.waterRounded, v.mph) : null

  const meterClass = v.fuelPct < 15 ? 'cl-fill-warn' : v.electric ? 'cl-fill-good' : 'cl-fill-neutral'

  if (v.barStyle === 'minimal') {
    return (
      <footer className="cl-bottom-bar cl-bottom-minimal">
        <span className="cl-bar-item">
          {v.electric ? <EvBoltGlyph className="cl-bar-svg cl-bar-svg-ev" /> : <FuelPumpGlyph className="cl-bar-svg" />}
          <span className="cl-bar-strong">{v.fuelPct}%</span>
          <span className="cl-bar-muted">{rangeVal}</span>
        </span>
        {cruise && (
          <span className="cl-bar-cruise-inline">
            <CruiseGlyph className="cl-bar-svg" />
            {cruise}
          </span>
        )}
        <span className="cl-bar-strong">{clock}</span>
        <span className="cl-bar-mode">{viewLabel}</span>
      </footer>
    )
  }

  return (
    <footer className="cl-bottom-bar">
      <div className="cl-bar-group">
        <div className="cl-bar-fuel">
          {v.electric ? <EvBoltGlyph className="cl-bar-svg cl-bar-svg-ev" /> : <FuelPumpGlyph className="cl-bar-svg" />}
          <div
            className="cl-bar-meter"
            role="meter"
            aria-label="Fuel level"
            aria-valuenow={v.fuelPct}
            aria-valuemin={0}
            aria-valuemax={100}
          >
            <div
              className={`cl-bar-meter-fill ${meterClass}`}
              style={{
                transform: `scaleX(${(v.fuelPct / 100).toFixed(4)})`,
              }}
            />
          </div>
          <span className="cl-bar-strong">{v.fuelPct}%</span>
          <span className="cl-bar-muted">{rangeVal}</span>
        </div>

        {v.adbluePct >= 0 && (
          <>
            <span className="cl-bar-sep cl-bar-secondary" aria-hidden="true" />
            <span className="cl-bar-item cl-bar-secondary">
              <span className="cl-bar-muted">AdBlue</span>
              <span className={v.adblueWarn ? 'cl-text-warn' : 'cl-bar-val'}>{v.adbluePct}%</span>
            </span>
          </>
        )}

        {airFormatted && (
          <>
            <span className="cl-bar-sep cl-bar-secondary" aria-hidden="true" />
            <span className="cl-bar-item cl-bar-secondary">
              <span className="cl-bar-muted">{v.zh ? '气压' : 'AIR'}</span>
              <span className="cl-bar-val">
                {airFormatted.value} {airFormatted.unit}
              </span>
            </span>
          </>
        )}

        {waterFormatted && (
          <>
            <span className="cl-bar-sep cl-bar-secondary" aria-hidden="true" />
            <span className="cl-bar-item cl-bar-secondary">
              <span className="cl-bar-muted">{v.zh ? '水温' : 'TEMP'}</span>
              <span className="cl-bar-val">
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
        <WeatherGlyph kind={v.weatherKind} className="cl-bar-svg cl-bar-svg-muted" />
        <span className="cl-bar-strong">{clock}</span>
        <span className="cl-bar-sep cl-bar-secondary" aria-hidden="true" />
        <span className="cl-bar-muted cl-bar-secondary">{odoVal}</span>
        <span className="cl-bar-mode">{viewLabel}</span>
      </div>
    </footer>
  )
}, areBottomBarPropsEqual)
