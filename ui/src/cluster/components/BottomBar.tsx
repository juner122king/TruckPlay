import { memo } from 'react'
import type { ClusterDesign } from '../../shared/host'
import { type ClusterState, formatClock, isZhLang, speedUnit, speedValue } from '../state/clusterStore'
import { CruiseGlyph, EvBoltGlyph, FuelPumpGlyph, WeatherGlyph } from './ClusterGlyphs'

interface Props {
  state: ClusterState
}

const DESIGN_LABELS_ZH: Record<ClusterDesign, string> = {
  dials: '双表盘',
  bars: '线性仪表',
  music: '媒体',
  map: '地图',
  mapDials: '地图表盘',
  service: '车况',
  trip: '行程',
  job: '货运',
  assist: '驾驶辅助',
}

const DESIGN_LABELS_EN: Record<ClusterDesign, string> = {
  dials: 'Dials',
  bars: 'Bars',
  music: 'Media',
  map: 'Map',
  mapDials: 'Map + Dial',
  service: 'Service',
  trip: 'Trip',
  job: 'Job',
  assist: 'Assist',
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
  const airTenths = t.brakeAirPressure ? Math.round(t.brakeAirPressure * 0.689476) : -1
  const waterRounded = t.waterTemperature ? Math.round(t.waterTemperature) : -999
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
    waterRounded,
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
  const viewLabel = v.zh ? DESIGN_LABELS_ZH[v.activeDesign] : DESIGN_LABELS_EN[v.activeDesign]
  const airBar = v.airTenths >= 0 ? (v.airTenths / 10).toFixed(1) : null
  const waterC = v.waterRounded !== -999 ? `${v.waterRounded}°C` : null

  if (v.barStyle === 'minimal') {
    return (
      <footer className="cl-bottom-bar cl-bottom-minimal">
        <span className="cl-bar-item">
          {v.electric ? <EvBoltGlyph className="cl-bar-svg" /> : <FuelPumpGlyph className="cl-bar-svg" />}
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
              className="cl-bar-meter-fill"
              style={{
                transform: `scaleX(${(v.fuelPct / 100).toFixed(4)})`,
                background: v.fuelPct < 15 ? '#FF9F0A' : v.electric ? '#30D158' : 'rgba(255,255,255,0.88)',
              }}
            />
          </div>
          <span className="cl-bar-strong">{v.fuelPct}%</span>
          <span className="cl-bar-muted">{rangeVal}</span>
        </div>

        {airBar && (
          <>
            <span className="cl-bar-sep cl-bar-secondary" aria-hidden="true" />
            <span className="cl-bar-item cl-bar-secondary">
              <span className="cl-bar-muted">AIR</span>
              <span className="cl-bar-val">{airBar} bar</span>
            </span>
          </>
        )}
        {waterC && (
          <>
            <span className="cl-bar-sep cl-bar-secondary" aria-hidden="true" />
            <span className="cl-bar-item cl-bar-secondary">
              <span className="cl-bar-muted">TEMP</span>
              <span className="cl-bar-val">{waterC}</span>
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
