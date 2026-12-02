import { StatusKindGlyph } from '../components/ClusterGlyphs'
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
  const progress = totalM > 0 ? Math.max(0, Math.min(100, Math.round(((totalM - remM) / totalM) * 100))) : 0
  const dueMinutes = job?.active ? job.deliveryTime - t.gameTime : 0
  const late = dueMinutes < 0
  const cargoDamagePct = Math.round((t.cargoDamage ?? 0) * 100)
  const currency = isAts ? '$' : '€'

  return (
    <div className="cl-page-layout">
      <header className="cl-page-head">
        <div className="cl-page-head-titles">
          <div className="cl-section-kicker">{zh ? '货运任务详情' : 'ACTIVE DELIVERY'}</div>
          <div className="cl-section-title">{job?.active ? job.cargo : zh ? '自由驾驶模式' : 'Free Roam'}</div>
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

      {job?.active ? (
        <div className="cl-job-body">
          {/* Horizontal origin-to-destination route rail */}
          <div className="cl-job-rail">
            <div className="cl-job-endpoint">
              <span className="cl-job-role">{zh ? '起点' : 'ORIGIN'}</span>
              <strong>{job.sourceCity}</strong>
              <span className="cl-job-company">{job.sourceCompany}</span>
            </div>

            <div className="cl-job-track-col">
              <div className="cl-job-progress-meta">
                <span className="cl-job-pct">{progress}%</span>
                <span className="cl-job-rem">
                  {zh ? '剩余 ' : ''}
                  {formatDistance(remM, mph)}
                </span>
              </div>
              <div className="cl-job-progress-track">
                <div
                  className="cl-job-progress-fill"
                  style={{
                    transform: `scaleX(${(progress / 100).toFixed(4)})`,
                    background: settings.accentColor,
                  }}
                />
                <span
                  className="cl-job-progress-node"
                  style={{ left: `${progress}%`, borderColor: settings.accentColor }}
                  aria-hidden="true"
                />
              </div>
            </div>

            <div className="cl-job-endpoint cl-job-endpoint-right">
              <span className="cl-job-role">{zh ? '终点' : 'DESTINATION'}</span>
              <strong>{job.destinationCity}</strong>
              <span className="cl-job-company">{job.destinationCompany}</span>
            </div>
          </div>

          {/* Hairline-divided 5-column dispatch ledger */}
          <div className="cl-trip-ledger">
            <div className="cl-ledger-item">
              <span className="cl-trip-label">{zh ? '预计到达' : 'ETA'}</span>
              <strong className="cl-ledger-val">{formatDuration(t.navigationTime)}</strong>
            </div>

            <div className="cl-ledger-item">
              <span className="cl-trip-label">{zh ? '截止剩余' : 'Deadline'}</span>
              <strong className={`cl-ledger-val cl-ledger-status ${late ? 'cl-text-danger' : 'cl-text-good'}`}>
                <StatusKindGlyph kind={late ? 'danger' : 'success'} className="cl-ledger-svg" />
                <span>{late ? (zh ? '已超时' : 'LATE') : formatDuration(dueMinutes * 60)}</span>
              </strong>
            </div>

            <div className="cl-ledger-item">
              <span className="cl-trip-label">{zh ? '货物重量' : 'Cargo Mass'}</span>
              <strong className="cl-ledger-val">{(job.cargoMass / 1000).toFixed(1)} t</strong>
            </div>

            <div className="cl-ledger-item">
              <span className="cl-trip-label">{zh ? '任务报酬' : 'Income'}</span>
              <strong className="cl-ledger-val">
                {currency}
                {job.income.toLocaleString()}
              </strong>
            </div>

            <div className="cl-ledger-item">
              <span className="cl-trip-label">{zh ? '货损状态' : 'Cargo Damage'}</span>
              <strong className={`cl-ledger-val ${cargoDamagePct > 0 ? 'cl-text-warn' : 'cl-text-good'}`}>
                {cargoDamagePct}%
              </strong>
            </div>
          </div>
        </div>
      ) : (
        <div className="cl-job-empty">
          <div className="cl-job-empty-title">{zh ? '当前无进行中的货运任务' : 'No Active Delivery'}</div>
          <div className="cl-job-empty-sub">
            {zh
              ? '接取货运任务后，此处将实时显示起终点进度、货损与截止倒计时'
              : 'Accept a freight job to track cargo, deadline and delivery progress here'}
          </div>
        </div>
      )}
    </div>
  )
}
