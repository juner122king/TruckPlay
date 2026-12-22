import { type ClockStyle, formatGameTime } from '../../../shared/format'
import type { MapLabel } from '../../maps/mapData'
import {
  autoReplyText,
  formatDistance,
  formatMoney,
  formatSignedMoney,
  formatTruckModelLabel,
  type MessagePayload,
  quickReplyText,
  type SimMessage,
  type TruckWearComponent,
} from '../../state/simulation'
import type { Strings } from '../../state/strings'
import { formatDuration, formatFuelRange, resolveLocalizedCity } from '../freight/freight'

export interface MessageFormatContext {
  strings: Strings
  mph: boolean
  clockStyle: ClockStyle
  isZh: boolean
  labels?: readonly MapLabel[]
}

export interface CardMetric {
  label: string
  value: string
  emphasis?: 'positive' | 'negative' | 'warn' | 'accent'
}

export interface FormattedMessageCard {
  headline?: string
  metrics: CardMetric[]
}

export interface FormattedMessage {
  body: string
  card?: FormattedMessageCard
}

function truckPartName(component: TruckWearComponent, strings: Strings): string {
  return strings.freight.inspection[component]
}

function formatDeadlineStamp(deadlineClock: number, strings: Strings, clockStyle: ClockStyle): string {
  const dayIdx = ((Math.floor(deadlineClock / 1440) % 7) + 7) % 7
  const day = strings.days[dayIdx] ?? ''
  const time = formatGameTime(deadlineClock, clockStyle)
  return day ? `${day} ${time}` : time
}

/** Formats a structured `MessagePayload` into dynamic localized prose + glanceable driving summary card. */
export function formatPayload(payload: MessagePayload, ctx: MessageFormatContext): FormattedMessage {
  const { strings, mph, clockStyle, isZh, labels } = ctx
  const ev = strings.messages.events
  const cl = strings.messages.cardLabels

  switch (payload.kind) {
    case 'job_assigned': {
      const from = resolveLocalizedCity(payload.sourceCity, labels, isZh)
      const to = resolveLocalizedCity(payload.destinationCity, labels, isZh)
      const deadline = formatDeadlineStamp(payload.deadlineClock, strings, clockStyle)
      const metrics: CardMetric[] = [
        { label: cl.cargo, value: payload.cargo },
        { label: cl.deadline, value: deadline, emphasis: 'accent' },
      ]
      if (typeof payload.income === 'number' && payload.income > 0) {
        metrics.push({ label: cl.income, value: formatMoney(payload.income, mph), emphasis: 'positive' })
      } else if (typeof payload.plannedDistanceKm === 'number' && payload.plannedDistanceKm > 0) {
        metrics.push({ label: cl.distance, value: formatDistance(payload.plannedDistanceKm, mph) })
      }
      return {
        body: ev.jobAssigned(from, to, payload.cargo, deadline),
        card: { headline: `${from} → ${to}`, metrics },
      }
    }

    case 'cargo_loaded': {
      const to = resolveLocalizedCity(payload.destinationCity, labels, isZh)
      return { body: ev.cargoLoaded(payload.cargo, to) }
    }

    case 'schedule_tight': {
      const buf = formatDuration(payload.bufferMinutes, isZh)
      return {
        body: ev.scheduleTight(buf),
        card: {
          metrics: [{ label: cl.buffer, value: buf, emphasis: 'warn' }],
        },
      }
    }

    case 'schedule_late': {
      const metrics: CardMetric[] =
        typeof payload.overdueMinutes === 'number' && payload.overdueMinutes > 0
          ? [{ label: cl.buffer, value: `-${formatDuration(payload.overdueMinutes, isZh)}`, emphasis: 'negative' }]
          : []
      return {
        body: ev.scheduleLate,
        card: metrics.length > 0 ? { metrics } : undefined,
      }
    }

    case 'cargo_damage':
      return {
        body: ev.cargoDamageSpike(payload.percent),
        card: {
          metrics: [{ label: cl.damage, value: `${payload.percent}%`, emphasis: 'negative' }],
        },
      }

    case 'job_delivered': {
      const from = resolveLocalizedCity(payload.sourceCity, labels, isZh)
      const to = resolveLocalizedCity(payload.destinationCity, labels, isZh)
      const dist = formatDistance(payload.distanceKm, mph)
      const income = formatMoney(payload.income, mph)
      const parkNote = payload.autoPark ? ev.autoParkNote : ev.manualParkNote
      return {
        body: ev.jobDeliveredReceipt(from, to, payload.cargo, dist, income, payload.earnedXp, parkNote),
        card: {
          headline: `${from} → ${to}`,
          metrics: [
            { label: cl.income, value: `+${income}`, emphasis: 'positive' },
            { label: cl.xp, value: `+${payload.earnedXp} XP`, emphasis: 'accent' },
            { label: cl.distance, value: dist },
          ],
        },
      }
    }

    case 'job_delivered_simple': {
      const from = resolveLocalizedCity(payload.sourceCity, labels, isZh)
      const to = resolveLocalizedCity(payload.destinationCity, labels, isZh)
      return {
        body: ev.jobDeliveredSimple(from, to, payload.cargo),
        card: {
          headline: `${from} → ${to}`,
          metrics: [{ label: cl.cargo, value: payload.cargo, emphasis: 'positive' }],
        },
      }
    }

    case 'job_cancelled': {
      const penalty = formatMoney(payload.penalty, mph)
      return {
        body: ev.jobCancelled(penalty),
        card: {
          headline: payload.cargo || strings.messages.threads.dispatch.name,
          metrics: [{ label: cl.penalty, value: `-${penalty}`, emphasis: 'negative' }],
        },
      }
    }

    case 'fine_ticket': {
      const offence = strings.messages.offences[payload.offenceCode] ?? strings.messages.offences.generic
      const amount = formatMoney(payload.amount, mph)
      return {
        body: ev.fineTicket(offence, amount),
        card: {
          headline: offence,
          metrics: [{ label: cl.fine, value: `-${amount}`, emphasis: 'negative' }],
        },
      }
    }

    case 'toll_paid': {
      const amount = formatMoney(payload.amount, mph)
      return {
        body: ev.tollPaid(amount),
        card: {
          metrics: [{ label: cl.toll, value: `-${amount}` }],
        },
      }
    }

    case 'ferry_ticket':
    case 'train_ticket': {
      const from = resolveLocalizedCity(payload.sourceCity || '--', labels, isZh)
      const to = resolveLocalizedCity(payload.destinationCity || '--', labels, isZh)
      const amount = formatMoney(payload.amount, mph)
      return {
        body: payload.kind === 'ferry_ticket' ? ev.ferryTicket(from, to, amount) : ev.trainTicket(from, to, amount),
        card: {
          headline: `${from} → ${to}`,
          metrics: [{ label: cl.fare, value: `-${amount}`, emphasis: 'accent' }],
        },
      }
    }

    case 'low_fuel': {
      const range = formatFuelRange(payload.fuelRangeKm, mph)
      return {
        body: ev.lowFuel(range),
        card: {
          metrics: [
            {
              label: cl.range,
              value: range,
              emphasis: payload.fuelRangeKm < 100 ? 'negative' : 'warn',
            },
          ],
        },
      }
    }

    case 'rest_soon': {
      const rem = formatDuration(payload.remainingMinutes, isZh)
      return {
        body: ev.restSoon(rem),
        card: {
          metrics: [{ label: cl.restLeft, value: rem, emphasis: 'warn' }],
        },
      }
    }

    case 'rest_overdue':
      return { body: ev.restOverdue }

    case 'air_pressure_low':
      return { body: payload.emergency ? ev.airPressureEmergency : ev.airPressureLow }

    case 'high_wear': {
      const part = truckPartName(payload.component, strings)
      const pct = `${payload.percent}%`
      return {
        body: ev.highWear(part, pct),
        card: {
          headline: part,
          metrics: [
            {
              label: cl.wear,
              value: pct,
              emphasis: payload.percent >= 35 ? 'negative' : 'warn',
            },
          ],
        },
      }
    }

    case 'trailer_wear': {
      const part = cl.trailerPart[payload.component]
      const pct = `${payload.percent}%`
      return {
        body: ev.trailerWear(part, pct),
        card: {
          headline: part,
          metrics: [{ label: cl.wear, value: pct, emphasis: 'warn' }],
        },
      }
    }

    case 'oil_pressure_warn':
      return { body: ev.oilPressureWarn }

    case 'water_temp_warn':
      return {
        body: ev.waterTempWarn(payload.tempC),
        card:
          typeof payload.tempC === 'number'
            ? {
                metrics: [{ label: '°C', value: `${payload.tempC}°C`, emphasis: 'negative' }],
              }
            : undefined,
      }

    case 'battery_warn':
      return {
        body: ev.batteryWarn(payload.voltage),
        card:
          typeof payload.voltage === 'number'
            ? {
                metrics: [{ label: 'V', value: `${payload.voltage.toFixed(1)}V`, emphasis: 'warn' }],
              }
            : undefined,
      }

    case 'adblue_low':
      return { body: ev.adblueLow }

    case 'rain_turning':
      return { body: ev.rainTurning }

    case 'rain_started':
      return { body: ev.rainStarted }

    case 'company_low_balance': {
      const bal = formatMoney(payload.balance, mph)
      const daily = payload.dailyRepayment > 0 ? formatMoney(payload.dailyRepayment, mph) : ''
      const metrics: CardMetric[] = [
        {
          label: cl.balance,
          value: bal,
          emphasis: payload.overdraft ? 'negative' : 'warn',
        },
      ]
      if (daily) {
        metrics.push({ label: cl.dailyLoan, value: `${daily}/d` })
      }
      return {
        body: payload.overdraft ? ev.companyOverdraft(bal, daily) : ev.companyLowBalance(bal, daily),
        card: {
          headline: payload.overdraft ? strings.messages.status.companyOverdraft : undefined,
          metrics,
        },
      }
    }

    case 'company_loan_change': {
      const daily = formatMoney(payload.dailyRepayment, mph)
      const paidOff = payload.change === 'paid_off'
      return {
        body: paidOff ? ev.companyLoanPaidOff(payload.activeLoans) : ev.companyLoanAdded(payload.activeLoans, daily),
        card: {
          headline: strings.messages.threads.company.name,
          metrics: [
            {
              label: cl.dailyLoan,
              value: payload.activeLoans > 0 ? `${daily}/d` : '0',
              emphasis: paidOff ? 'positive' : 'accent',
            },
          ],
        },
      }
    }

    case 'company_driver_report': {
      const net = formatSignedMoney(payload.netProfit, mph)
      const topNote =
        payload.topDriverId && payload.topCity
          ? ev.companyDriverTopNote(payload.topDriverId, resolveLocalizedCity(payload.topCity, labels, isZh))
          : undefined
      return {
        body: ev.companyDriverReport(payload.driverCount, net, topNote),
        card: {
          headline: cl.driverCount(payload.driverCount),
          metrics: [
            {
              label: cl.driverNet,
              value: net,
              emphasis: payload.netProfit >= 0 ? 'positive' : 'negative',
            },
          ],
        },
      }
    }

    case 'company_used_truck': {
      const model = payload.displayName?.trim() || formatTruckModelLabel(payload.model)
      if (payload.alertReason === 'removed') {
        return {
          body: ev.companyUsedTruckRemoved(model),
          card: {
            headline: model,
            metrics: [{ label: cl.price, value: formatMoney(payload.price, mph) }],
          },
        }
      }
      if (payload.alertReason === 'expiring') {
        return {
          body: ev.companyUsedTruckExpiring(model, formatDuration(360, isZh)),
          card: {
            headline: model,
            metrics: [
              { label: cl.price, value: formatMoney(payload.price, mph), emphasis: 'warn' },
              { label: cl.wear, value: `${payload.wearPercent}%` },
            ],
          },
        }
      }
      const price = formatMoney(payload.price, mph)
      const odo = formatDistance(payload.odometerKm, mph)
      return {
        body: ev.companyUsedTruck(model, price, payload.wearPercent, odo, Math.max(0, payload.offerCount - 1)),
        card: {
          headline: model,
          metrics: [
            { label: cl.price, value: price, emphasis: 'accent' },
            { label: cl.wear, value: `${payload.wearPercent}%`, emphasis: 'positive' },
            { label: cl.odometer, value: odo },
          ],
        },
      }
    }

    case 'convoy_joined':
      return { body: ev.convoyJoined }

    case 'convoy_busy':
      return { body: ev.convoyBusy(payload.nearbyCount) }

    case 'quick_reply':
      return { body: quickReplyText(payload.replyId, strings) }

    case 'auto_ack':
      return { body: autoReplyText(payload.replyId, strings) ?? '' }
  }
}

/** Resolves the dynamic localized content of a `SimMessage`, gracefully falling back to legacy `msg.body`. */
export function formatMessage(msg: SimMessage, ctx: MessageFormatContext): FormattedMessage {
  if (!msg.payload) return { body: msg.body }
  const formatted = formatPayload(msg.payload, ctx)
  return formatted.body ? formatted : { body: msg.body }
}

/** Formats persisted `actionState` into a localized summary (dynamically respecting `km`/`mi`). */
export function formatPersistedActionState(
  actionState: SimMessage['actionState'],
  mph: boolean,
  strings: Strings,
): string | null {
  if (!actionState) return null
  if (actionState.placeName) {
    if (typeof actionState.distanceMeters === 'number') {
      return strings.messages.actions.addedStopDistance(
        actionState.placeName,
        formatDistance(actionState.distanceMeters / 1000, mph),
      )
    }
    return strings.messages.actions.addedStop(actionState.placeName)
  }
  return actionState.summary ?? null
}
