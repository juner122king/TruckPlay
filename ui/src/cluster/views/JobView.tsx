import {
  type ClusterState,
  formatDistance,
  formatDuration,
  formatGearLabel,
  isZhLang,
  speedUnit,
  speedValue,
} from '../state/clusterStore'

interface Props {
  state: ClusterState
}

export function JobView({ state }: Props) {
  const { telemetry: t, job, settings, mph, isAts, language } = state
  const zh = isZhLang(language)
  const spd = speedValue(t.speed, mph)
  const gear = formatGearLabel(t)

  const totalM = (job?.plannedDistanceKm ?? 0) * 1000
  const remM = t.navigationDistance
  const progress =
    totalM > 0 ? Math.max(0, Math.min(100, Math.round(((totalM - remM) / totalM) * 100))) : 0
  const dueMinutes = job?.active ? job.deliveryTime - t.gameTime : 0
  const late = dueMinutes < 0
  const cargoDamagePct = Math.round((t.cargoDamage ?? 0) * 100)
  const currency = isAts ? '$' : '€'

  return (
    <div className="cl-service-layout">
      <div className="cl-service-head">
        <div>
          <div className="cl-section-kicker">{zh ? '货运任务详情' : 'ACTIVE DELIVERY'}</div>
          <div className="cl-section-title">
            {job?.active ? job.cargo : zh ? '当前无进行中的货运任务' : 'No Active Delivery'}
          </div>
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

      {job?.active ? (
        <div className="cl-job-body">
          <div className="cl-job-route-card">
            <div className="cl-job-endpoint">
              <span className="cl-job-role">{zh ? '起点' : 'ORIGIN'}</span>
              <strong>{job.sourceCity}</strong>
              <span className="cl-job-company">{job.sourceCompany}</span>
            </div>
            <div className="cl-job-progress-col">
              <div className="cl-job-progress-track">
                <div
                  className="cl-job-progress-fill"
                  style={{ width: `${progress}%`, background: settings.accentColor }}
                />
              </div>
              <div className="cl-job-progress-meta">
                <span>{progress}%</span>
                <span>{formatDistance(remM, mph)}</span>
              </div>
            </div>
            <div className="cl-job-endpoint cl-job-endpoint-right">
              <span className="cl-job-role">{zh ? '终点' : 'DESTINATION'}</span>
              <strong>{job.destinationCity}</strong>
              <span className="cl-job-company">{job.destinationCompany}</span>
            </div>
          </div>

          <div className="cl-job-stats">
            <div className="cl-trip-card">
              <span className="cl-trip-label">{zh ? '预计到达' : 'ETA'}</span>
              <strong className="cl-trip-value">{formatDuration(t.navigationTime)}</strong>
            </div>
            <div className="cl-trip-card">
              <span className="cl-trip-label">{zh ? '截止剩余' : 'Deadline'}</span>
              <strong className="cl-trip-value" style={{ color: late ? '#ef4444' : '#22c55e' }}>
                {late ? (zh ? '已超时' : 'LATE') : formatDuration(dueMinutes * 60)}
              </strong>
            </div>
            <div className="cl-trip-card">
              <span className="cl-trip-label">{zh ? '货物重量' : 'Cargo Mass'}</span>
              <strong className="cl-trip-value">{(job.cargoMass / 1000).toFixed(1)} t</strong>
            </div>
            <div className="cl-trip-card">
              <span className="cl-trip-label">{zh ? '任务报酬' : 'Income'}</span>
              <strong className="cl-trip-value">
                {currency}
                {job.income.toLocaleString()}
              </strong>
            </div>
            <div className="cl-trip-card">
              <span className="cl-trip-label">{zh ? '货损' : 'Damage'}</span>
              <strong className="cl-trip-value" style={{ color: cargoDamagePct > 0 ? '#f59e0b' : '#22c55e' }}>
                {cargoDamagePct}%
              </strong>
            </div>
          </div>
        </div>
      ) : (
        <div className="cl-job-empty">
          <div className="cl-job-empty-title">{zh ? '自由驾驶模式' : 'Free Roam Mode'}</div>
          <div className="cl-job-empty-sub">
            {zh ? '接取货运任务后，此处将实时显示路线进度、货损与截止倒计时' : 'Accept a freight job to track cargo, deadline and delivery progress here'}
          </div>
        </div>
      )}
    </div>
  )
}
