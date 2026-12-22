import { formatDeadline } from '../../dashboard/destination'
import { useClockStyle } from '../../state/hooks'
import type { useLive } from '../../state/store'
import { useText } from '../../state/text'
import {
  type HosAdviceStatus,
  HOS_BREAK_TONES,
  calculateNetPayout,
  calculateRate,
  calculateRouteProgress,
  evaluateBuffer,
  formatArrivalTime,
  formatCargoMass,
  formatCurrency,
  formatDuration,
  splitValueUnit,
} from './freight'
import {
  AlertTriangleGlyph,
  CargoBoxGlyph,
  CheckCircleGlyph,
  ClockGlyph,
  CoffeeCupGlyph,
  RightChevronGlyph,
} from './glyphs'

export type FreightTab = 'dispatch' | 'inspection' | 'hos' | 'used'

interface WaybillViewProps {
  job: NonNullable<ReturnType<typeof useLive.getState>['job']>
  telemetry: NonNullable<ReturnType<typeof useLive.getState>['telemetry']>
  mph: boolean
  isZh: boolean
  distUnit: string
  gameTime: number
  cabNow: number
  cabOffset: number
  navSeconds: number
  navDistance: number
  trackedTripProgress: number
  displaySourceCity: string
  displaySourceCompany: string
  displayDestCity: string
  displayDestCompany: string
  hosRestDueText: string
  hosAdviceStatus: HosAdviceStatus
  nextBreakSubtitle: string
  onOpenTab: (tab: FreightTab) => void
}

export function WaybillView({
  job,
  telemetry,
  mph,
  isZh,
  distUnit,
  gameTime,
  cabNow,
  cabOffset,
  navSeconds,
  navDistance,
  trackedTripProgress,
  displaySourceCity,
  displaySourceCompany,
  displayDestCity,
  displayDestCompany,
  hosRestDueText,
  hosAdviceStatus,
  nextBreakSubtitle,
  onOpenTab,
}: WaybillViewProps) {
  const text = useText()
  const clockStyle = useClockStyle()

  const progress = calculateRouteProgress(job.plannedDistanceKm, navDistance, mph)
  const displayPercent = trackedTripProgress > 0 ? trackedTripProgress : progress.progressPercent
  const remainingDistKm = navDistance / 1000
  const remainingDistScale = mph ? 0.621371 : 1
  const remainingDistNum = Math.max(0, Math.round(remainingDistKm * remainingDistScale))
  const heroDistParts =
    navDistance > 0 ? { value: remainingDistNum.toLocaleString(), unit: distUnit } : { value: '--', unit: '' }

  const buffer = evaluateBuffer(job.deliveryTime, gameTime, navSeconds, isZh)
  const cargoMassText = formatCargoMass(job.cargoMass, mph)
  const rawDamage = telemetry.cargoDamage ?? 0
  const damagePercent = Math.round(rawDamage * 100)
  const netIncome = calculateNetPayout(job.income, rawDamage)
  const deduction = Math.max(0, job.income - netIncome)
  const netIncomeParts = splitValueUnit(formatCurrency(netIncome, mph))
  const grossPayoutText = formatCurrency(job.income, mph)
  const rateText = calculateRate(job.income, job.plannedDistanceKm, mph)
  const rateUnit = mph ? '$/mi' : '€/km'
  const damageText =
    damagePercent > 0 && deduction > 0 ? `${damagePercent}% (${formatCurrency(-deduction, mph)})` : `${damagePercent}%`

  const arrivalText = formatArrivalTime(cabNow, navSeconds, 0, text.days, clockStyle, isZh)
  const deadlineStr =
    job.deliveryTime > 0 ? formatDeadline(job.deliveryTime + cabOffset, cabNow, text.days, clockStyle) : '--'
  const bufferDurationText = formatDuration(Math.max(0, buffer.bufferMinutes), isZh)

  const statusPillClass = buffer.status === 'ample' ? 'good' : buffer.status === 'tight' ? 'warn' : 'bad'
  const statusLabel =
    buffer.status === 'ample'
      ? text.freight.waybill.timeAmple
      : buffer.status === 'tight'
        ? text.freight.waybill.timeTight
        : text.freight.waybill.timeLate

  const clampedPercent = Math.max(3, Math.min(100, displayPercent))
  const breakTone = HOS_BREAK_TONES[hosAdviceStatus]

  return (
    <div className="fr-waybill-layout">
      {/* Top Route Hero Card */}
      <article className="fr-module fr-wb-hero">
        <header className="fr-wb-hero-head">
          <div className="fr-wb-cargo-row">
            <span className={`fr-status-pill ${job.special ? 'warn' : job.cargoLoaded ? 'info' : 'neutral'}`}>
              {job.special
                ? text.freight.waybill.specialTransport
                : job.cargoLoaded
                  ? text.freight.waybill.statusInTransit
                  : text.freight.waybill.statusPickup}
            </span>
            <span className="fr-wb-cargo-inline">
              <CargoBoxGlyph size={20} />
              <span className="fr-wb-cargo-title">{job.cargo || text.freight.waybill.cargoLabel}</span>
              {cargoMassText !== '--' && (
                <>
                  <span className="fr-wb-dot" aria-hidden="true">
                    ·
                  </span>
                  <span className="fr-wb-cargo-weight">{cargoMassText}</span>
                </>
              )}
            </span>
          </div>

          <span className={`fr-status-pill ${statusPillClass}`}>
            {buffer.status === 'ample' && <CheckCircleGlyph size={16} />}
            {buffer.status === 'tight' && <ClockGlyph size={16} />}
            {buffer.status === 'late' && <AlertTriangleGlyph size={16} />}
            <span>{statusLabel}</span>
          </span>
        </header>

        <div className="fr-wb-hero-body">
          <div className="fr-wb-route">
            <div className="fr-city-node">
              <span className="fr-city-kicker">{text.pickup}</span>
              <div className="fr-city-name">{displaySourceCity}</div>
              {displaySourceCompany && <div className="fr-city-sub">{displaySourceCompany}</div>}
            </div>

            <div className="fr-wb-progress-col">
              <div
                className="fr-track-rail"
                role="progressbar"
                aria-label={text.freight.waybill.progress}
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={displayPercent}
              >
                <div className="fr-track-fill" style={{ width: `${clampedPercent}%` }} />
              </div>

              <div className="fr-wb-progress-meta">
                <strong>{displayPercent}%</strong>
                <span>
                  {progress.coveredText} / {progress.totalText}
                </span>
              </div>
            </div>

            <div className="fr-city-node end">
              <span className="fr-city-kicker">{text.delivery}</span>
              <div className="fr-city-name">{displayDestCity}</div>
              {displayDestCompany && <div className="fr-city-sub">{displayDestCompany}</div>}
            </div>
          </div>

          <div className="fr-wb-divider" aria-hidden="true" />

          <div className="fr-wb-remaining">
            <span className="fr-kicker">{text.freight.waybill.distanceLeft}</span>
            <div className="fr-metric-pair hero">
              <span className="fr-metric-val">{heroDistParts.value}</span>
              {heroDistParts.unit && <span className="fr-metric-unit">{heroDistParts.unit}</span>}
            </div>
          </div>
        </div>
      </article>

      {/* Bottom Twin Cards */}
      <div className="fr-waybill-deck">
        {/* Left Card: Schedule & Next Break */}
        <article className="fr-module fr-wb-schedule">
          <header className="fr-wb-card-head">
            <h2 className="fr-wb-arrival">{arrivalText}</h2>
            <span className="fr-wb-countdown">{buffer.remainingText}</span>
          </header>

          <div className="fr-wb-kv-grid">
            <div className="fr-wb-kv-item">
              <span className="fr-wb-kv-label">{text.freight.waybill.deadline}</span>
              <strong className="fr-wb-kv-val">{deadlineStr}</strong>
            </div>
            <div className="fr-wb-kv-item">
              <span className="fr-wb-kv-label">{text.freight.waybill.bufferTime}</span>
              <strong className={`fr-wb-kv-val tone-${statusPillClass}`}>{bufferDurationText}</strong>
            </div>
          </div>

          <button type="button" className={`fr-wb-break-btn tone-${breakTone}`} onClick={() => onOpenTab('hos')}>
            <div className="fr-wb-break-main">
              <div className="fr-wb-break-title">
                <CoffeeCupGlyph size={20} />
                <span>{text.freight.waybill.nextBreak}</span>
              </div>
              <div className="fr-wb-break-sub">{nextBreakSubtitle}</div>
            </div>
            <div className="fr-wb-break-end">
              <strong className={`fr-wb-break-time${breakTone !== 'neutral' ? ` tone-${breakTone}` : ''}`}>
                {hosRestDueText}
              </strong>
              <RightChevronGlyph size={18} />
            </div>
          </button>
        </article>

        {/* Right Card: Payout & Cargo Integrity */}
        <article className="fr-module fr-wb-finance">
          <header className="fr-wb-payout-head">
            <span className="fr-wb-kv-label">{text.freight.waybill.netPayout}</span>
            <div className={`fr-metric-pair payout${rawDamage > 0.05 ? ' tone-warn' : ' tone-good'}`}>
              {mph && netIncomeParts.unit === '$' && <span className="fr-metric-unit prefix">$</span>}
              <span className="fr-metric-val">{netIncomeParts.value}</span>
              {!mph && netIncomeParts.unit && <span className="fr-metric-unit">{netIncomeParts.unit}</span>}
            </div>
          </header>

          <dl className="fr-wb-list">
            <div>
              <dt>{text.freight.waybill.payout}</dt>
              <dd>{grossPayoutText}</dd>
            </div>
            <div>
              <dt>{mph ? text.freight.waybill.ratePerMi : text.freight.waybill.ratePerKm}</dt>
              <dd>{rateText === '--' ? '--' : `${rateText} ${rateUnit}`}</dd>
            </div>
            <div>
              <dt>{text.freight.waybill.cargoDamage}</dt>
              <dd className={rawDamage > 0.05 ? 'tone-bad' : rawDamage > 0 ? 'tone-warn' : 'tone-good'}>
                {damageText}
              </dd>
            </div>
          </dl>
        </article>
      </div>
    </div>
  )
}
