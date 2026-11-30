import { type ClusterState, formatGearLabel, isZhLang, speedUnit, speedValue } from '../state/clusterStore'

interface Props {
  state: ClusterState
}

function wearColor(wear: number): string {
  if (wear >= 0.25) return '#ef4444'
  if (wear >= 0.1) return '#f59e0b'
  return '#22c55e'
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
    { label: zh ? '挂车' : 'Trailer', value: Math.max(t.wearTrailerChassis ?? 0, t.wearTrailerBody ?? 0, t.wearTrailerWheels ?? 0) },
  ]

  const airBar = ((t.brakeAirPressure ?? 0) * 0.0689476).toFixed(1)
  const oilBar = ((t.oilPressure ?? 0) * 0.0689476).toFixed(1)
  const adbluePct =
    t.adblueCapacity && t.adblueCapacity > 0
      ? Math.round(((t.adblue ?? 0) / t.adblueCapacity) * 100)
      : Math.round(t.adblue ?? 0)

  return (
    <div className="cl-service-layout">
      {/* Compact speed header */}
      <div className="cl-service-head">
        <div>
          <div className="cl-section-kicker">{zh ? '车辆健康与诊断' : 'VEHICLE DIAGNOSTICS'}</div>
          <div className="cl-section-title">{state.truck ? `${state.truck.brand} ${state.truck.name}` : zh ? '车辆状态' : 'Truck Health'}</div>
        </div>
        <div className="cl-compact-speed">
          <strong>{spd}</strong>
          <span>{speedUnit(mph)}</span>
          {settings.showGear && (
            <span className="cl-center-pill">
              {gear.mode}
              {gear.number}
            </span>
          )}
        </div>
      </div>

      <div className="cl-service-grid">
        {/* Left: component wear health bars */}
        <div className="cl-glass-panel">
          <div className="cl-panel-title">{zh ? '部件损耗' : 'Component Wear'}</div>
          <div className="cl-wear-list">
            {wearItems.map((item) => {
              const pct = Math.round(item.value * 100)
              return (
                <div key={item.label} className="cl-wear-row">
                  <span className="cl-wear-label">{item.label}</span>
                  <div className="cl-wear-track">
                    <div
                      className="cl-wear-fill"
                      style={{ width: `${Math.max(4, 100 - pct)}%`, background: wearColor(item.value) }}
                    />
                  </div>
                  <span className="cl-wear-pct" style={{ color: wearColor(item.value) }}>
                    {pct}%
                  </span>
                </div>
              )
            })}
          </div>
        </div>

        {/* Right: live fluid, temperature, pressure & battery readouts */}
        <div className="cl-glass-panel">
          <div className="cl-panel-title">{zh ? '油液与气压' : 'Fluids & Pressures'}</div>
          <div className="cl-metrics-grid">
            <div className="cl-metric-box">
              <span>{zh ? '制动气压' : 'Air Pressure'}</span>
              <strong style={{ color: t.brakeAirPressureWarning ? '#ef4444' : undefined }}>{airBar} bar</strong>
            </div>
            <div className="cl-metric-box">
              <span>{zh ? '机油压力' : 'Oil Pressure'}</span>
              <strong>{oilBar} bar</strong>
            </div>
            <div className="cl-metric-box">
              <span>{zh ? '机油温度' : 'Oil Temp'}</span>
              <strong>{Math.round(t.oilTemperature ?? 0)} °C</strong>
            </div>
            <div className="cl-metric-box">
              <span>{zh ? '冷却液温' : 'Coolant'}</span>
              <strong style={{ color: t.waterTemperatureWarning ? '#ef4444' : undefined }}>
                {Math.round(t.waterTemperature ?? 0)} °C
              </strong>
            </div>
            <div className="cl-metric-box">
              <span>{zh ? '蓄电池电压' : 'Battery'}</span>
              <strong style={{ color: t.batteryVoltageWarning ? '#ef4444' : undefined }}>
                {(t.batteryVoltage ?? 24).toFixed(1)} V
              </strong>
            </div>
            <div className="cl-metric-box">
              <span>AdBlue</span>
              <strong style={{ color: t.adblueWarning ? '#f59e0b' : undefined }}>{adbluePct}%</strong>
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}
