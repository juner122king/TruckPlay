import { StatusKindGlyph } from '../components/ClusterGlyphs'
import { type ClusterState, formatGearLabel, isZhLang, speedUnit, speedValue } from '../state/clusterStore'

interface Props {
  state: ClusterState
}

function wearTone(wear: number): 'good' | 'warn' | 'danger' {
  if (wear >= 0.25) return 'danger'
  if (wear >= 0.1) return 'warn'
  return 'good'
}

export function ServiceView({ state }: Props) {
  const { telemetry: t, settings, mph, language } = state
  const zh = isZhLang(language)
  const spd = speedValue(t.speed, mph)
  const gear = formatGearLabel(t)

  const wearItems = [
    { label: zh ? '发动机' : 'Engine', value: t.wearEngine ?? 0 },
    { label: zh ? '变速箱' : 'Transmission', value: t.wearTransmission ?? 0 },
    { label: zh ? '驾驶室' : 'Cabin', value: t.wearCabin ?? 0 },
    { label: zh ? '底盘' : 'Chassis', value: t.wearChassis ?? 0 },
    { label: zh ? '轮胎' : 'Wheels', value: t.wearWheels ?? 0 },
    {
      label: zh ? '挂车' : 'Trailer',
      value: Math.max(t.wearTrailerChassis ?? 0, t.wearTrailerBody ?? 0, t.wearTrailerWheels ?? 0),
    },
  ]

  const airBarNum = (t.brakeAirPressure ?? 0) * 0.0689476
  const oilBarNum = (t.oilPressure ?? 0) * 0.0689476
  const waterC = Math.round(t.waterTemperature ?? 0)
  const oilC = Math.round(t.oilTemperature ?? 0)
  const battV = t.batteryVoltage ?? 24
  const adbluePct =
    t.adblueCapacity && t.adblueCapacity > 0
      ? Math.max(0, Math.min(100, Math.round(((t.adblue ?? 0) / t.adblueCapacity) * 100)))
      : Math.max(0, Math.min(100, Math.round(t.adblue ?? 0)))

  return (
    <div className="cl-page-layout">
      <header className="cl-page-head">
        <div className="cl-page-head-titles">
          <div className="cl-section-kicker">{zh ? '车辆健康与诊断' : 'VEHICLE DIAGNOSTICS'}</div>
          <div className="cl-section-title">
            {state.truck ? `${state.truck.brand} ${state.truck.name}` : zh ? '车辆状态' : 'Truck Health'}
          </div>
        </div>
        <div className="cl-compact-speed">
          <strong>{spd}</strong>
          <span className="cl-compact-unit">{speedUnit(mph)}</span>
          {settings.showGear && (
            <span className="cl-center-chip">
              {gear.mode}
              {gear.number}
            </span>
          )}
        </div>
      </header>

      <div className="cl-service-split">
        {/* Left column: frameless component health ledger */}
        <section className="cl-service-col">
          <div className="cl-col-label">{zh ? '部件完好度' : 'Component Integrity'}</div>
          <div className="cl-wear-list">
            {wearItems.map((item) => {
              const wearPct = Math.round(item.value * 100)
              const healthPct = Math.max(0, 100 - wearPct)
              const tone = wearTone(item.value)
              return (
                <div key={item.label} className="cl-wear-row">
                  <span className="cl-wear-label">
                    <span className={`cl-status-dot cl-tone-${tone}`} aria-hidden="true" />
                    {item.label}
                  </span>
                  <div className="cl-wear-track">
                    <div className={`cl-wear-fill cl-fill-${tone}`} style={{ width: `${Math.max(3, healthPct)}%` }} />
                  </div>
                  <span className={`cl-wear-pct cl-text-${tone}`}>
                    {wearPct > 0 ? `-${wearPct}%` : '100%'}
                  </span>
                </div>
              )
            })}
          </div>
        </section>

        <div className="cl-v-divider" aria-hidden="true" />

        {/* Right column: hairline-separated pneumatic, thermal & electrical grid */}
        <section className="cl-service-col">
          <div className="cl-col-label">{zh ? '油液 · 气压 · 电气' : 'Fluids & Pressures'}</div>
          <div className="cl-metrics-grid">
            <div className="cl-metric-cell">
              <span className="cl-metric-label">
                {zh ? '制动气压' : 'Air Pressure'}
                {t.brakeAirPressureWarning && <StatusKindGlyph kind="danger" className="cl-metric-warn-svg cl-text-danger" />}
              </span>
              <div className="cl-metric-readout">
                <strong className={t.brakeAirPressureWarning ? 'cl-text-danger' : undefined}>{airBarNum.toFixed(1)}</strong>
                <span>bar</span>
              </div>
              <div className="cl-micro-bar">
                <div
                  className={t.brakeAirPressureWarning ? 'cl-fill-danger' : 'cl-fill-neutral'}
                  style={{ width: `${Math.min(100, (airBarNum / 12) * 100)}%` }}
                />
              </div>
            </div>

            <div className="cl-metric-cell">
              <span className="cl-metric-label">{zh ? '机油压力' : 'Oil Pressure'}</span>
              <div className="cl-metric-readout">
                <strong>{oilBarNum.toFixed(1)}</strong>
                <span>bar</span>
              </div>
              <div className="cl-micro-bar">
                <div className="cl-fill-neutral" style={{ width: `${Math.min(100, (oilBarNum / 6) * 100)}%` }} />
              </div>
            </div>

            <div className="cl-metric-cell">
              <span className="cl-metric-label">{zh ? '机油温度' : 'Oil Temp'}</span>
              <div className="cl-metric-readout">
                <strong>{oilC}</strong>
                <span>°C</span>
              </div>
              <div className="cl-micro-bar">
                <div className="cl-fill-neutral" style={{ width: `${Math.min(100, (oilC / 130) * 100)}%` }} />
              </div>
            </div>

            <div className="cl-metric-cell">
              <span className="cl-metric-label">
                {zh ? '冷却液温' : 'Coolant'}
                {t.waterTemperatureWarning && <StatusKindGlyph kind="danger" className="cl-metric-warn-svg cl-text-danger" />}
              </span>
              <div className="cl-metric-readout">
                <strong className={t.waterTemperatureWarning ? 'cl-text-danger' : undefined}>{waterC}</strong>
                <span>°C</span>
              </div>
              <div className="cl-micro-bar">
                <div
                  className={t.waterTemperatureWarning ? 'cl-fill-danger' : 'cl-fill-neutral'}
                  style={{ width: `${Math.min(100, (waterC / 120) * 100)}%` }}
                />
              </div>
            </div>

            <div className="cl-metric-cell">
              <span className="cl-metric-label">
                {zh ? '蓄电池电压' : 'Battery'}
                {t.batteryVoltageWarning && <StatusKindGlyph kind="danger" className="cl-metric-warn-svg cl-text-danger" />}
              </span>
              <div className="cl-metric-readout">
                <strong className={t.batteryVoltageWarning ? 'cl-text-danger' : undefined}>{battV.toFixed(1)}</strong>
                <span>V</span>
              </div>
              <div className="cl-micro-bar">
                <div
                  className={t.batteryVoltageWarning ? 'cl-fill-danger' : 'cl-fill-good'}
                  style={{ width: `${Math.min(100, (battV / 30) * 100)}%` }}
                />
              </div>
            </div>

            <div className="cl-metric-cell">
              <span className="cl-metric-label">
                AdBlue
                {t.adblueWarning && <StatusKindGlyph kind="warn" className="cl-metric-warn-svg cl-text-warn" />}
              </span>
              <div className="cl-metric-readout">
                <strong className={t.adblueWarning ? 'cl-text-warn' : undefined}>{adbluePct}</strong>
                <span>%</span>
              </div>
              <div className="cl-micro-bar">
                <div
                  className={t.adblueWarning ? 'cl-fill-warn' : 'cl-fill-accent'}
                  style={{ width: `${adbluePct}%` }}
                />
              </div>
            </div>
          </div>
        </section>
      </div>
    </div>
  )
}
