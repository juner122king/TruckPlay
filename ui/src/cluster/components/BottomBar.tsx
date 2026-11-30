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

export function BottomBar({ state }: Props) {
  const { telemetry: t, settings, weather, mph, language, profile } = state
  const zh = isZhLang(language)
  const fuelPct =
    t.fuelCapacity && t.fuelCapacity > 0
      ? Math.max(0, Math.min(100, Math.round((t.fuel / t.fuelCapacity) * 100)))
      : Math.max(0, Math.min(100, Math.round(t.fuelRange / 20)))
  const rangeVal = mph ? `${Math.round(t.fuelRange * 0.621371)} mi` : `${Math.round(t.fuelRange)} km`
  const odoVal = t.odometer
    ? mph
      ? `${Math.round(t.odometer * 0.621371).toLocaleString()} mi`
      : `${Math.round(t.odometer).toLocaleString()} km`
    : '—'
  const clock = formatClock(t.gameTime, t.multiplayerTimeOffset)
  const cruise = t.cruiseControlSpeed > 0.5 ? `${speedValue(t.cruiseControlSpeed, mph)} ${speedUnit(mph)}` : null
  const viewLabel = zh ? DESIGN_LABELS_ZH[settings.activeDesign] : DESIGN_LABELS_EN[settings.activeDesign]
  const airBar = t.brakeAirPressure ? (t.brakeAirPressure * 0.0689476).toFixed(1) : null
  const waterC = t.waterTemperature ? `${Math.round(t.waterTemperature)}°C` : null
  const weatherKind: 'sun' | 'moon' | 'rain' = weather?.now === 'rain' ? 'rain' : t.lowBeam ? 'moon' : 'sun'

  if (settings.barStyle === 'minimal') {
    return (
      <footer className="cl-bottom-bar cl-bottom-minimal">
        <span className="cl-bar-item">
          {profile.electric ? <EvBoltGlyph className="cl-bar-svg" /> : <FuelPumpGlyph className="cl-bar-svg" />}
          <span className="cl-bar-strong">{fuelPct}%</span>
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
          {profile.electric ? (
            <EvBoltGlyph className="cl-bar-svg cl-bar-svg-ev" />
          ) : (
            <FuelPumpGlyph className="cl-bar-svg" />
          )}
          <div className="cl-bar-meter" role="meter" aria-label="Fuel level" aria-valuenow={fuelPct} aria-valuemin={0} aria-valuemax={100}>
            <div
              className="cl-bar-meter-fill"
              style={{
                width: `${fuelPct}%`,
                background: fuelPct < 15 ? '#FF9F0A' : profile.electric ? '#30D158' : 'rgba(255,255,255,0.88)',
              }}
            />
          </div>
          <span className="cl-bar-strong">{fuelPct}%</span>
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
        <WeatherGlyph kind={weatherKind} className="cl-bar-svg cl-bar-svg-muted" />
        <span className="cl-bar-strong">{clock}</span>
        <span className="cl-bar-sep cl-bar-secondary" aria-hidden="true" />
        <span className="cl-bar-muted cl-bar-secondary">{odoVal}</span>
        <span className="cl-bar-mode">{viewLabel}</span>
      </div>
    </footer>
  )
}
