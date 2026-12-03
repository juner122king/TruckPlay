import { AssistCanvas } from '../assist/AssistCanvas'
import {
  ClusterManeuverGlyph,
  CruiseGlyph,
  EvBoltGlyph,
  FuelPumpGlyph,
  WeatherGlyph,
} from '../components/ClusterGlyphs'
import { DialGauge, SpeedLimitSign } from '../components/DialGauge'
import {
  type ClusterState,
  computeShiftHint,
  formatClock,
  formatDistance,
  formatDuration,
  formatGearLabel,
  isZhLang,
  speedUnit,
  speedValue,
} from '../state/clusterStore'

interface Props {
  state: ClusterState
  preview?: boolean
}

const formatRpmHundred = (v: number): string => String(Math.round(v / 100))

export function AssistView({ state, preview = false }: Props) {
  const { telemetry: t, settings, profile, weather, nav, mph, isAts, language } = state
  const zh = isZhLang(language)
  const spd = speedValue(t.speed, mph)
  const maxSpd = mph ? 90 : 140
  const rpmLimit = t.rpmLimit && t.rpmLimit > 800 ? t.rpmLimit : 2500
  const maxRpm = Math.ceil(rpmLimit / 500) * 500
  const gear = formatGearLabel(t)
  const gearDisplay = gear.number ? `${gear.mode} ${gear.number}` : gear.mode
  const shiftHint = computeShiftHint(t)
  const cruise = t.cruiseControlSpeed > 0.5 ? speedValue(t.cruiseControlSpeed, mph) : null
  const hasNav = Boolean(nav?.active || t.navigationDistance > 50)
  const evPower = Math.round(((t.effectiveThrottle ?? 0) - (t.effectiveBrake ?? 0) * 0.65) * 420)

  const fuelPct =
    t.fuelCapacity && t.fuelCapacity > 0
      ? Math.max(0, Math.min(100, Math.round((t.fuel / t.fuelCapacity) * 100)))
      : Math.max(0, Math.min(100, Math.round(t.fuelRange / 20)))
  const rangeRounded = mph ? Math.round(t.fuelRange * 0.621371) : Math.round(t.fuelRange)
  const rangeLabel = mph ? `${rangeRounded.toLocaleString()} mi` : `${rangeRounded.toLocaleString()} km`

  const hasAdblue = !profile.electric && ((t.adblueCapacity != null && t.adblueCapacity > 0) || t.adblue != null)
  const adbluePct =
    t.adblueCapacity && t.adblueCapacity > 0
      ? Math.max(0, Math.min(100, Math.round(((t.adblue ?? 0) / t.adblueCapacity) * 100)))
      : Math.max(0, Math.min(100, Math.round(t.adblue ?? 0)))

  const clock = formatClock(t.gameTime, t.multiplayerTimeOffset)
  const etaClock =
    t.navigationTime > 0 ? formatClock(t.gameTime + t.navigationTime / 60, t.multiplayerTimeOffset) : null
  const weatherKind: 'sun' | 'moon' | 'rain' = weather?.now === 'rain' ? 'rain' : t.lowBeam ? 'moon' : 'sun'

  const speedLimitSlot = settings.showSpeedLimit ? (
    <SpeedLimitSign limitMs={t.navigationSpeedLimit} mph={mph} isAts={isAts} currentSpeedMs={t.speed} />
  ) : null

  return (
    <div className="cl-assist-view">
      <AssistCanvas state={state} preview={preview} />

      {/* Left thick-arc speedometer dial with centered embedded speed limit sign */}
      <div className="cl-assist-left-dial">
        <DialGauge
          variant="assist"
          value={spd}
          max={maxSpd}
          label={speedUnit(mph)}
          accent={settings.accentColor}
          style={settings.gaugeStyle}
          majorTicks={mph ? 9 : 7}
          bottomSlot={speedLimitSlot}
        />
      </div>

      {/* Right mirrored tachometer / EV power dial with hero gear readout */}
      <div className="cl-assist-right-dial">
        {profile.electric ? (
          <DialGauge
            variant="assist"
            value={Math.max(0, evPower)}
            max={450}
            displayValue={settings.showGear ? gearDisplay : String(Math.max(0, evPower))}
            label={settings.showGear ? `${evPower} kW` : 'kW'}
            accent={settings.accentColor}
            style={settings.gaugeStyle}
            majorTicks={6}
            evMode
          />
        ) : (
          <DialGauge
            variant="assist"
            value={Math.round(t.engineRpm)}
            max={maxRpm}
            displayValue={settings.showGear ? gearDisplay : String(Math.round(t.engineRpm))}
            label={settings.showGear ? `${Math.round(t.engineRpm)} RPM` : 'RPM'}
            accent={settings.accentColor}
            style={settings.gaugeStyle}
            redlineStart={0.8}
            shiftHint={shiftHint}
            majorTicks={Math.max(5, Math.round(maxRpm / 500))}
            tickFormatter={formatRpmHundred}
          />
        )}
      </div>

      {/* Top-center cruise pill (flush with blinkers) & turn-by-turn navigation header */}
      {(cruise !== null || hasNav) && (
        <div className="cl-assist-top-center">
          {cruise !== null && (
            <div className="cl-assist-cruise-pill">
              <CruiseGlyph className="cl-assist-cruise-svg" />
              <span>{cruise}</span>
            </div>
          )}

          {hasNav && (
            <div className="cl-assist-nav-stack">
              <div className="cl-assist-nav-primary">
                <ClusterManeuverGlyph
                  turn={nav?.turn}
                  roundaboutExit={nav?.roundaboutExit}
                  className="cl-assist-maneuver"
                />
                <span className="cl-assist-nav-dist">
                  {nav?.distanceToTurn != null
                    ? formatDistance(nav.distanceToTurn, mph)
                    : formatDistance(t.navigationDistance, mph)}
                </span>
              </div>
              <div className="cl-assist-nav-road">{nav?.roadName ?? (zh ? '沿路线行驶' : 'Continue on route')}</div>
              {t.navigationTime > 0 && etaClock && (
                <div className="cl-assist-nav-eta">
                  <strong className="cl-assist-eta-arrival">
                    {etaClock} {zh ? '到达' : 'arrival'}
                  </strong>
                  <span className="cl-assist-eta-dot" aria-hidden="true">
                    ·
                  </span>
                  <span>{formatDuration(t.navigationTime)}</span>
                  <span className="cl-assist-eta-dot" aria-hidden="true">
                    ·
                  </span>
                  <span>{formatDistance(t.navigationDistance, mph)}</span>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* Bottom-left bold clock & weather anchor */}
      <div className="cl-assist-bottom-left">
        <span className="cl-assist-clock">{clock}</span>
        <WeatherGlyph kind={weatherKind} className="cl-assist-corner-svg" />
      </div>

      {/* Bottom-right fuel / EV progress bar, formatted range & AdBlue percentage */}
      <div className="cl-assist-bottom-right">
        {profile.electric ? (
          <EvBoltGlyph className="cl-assist-fuel-svg cl-assist-fuel-ev" />
        ) : (
          <FuelPumpGlyph className="cl-assist-fuel-svg" />
        )}
        <div
          className="cl-assist-fuel-track"
          role="meter"
          aria-label="Fuel level"
          aria-valuenow={fuelPct}
          aria-valuemin={0}
          aria-valuemax={100}
        >
          <div
            className="cl-assist-fuel-fill"
            style={{
              transform: `scaleX(${(fuelPct / 100).toFixed(4)})`,
              background: fuelPct < 15 ? '#FF9F0A' : profile.electric ? '#30D158' : '#F2F5F8',
            }}
          />
        </div>
        <span className="cl-assist-fuel-range">{rangeLabel}</span>
        {hasAdblue && (
          <span className={`cl-assist-adblue ${t.adblueWarning || adbluePct < 15 ? 'cl-assist-adblue-warn' : ''}`}>
            AdBlue {adbluePct}%
          </span>
        )}
      </div>
    </div>
  )
}
