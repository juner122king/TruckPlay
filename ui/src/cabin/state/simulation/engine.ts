import { type ClockStyle, formatGameTime } from '../../../shared/format'
import {
  cabClock,
  type CompanySnapshot,
  GAMEPLAY_EVENT_FERRY_USED,
  GAMEPLAY_EVENT_FINED,
  GAMEPLAY_EVENT_JOB_CANCELLED,
  GAMEPLAY_EVENT_JOB_DELIVERED,
  GAMEPLAY_EVENT_TOLLGATE_PAID,
  GAMEPLAY_EVENT_TRAIN_USED,
  GAMEPLAY_FLAG_AUTO_PARK,
  type GameplayEvent,
  type GameWeather,
  type JobInfo,
  type Telemetry,
} from '../../../shared/host'
import {
  evaluateBuffer,
  evaluateWear,
  formatDuration,
  formatFuelRange,
  resolveLocalizedCity,
} from '../../apps/freight/freight'
import {
  remainingOfferMinutes,
  resolveOfferPermanentWear,
  resolveOfferStars,
  resolveOfferTitle,
  useUsedTrucks,
} from '../../apps/freight/usedTrucks'
import type { Strings } from '../strings'
import type {
  BannerItem,
  LogbookEntry,
  MessageAlertTone,
  QuickReplyId,
  SimMessage,
  ThreadId,
  TrailerWearComponent,
  TruckWearComponent,
} from './types'

export const MAX_MESSAGES_PER_THREAD = 60
export const MAX_MESSAGES_TOTAL = 200
export const MAX_LOGBOOK_DAYS = 30
export const MAX_BANNER_QUEUE = 4
const DAMAGE_COOLDOWN_MS = 60_000
const CONVOY_BUSY_COOLDOWN_MS = 300_000
const JOB_CLEAR_GRACE_MS = 2000
const CURATED_USED_TRUCK_MAX_WEAR = 0.18
const SEEN_USED_TRUCKS_LIMIT = 80

export interface RuntimeTracker {
  lastJobKey: string | null
  lastCargoLoaded: boolean
  lastJobSnapshot: JobInfo | null
  pendingClearedJob: { job: JobInfo; clearedAtMs: number; gameTime: number; cabNow: number } | null
  resolvedJobKeys: Set<string>
  lastDamageReported: number
  lastDamageAtMs: number
  tightAlertedJobKey: string | null
  lateAlertedJobKey: string | null
  lowFuelAlerted: boolean
  sawPositiveRestStop: boolean
  restSoonAlerted: boolean
  restOverdueAlerted: boolean
  airWarningAlerted: boolean
  airEmergencyAlerted: boolean
  oilWarnAlerted: boolean
  waterWarnAlerted: boolean
  batteryWarnAlerted: boolean
  adblueWarnAlerted: boolean
  highWearAlerted: boolean
  trailerWearAlerted: boolean
  lastWeatherSky: 'clear' | 'rain' | null
  rainAlertedThisShower: boolean
  rainAlertedAtGameTime: number | null
  lastTmpActive: boolean
  lastNearbySurgeAtMs: number
  companyBaselineSet: boolean
  bankOverdraftAlerted: boolean
  bankLowBalanceAlerted: boolean
  lastLoanCount: number
  lastDriverProfits: Map<string, number | null>
  seenUsedTruckIds: Set<string>
  seq: number
}

export function createInitialTracker(): RuntimeTracker {
  return {
    lastJobKey: null,
    lastCargoLoaded: false,
    lastJobSnapshot: null,
    pendingClearedJob: null,
    resolvedJobKeys: new Set(),
    lastDamageReported: 0,
    lastDamageAtMs: 0,
    tightAlertedJobKey: null,
    lateAlertedJobKey: null,
    lowFuelAlerted: false,
    sawPositiveRestStop: false,
    restSoonAlerted: false,
    restOverdueAlerted: false,
    airWarningAlerted: false,
    airEmergencyAlerted: false,
    oilWarnAlerted: false,
    waterWarnAlerted: false,
    batteryWarnAlerted: false,
    adblueWarnAlerted: false,
    highWearAlerted: false,
    trailerWearAlerted: false,
    lastWeatherSky: null,
    rainAlertedThisShower: false,
    rainAlertedAtGameTime: null,
    lastTmpActive: false,
    lastNearbySurgeAtMs: 0,
    companyBaselineSet: false,
    bankOverdraftAlerted: false,
    bankLowBalanceAlerted: false,
    lastLoanCount: 0,
    lastDriverProfits: new Map(),
    seenUsedTruckIds: new Set(),
    seq: 0,
  }
}

export function nextMessageId(tracker: RuntimeTracker, prefix: string): string {
  tracker.seq += 1
  return `${prefix}-${Date.now()}-${tracker.seq}`
}

export function jobIdentity(
  job: Pick<
    JobInfo,
    'sourceCity' | 'sourceCompany' | 'destinationCity' | 'destinationCompany' | 'cargo' | 'deliveryTime'
  >,
): string {
  return `${job.sourceCity}|${job.sourceCompany}|${job.destinationCity}|${job.destinationCompany}|${job.cargo}|${job.deliveryTime}`
}

export function formatMoney(amount: number, mph: boolean): string {
  const rounded = Math.round(amount)
  if (rounded < 0) {
    const abs = Math.abs(rounded).toLocaleString()
    return mph ? `-$${abs}` : `-${abs} €`
  }
  return mph ? `$${rounded.toLocaleString()}` : `${rounded.toLocaleString()} €`
}

export function formatSignedMoney(amount: number, mph: boolean): string {
  const rounded = Math.round(amount)
  if (rounded > 0) return `+${formatMoney(rounded, mph)}`
  return formatMoney(rounded, mph)
}

export function formatDistance(km: number, mph: boolean): string {
  const value = mph ? km * 0.621371 : km
  return `${Math.round(value).toLocaleString()} ${mph ? 'mi' : 'km'}`
}

export function isChinese(strings: Strings): boolean {
  return strings.locale.toLowerCase().startsWith('zh')
}

export function clockStyleFor(hours24: boolean, strings: Strings): ClockStyle {
  return hours24 ? { hours24: true, period: null } : { hours24: false, period: strings.timeOfDay }
}

const BRAND_UPPER = new Set([
  'daf',
  'man',
  'iveco',
  'volvo',
  'scania',
  'renault',
  'mercedes',
  'mack',
  'kenworth',
  'peterbilt',
  'freightliner',
  'westernstar',
  'international',
])

export function formatTruckModelLabel(model: string): string {
  const stripped = model.replace(/^vehicle\./, '')
  const parts = stripped.split(/[._]+/).filter(Boolean)
  if (parts.length === 0) return model
  return parts
    .map((p, idx) => {
      const lower = p.toLowerCase()
      if (idx === 0 && (lower === 'daf' || lower === 'man')) return lower.toUpperCase()
      if (idx === 0 && BRAND_UPPER.has(lower)) return lower.charAt(0).toUpperCase() + lower.slice(1)
      if (/^[a-z]{1,2}\d*$/i.test(p)) return p.toUpperCase()
      return p.charAt(0).toUpperCase() + p.slice(1)
    })
    .join(' ')
}

export function quickReplyText(replyId: QuickReplyId, strings: Strings): string {
  const q = strings.messages.quickReplies
  switch (replyId) {
    case 'ack_on_way':
      return q.ackOnWay
    case 'plan_rest':
      return q.planRest
    case 'eta_update':
      return q.etaUpdate
    case 'call_shipper':
      return q.callShipper
    case 'find_fuel':
      return q.findFuel
    case 'find_rest':
      return q.findRest
    case 'find_service':
      return q.findService
    case 'call_roadside':
      return q.callRoadside
    case 'confirm_fine':
      return q.confirmFine
    case 'view_logbook':
      return q.viewLogbook
    case 'call_bank':
      return q.callBank
    case 'open_used_trucks':
      return q.openUsedTrucks
    case 'check_company_ok':
      return q.checkCompanyOk
    case 'drive_safe':
      return q.driveSafe
  }
}

export function autoReplyText(replyId: QuickReplyId, strings: Strings): string | null {
  const r = strings.messages.autoReplies
  switch (replyId) {
    case 'ack_on_way':
      return r.ackOnWay
    case 'plan_rest':
      return r.planRest
    case 'eta_update':
      return r.etaUpdate
    case 'confirm_fine':
      return r.confirmFine
    case 'check_company_ok':
      return r.checkCompanyOk
    case 'drive_safe':
      return r.driveSafe
    default:
      return null
  }
}

export function appendMessages(existing: readonly SimMessage[], incoming: readonly SimMessage[]): SimMessage[] {
  if (incoming.length === 0) return [...existing]
  const combined = [...existing, ...incoming]
  const perThreadCount = new Map<ThreadId, number>()
  const keptReversed: SimMessage[] = []
  for (let i = combined.length - 1; i >= 0; i--) {
    const msg = combined[i]
    const count = perThreadCount.get(msg.thread) ?? 0
    if (count >= MAX_MESSAGES_PER_THREAD) continue
    perThreadCount.set(msg.thread, count + 1)
    keptReversed.push(msg)
    if (keptReversed.length >= MAX_MESSAGES_TOTAL) break
  }
  return keptReversed.reverse()
}

export function pruneLogbook(existing: readonly LogbookEntry[], incoming: readonly LogbookEntry[]): LogbookEntry[] {
  if (incoming.length === 0) return [...existing]
  const combined = [...existing, ...incoming]
  let maxDay = 0
  for (const entry of combined) {
    if (entry.gameDay > maxDay) maxDay = entry.gameDay
  }
  const minDay = Math.max(0, maxDay - (MAX_LOGBOOK_DAYS - 1))
  return combined.filter((entry) => entry.gameDay >= minDay)
}

export function countUnread(messages: readonly SimMessage[]): number {
  let count = 0
  for (const m of messages) {
    if (!m.read && m.sender === 'them') count += 1
  }
  return count
}

export function countUnreadByThread(messages: readonly SimMessage[]): Record<ThreadId, number> {
  const counts: Record<ThreadId, number> = { dispatch: 0, traffic: 0, fleet: 0, company: 0, convoy: 0 }
  for (const m of messages) {
    if (!m.read && m.sender === 'them') counts[m.thread] += 1
  }
  return counts
}

function toneRank(tone: MessageAlertTone | null | undefined): number {
  switch (tone) {
    case 'critical':
      return 3
    case 'warning':
      return 2
    case 'info':
    case 'success':
      return 1
    default:
      return 0
  }
}

/**
 * Merges incoming high-priority banners into a bounded priority queue without losing simultaneous alerts.
 * Critical alerts preempt a non-critical active banner (pushing the displaced banner behind them rather than dropping it).
 */
export function enqueueBanners(existing: readonly BannerItem[], incoming: readonly BannerItem[]): BannerItem[] {
  if (incoming.length === 0) return [...existing]
  const queue = [...existing]

  for (const item of incoming) {
    const existingIdx = queue.findIndex(
      (q) => q.id === item.id || (q.thread === item.thread && q.kind !== undefined && q.kind === item.kind),
    )
    if (existingIdx >= 0) {
      queue[existingIdx] = item
      continue
    }

    if (queue.length === 0) {
      queue.push(item)
      continue
    }

    const head = queue[0]
    if (toneRank(item.alertTone) > toneRank(head.alertTone) && item.alertTone === 'critical') {
      queue.unshift(item)
    } else {
      const rest = [...queue.slice(1), item]
      rest.sort((a, b) => toneRank(b.alertTone) - toneRank(a.alertTone) || b.shownAt - a.shownAt)
      queue.splice(1, queue.length - 1, ...rest)
    }
  }

  return queue.slice(0, MAX_BANNER_QUEUE)
}

export function toBannerItem(msg: SimMessage, strings: Strings, nowMs: number): BannerItem {
  return {
    id: msg.id,
    thread: msg.thread,
    title: strings.messages.events.bannerTitle(strings.messages.threads[msg.thread].name),
    body: msg.body,
    gameTime: msg.gameTime,
    shownAt: nowMs,
    kind: msg.kind,
    alertTone: msg.alertTone ?? null,
    action: msg.action,
    payload: msg.payload,
  }
}

function clampUnit(value: number | undefined): number {
  return typeof value === 'number' && Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : 0
}

export function evaluateJobIngestion(
  tracker: RuntimeTracker,
  job: JobInfo,
  telemetry: Telemetry | null,
  clockShift: number,
  clockStyle: ClockStyle,
  strings: Strings,
  nowMs: number,
): SimMessage[] {
  const isZh = isChinese(strings)
  const cabNow = telemetry ? cabClock(telemetry, clockShift) : clockShift
  const cabOffset = telemetry ? cabNow - telemetry.gameTime : clockShift
  const newMessages: SimMessage[] = []

  if (!job.active) {
    if (tracker.lastJobSnapshot && tracker.lastJobKey && !tracker.resolvedJobKeys.has(tracker.lastJobKey)) {
      tracker.pendingClearedJob = {
        job: tracker.lastJobSnapshot,
        clearedAtMs: nowMs,
        gameTime: telemetry?.gameTime ?? 0,
        cabNow,
      }
    }
    tracker.lastJobKey = null
    tracker.lastCargoLoaded = false
    tracker.lastJobSnapshot = null
    tracker.lastDamageReported = 0
    return newMessages
  }

  tracker.pendingClearedJob = null
  const key = jobIdentity(job)
  const from = resolveLocalizedCity(job.sourceCity, undefined, isZh)
  const to = resolveLocalizedCity(job.destinationCity, undefined, isZh)
  const cargo = job.cargo || strings.freight.waybill.cargoLabel

  if (tracker.lastJobKey !== key) {
    tracker.lastJobKey = key
    tracker.lastCargoLoaded = job.cargoLoaded
    tracker.lastJobSnapshot = job
    tracker.lastDamageReported = Math.round((telemetry?.cargoDamage ?? 0) * 100)
    tracker.lastDamageAtMs = nowMs
    tracker.tightAlertedJobKey = null
    tracker.lateAlertedJobKey = null

    const deadlineClock = job.deliveryTime + cabOffset
    const deadlineDay = strings.days[((Math.floor(deadlineClock / 1440) % 7) + 7) % 7] ?? ''
    const deadlineTime = formatGameTime(deadlineClock, clockStyle)
    const deadlineStr = deadlineDay ? `${deadlineDay} ${deadlineTime}` : deadlineTime

    newMessages.push({
      id: nextMessageId(tracker, 'job'),
      thread: 'dispatch',
      sender: 'them',
      body: strings.messages.events.jobAssigned(from, to, cargo, deadlineStr),
      gameTime: cabNow,
      createdAt: nowMs,
      read: false,
      priority: 'high',
      kind: 'job_assigned',
      alertTone: 'info',
      payload: {
        kind: 'job_assigned',
        sourceCity: job.sourceCity,
        destinationCity: job.destinationCity,
        cargo,
        deadlineClock,
        income: job.income > 0 ? job.income : undefined,
        plannedDistanceKm: job.plannedDistanceKm > 0 ? job.plannedDistanceKm : undefined,
      },
      action: { kind: 'openApp', app: 'freight' },
    })
  } else {
    tracker.lastJobSnapshot = job
    if (!tracker.lastCargoLoaded && job.cargoLoaded) {
      tracker.lastCargoLoaded = true
      newMessages.push({
        id: nextMessageId(tracker, 'load'),
        thread: 'dispatch',
        sender: 'them',
        body: strings.messages.events.cargoLoaded(cargo, to),
        gameTime: cabNow,
        createdAt: nowMs,
        read: false,
        priority: 'high',
        kind: 'cargo_loaded',
        alertTone: 'info',
        payload: {
          kind: 'cargo_loaded',
          cargo,
          destinationCity: job.destinationCity,
        },
        action: { kind: 'openApp', app: 'freight' },
      })
    }
  }

  return newMessages
}

export function evaluateTelemetryIngestion(
  tracker: RuntimeTracker,
  telemetry: Telemetry,
  job: JobInfo | null,
  clockShift: number,
  mph: boolean,
  strings: Strings,
  nowMs: number,
): { messages: SimMessage[] | null; logs: LogbookEntry[] | null } {
  let newMessages: SimMessage[] | null = null
  let newLogs: LogbookEntry[] | null = null
  let cabNowCached: number | undefined
  let isZhCached: boolean | undefined
  const getCabNow = () => (cabNowCached ??= cabClock(telemetry, clockShift))
  const getIsZh = () => (isZhCached ??= isChinese(strings))
  const pushMessage = (msg: SimMessage) => {
    if (!newMessages) newMessages = [msg]
    else newMessages.push(msg)
  }
  const pushLog = (log: LogbookEntry) => {
    if (!newLogs) newLogs = [log]
    else newLogs.push(log)
  }

  // Fallback delivery recording when job cleared and no gameplayEvent arrived (older plugin).
  if (tracker.pendingClearedJob && nowMs - tracker.pendingClearedJob.clearedAtMs >= JOB_CLEAR_GRACE_MS) {
    const pending = tracker.pendingClearedJob
    const key = jobIdentity(pending.job)
    tracker.pendingClearedJob = null
    if (!tracker.resolvedJobKeys.has(key) && pending.job.cargoLoaded) {
      tracker.resolvedJobKeys.add(key)
      const isZh = getIsZh()
      const from = resolveLocalizedCity(pending.job.sourceCity, undefined, isZh)
      const to = resolveLocalizedCity(pending.job.destinationCity, undefined, isZh)
      const cargo = pending.job.cargo || strings.freight.waybill.cargoLabel
      pushMessage({
        id: nextMessageId(tracker, 'done-fb'),
        thread: 'dispatch',
        sender: 'them',
        body: strings.messages.events.jobDeliveredSimple(from, to, cargo),
        gameTime: getCabNow(),
        createdAt: nowMs,
        read: false,
        priority: 'high',
        kind: 'job_delivered_simple',
        alertTone: 'success',
        payload: {
          kind: 'job_delivered_simple',
          sourceCity: pending.job.sourceCity,
          destinationCity: pending.job.destinationCity,
          cargo,
        },
        action: { kind: 'openApp', app: 'calendar' },
      })
      pushLog({
        id: nextMessageId(tracker, 'log-fb'),
        kind: 'delivered',
        gameDay: Math.max(0, Math.floor(pending.cabNow / 1440)),
        gameTime: pending.cabNow,
        cargo,
        cargoMass: pending.job.cargoMass,
        sourceCity: pending.job.sourceCity,
        sourceCompany: pending.job.sourceCompany,
        destinationCity: pending.job.destinationCity,
        destinationCompany: pending.job.destinationCompany,
        distanceKm: pending.job.plannedDistanceKm,
        income: pending.job.income,
        onTime: pending.gameTime <= pending.job.deliveryTime,
      })
    }
  }

  // Active job schedule & cargo damage checks (primitive fast-path before allocating strings/objects)
  if (job?.active) {
    if (job.deliveryTime > 0 && telemetry.gameTime > 0) {
      const windowMinutes = job.deliveryTime - telemetry.gameTime
      const navMinutes = Math.ceil(Math.max(0, telemetry.navigationTime) / 60)
      const bufferMinutes = windowMinutes - navMinutes
      if (windowMinutes <= 0 || bufferMinutes < 0) {
        const key = jobIdentity(job)
        if (tracker.lateAlertedJobKey !== key) {
          tracker.lateAlertedJobKey = key
          tracker.tightAlertedJobKey = key
          pushMessage({
            id: nextMessageId(tracker, 'late'),
            thread: 'dispatch',
            sender: 'them',
            body: strings.messages.events.scheduleLate,
            gameTime: getCabNow(),
            createdAt: nowMs,
            read: false,
            priority: 'high',
            kind: 'schedule_late',
            alertTone: 'critical',
            payload: {
              kind: 'schedule_late',
              overdueMinutes: Math.max(0, Math.round(-bufferMinutes)),
            },
            action: { kind: 'callContact', target: 'receiver' },
            secondaryAction: { kind: 'openApp', app: 'freight' },
          })
        }
      } else if (bufferMinutes <= 75 && telemetry.navigationTime > 0) {
        const key = jobIdentity(job)
        if (tracker.tightAlertedJobKey !== key) {
          tracker.tightAlertedJobKey = key
          const buffer = evaluateBuffer(job.deliveryTime, telemetry.gameTime, telemetry.navigationTime, getIsZh())
          const clampedBuf = Math.max(0, Math.round(buffer.bufferMinutes))
          pushMessage({
            id: nextMessageId(tracker, 'tight'),
            thread: 'dispatch',
            sender: 'them',
            body: strings.messages.events.scheduleTight(formatDuration(clampedBuf, getIsZh())),
            gameTime: getCabNow(),
            createdAt: nowMs,
            read: false,
            priority: 'high',
            kind: 'schedule_tight',
            alertTone: 'warning',
            payload: { kind: 'schedule_tight', bufferMinutes: clampedBuf },
            action: { kind: 'openApp', app: 'freight' },
            secondaryAction: { kind: 'callContact', target: 'receiver' },
          })
        }
      }
    }

    const dmgPercent = Math.round((telemetry.cargoDamage ?? 0) * 100)
    if (dmgPercent >= tracker.lastDamageReported + 2 && nowMs - tracker.lastDamageAtMs >= DAMAGE_COOLDOWN_MS) {
      tracker.lastDamageReported = dmgPercent
      tracker.lastDamageAtMs = nowMs
      pushMessage({
        id: nextMessageId(tracker, 'dmg'),
        thread: 'dispatch',
        sender: 'them',
        body: strings.messages.events.cargoDamageSpike(dmgPercent),
        gameTime: getCabNow(),
        createdAt: nowMs,
        read: false,
        priority: 'high',
        kind: 'cargo_damage',
        alertTone: 'critical',
        payload: { kind: 'cargo_damage', percent: dmgPercent },
        action: { kind: 'openApp', app: 'freight' },
      })
    }
  }

  // Vehicle / Fleet alerts only when truck electrics are powered on
  if (telemetry.electricEnabled) {
    // 1. Low fuel with hysteresis (< 250 km triggers, >= 400 km resets)
    if (telemetry.fuelRange > 0 && telemetry.fuelRange < 250) {
      if (!tracker.lowFuelAlerted) {
        tracker.lowFuelAlerted = true
        const roundedRange = Math.round(telemetry.fuelRange)
        pushMessage({
          id: nextMessageId(tracker, 'fuel'),
          thread: 'fleet',
          sender: 'them',
          body: strings.messages.events.lowFuel(formatFuelRange(telemetry.fuelRange, mph)),
          gameTime: getCabNow(),
          createdAt: nowMs,
          read: false,
          priority: 'high',
          kind: 'low_fuel',
          alertTone: roundedRange < 100 ? 'critical' : 'warning',
          payload: { kind: 'low_fuel', fuelRangeKm: roundedRange },
          action: { kind: 'addStop', stopType: 'fuel' },
          secondaryAction:
            roundedRange < 100
              ? { kind: 'callContact', target: 'roadside', suggestedAction: 'roadsideEmergencyRefuel' }
              : undefined,
        })
      }
    } else if (telemetry.fuelRange >= 400) {
      tracker.lowFuelAlerted = false
    }

    // 2. Fatigue / HOS
    const restMin = telemetry.nextRestStop
    if (restMin !== undefined) {
      if (restMin > 0) tracker.sawPositiveRestStop = true
      if (restMin > 180) {
        tracker.restSoonAlerted = false
        tracker.restOverdueAlerted = false
      } else if (restMin > 60) {
        tracker.restOverdueAlerted = false
      }

      if (restMin > 0 && restMin <= 90 && !tracker.restSoonAlerted) {
        tracker.restSoonAlerted = true
        const clampedRest = Math.round(restMin)
        pushMessage({
          id: nextMessageId(tracker, 'rest-soon'),
          thread: 'fleet',
          sender: 'them',
          body: strings.messages.events.restSoon(formatDuration(clampedRest, getIsZh())),
          gameTime: getCabNow(),
          createdAt: nowMs,
          read: false,
          priority: 'high',
          kind: 'rest_soon',
          alertTone: 'warning',
          payload: { kind: 'rest_soon', remainingMinutes: clampedRest },
          action: { kind: 'addStop', stopType: 'rest' },
        })
      } else if (
        restMin <= 0 &&
        tracker.sawPositiveRestStop &&
        telemetry.engineEnabled &&
        !tracker.restOverdueAlerted
      ) {
        tracker.restOverdueAlerted = true
        tracker.restSoonAlerted = true
        pushMessage({
          id: nextMessageId(tracker, 'rest-overdue'),
          thread: 'fleet',
          sender: 'them',
          body: strings.messages.events.restOverdue,
          gameTime: getCabNow(),
          createdAt: nowMs,
          read: false,
          priority: 'high',
          kind: 'rest_overdue',
          alertTone: 'critical',
          payload: { kind: 'rest_overdue' },
          action: { kind: 'addStop', stopType: 'rest' },
        })
      }
    }

    // 3. Engine-running critical dashboard warnings (strictly guarded by engineEnabled to avoid ignition-only false alarms)
    if (telemetry.engineEnabled) {
      if (telemetry.brakeAirPressureEmergency) {
        if (!tracker.airEmergencyAlerted) {
          tracker.airEmergencyAlerted = true
          tracker.airWarningAlerted = true
          pushMessage({
            id: nextMessageId(tracker, 'air-emerg'),
            thread: 'fleet',
            sender: 'them',
            body: strings.messages.events.airPressureEmergency,
            gameTime: getCabNow(),
            createdAt: nowMs,
            read: false,
            priority: 'high',
            kind: 'air_pressure_low',
            alertTone: 'critical',
            payload: { kind: 'air_pressure_low', emergency: true },
            action: { kind: 'callContact', target: 'roadside', suggestedAction: 'roadsideTowToService' },
            secondaryAction: { kind: 'addStop', stopType: 'service' },
          })
        }
      } else {
        tracker.airEmergencyAlerted = false
        if (telemetry.brakeAirPressureWarning) {
          if (!tracker.airWarningAlerted) {
            tracker.airWarningAlerted = true
            pushMessage({
              id: nextMessageId(tracker, 'air'),
              thread: 'fleet',
              sender: 'them',
              body: strings.messages.events.airPressureLow,
              gameTime: getCabNow(),
              createdAt: nowMs,
              read: false,
              priority: 'high',
              kind: 'air_pressure_low',
              alertTone: 'critical',
              payload: { kind: 'air_pressure_low', emergency: false },
              action: { kind: 'callContact', target: 'roadside', suggestedAction: 'roadsideTowToService' },
            })
          }
        } else {
          tracker.airWarningAlerted = false
        }
      }

      if (telemetry.oilPressureWarning) {
        if (!tracker.oilWarnAlerted) {
          tracker.oilWarnAlerted = true
          pushMessage({
            id: nextMessageId(tracker, 'oil'),
            thread: 'fleet',
            sender: 'them',
            body: strings.messages.events.oilPressureWarn,
            gameTime: getCabNow(),
            createdAt: nowMs,
            read: false,
            priority: 'high',
            kind: 'oil_pressure_warn',
            alertTone: 'critical',
            payload: { kind: 'oil_pressure_warn' },
            action: { kind: 'addStop', stopType: 'service' },
            secondaryAction: { kind: 'callContact', target: 'roadside', suggestedAction: 'roadsideTowToService' },
          })
        }
      } else {
        tracker.oilWarnAlerted = false
      }

      if (telemetry.waterTemperatureWarning) {
        if (!tracker.waterWarnAlerted) {
          tracker.waterWarnAlerted = true
          const tempC =
            typeof telemetry.waterTemperature === 'number' && Number.isFinite(telemetry.waterTemperature)
              ? Math.round(telemetry.waterTemperature)
              : undefined
          pushMessage({
            id: nextMessageId(tracker, 'water'),
            thread: 'fleet',
            sender: 'them',
            body: strings.messages.events.waterTempWarn(tempC),
            gameTime: getCabNow(),
            createdAt: nowMs,
            read: false,
            priority: 'high',
            kind: 'water_temp_warn',
            alertTone: 'critical',
            payload: { kind: 'water_temp_warn', tempC },
            action: { kind: 'addStop', stopType: 'service' },
            secondaryAction: { kind: 'callContact', target: 'roadside', suggestedAction: 'roadsideTowToService' },
          })
        }
      } else {
        tracker.waterWarnAlerted = false
      }

      if (telemetry.batteryVoltageWarning) {
        if (!tracker.batteryWarnAlerted) {
          tracker.batteryWarnAlerted = true
          const voltage =
            typeof telemetry.batteryVoltage === 'number' && Number.isFinite(telemetry.batteryVoltage)
              ? Number(telemetry.batteryVoltage.toFixed(1))
              : undefined
          pushMessage({
            id: nextMessageId(tracker, 'battery'),
            thread: 'fleet',
            sender: 'them',
            body: strings.messages.events.batteryWarn(voltage),
            gameTime: getCabNow(),
            createdAt: nowMs,
            read: false,
            priority: 'high',
            kind: 'battery_warn',
            alertTone: 'warning',
            payload: { kind: 'battery_warn', voltage },
            action: { kind: 'addStop', stopType: 'service' },
          })
        }
      } else {
        tracker.batteryWarnAlerted = false
      }

      if (telemetry.adblueWarning) {
        if (!tracker.adblueWarnAlerted) {
          tracker.adblueWarnAlerted = true
          pushMessage({
            id: nextMessageId(tracker, 'adblue'),
            thread: 'fleet',
            sender: 'them',
            body: strings.messages.events.adblueLow,
            gameTime: getCabNow(),
            createdAt: nowMs,
            read: false,
            priority: 'high',
            kind: 'adblue_low',
            alertTone: 'warning',
            payload: { kind: 'adblue_low' },
            action: { kind: 'addStop', stopType: 'fuel' },
          })
        }
      } else {
        tracker.adblueWarnAlerted = false
      }
    } else {
      if (!telemetry.brakeAirPressureWarning) tracker.airWarningAlerted = false
      if (!telemetry.brakeAirPressureEmergency) tracker.airEmergencyAlerted = false
    }

    // 4. Truck component wear (>= 20% triggers, < 12% resets)
    const wEng = clampUnit(telemetry.wearEngine)
    const wTrn = clampUnit(telemetry.wearTransmission)
    const wCab = clampUnit(telemetry.wearCabin)
    const wChs = clampUnit(telemetry.wearChassis)
    const wWhl = clampUnit(telemetry.wearWheels)
    const maxWear = Math.max(wEng, wTrn, wCab, wChs, wWhl)
    if (maxWear >= 0.2) {
      if (!tracker.highWearAlerted) {
        tracker.highWearAlerted = true
        let worstKey: TruckWearComponent = 'engine'
        let worstName = strings.freight.inspection.engine
        let worstFrac = wEng
        if (wTrn > worstFrac) {
          worstKey = 'transmission'
          worstName = strings.freight.inspection.transmission
          worstFrac = wTrn
        }
        if (wCab > worstFrac) {
          worstKey = 'cabin'
          worstName = strings.freight.inspection.cabin
          worstFrac = wCab
        }
        if (wChs > worstFrac) {
          worstKey = 'chassis'
          worstName = strings.freight.inspection.chassis
          worstFrac = wChs
        }
        if (wWhl > worstFrac) {
          worstKey = 'wheels'
          worstName = strings.freight.inspection.wheels
          worstFrac = wWhl
        }
        const worst = evaluateWear(worstName, worstFrac)
        const severe = worstFrac >= 0.35
        pushMessage({
          id: nextMessageId(tracker, 'wear'),
          thread: 'fleet',
          sender: 'them',
          body: strings.messages.events.highWear(worst.name, worst.percentText),
          gameTime: getCabNow(),
          createdAt: nowMs,
          read: false,
          priority: 'high',
          kind: 'high_wear',
          alertTone: severe ? 'critical' : 'warning',
          payload: { kind: 'high_wear', component: worstKey, percent: Math.round(worstFrac * 100) },
          action: { kind: 'addStop', stopType: 'service' },
          secondaryAction: severe
            ? { kind: 'callContact', target: 'roadside', suggestedAction: 'roadsideTowToService' }
            : undefined,
        })
      }
    } else if (maxWear < 0.12) {
      tracker.highWearAlerted = false
    }

    // 5. Trailer wear (>= 20% triggers while connected, < 12% or disconnected resets)
    if (telemetry.trailerConnected) {
      const wtChs = clampUnit(telemetry.wearTrailerChassis)
      const wtWhl = clampUnit(telemetry.wearTrailerWheels)
      const wtBdy = clampUnit(telemetry.wearTrailerBody)
      const maxTrailerWear = Math.max(wtChs, wtWhl, wtBdy)
      if (maxTrailerWear >= 0.2) {
        if (!tracker.trailerWearAlerted) {
          tracker.trailerWearAlerted = true
          let part: TrailerWearComponent = 'chassis'
          let frac = wtChs
          if (wtWhl > frac) {
            part = 'wheels'
            frac = wtWhl
          }
          if (wtBdy > frac) {
            part = 'body'
            frac = wtBdy
          }
          const partName = strings.messages.cardLabels.trailerPart[part]
          const pct = Math.round(frac * 100)
          pushMessage({
            id: nextMessageId(tracker, 'twear'),
            thread: 'fleet',
            sender: 'them',
            body: strings.messages.events.trailerWear(partName, `${pct}%`),
            gameTime: getCabNow(),
            createdAt: nowMs,
            read: false,
            priority: 'high',
            kind: 'trailer_wear',
            alertTone: 'warning',
            payload: { kind: 'trailer_wear', component: part, percent: pct },
            action: { kind: 'addStop', stopType: 'service' },
          })
        }
      } else if (maxTrailerWear < 0.12) {
        tracker.trailerWearAlerted = false
      }
    } else {
      tracker.trailerWearAlerted = false
    }
  }

  return { messages: newMessages, logs: newLogs }
}

export function evaluateWeatherIngestion(
  tracker: RuntimeTracker,
  weather: GameWeather | null,
  telemetry: Telemetry | null,
  clockShift: number,
  strings: Strings,
  nowMs: number,
): SimMessage[] {
  if (!weather) {
    tracker.lastWeatherSky = null
    tracker.rainAlertedThisShower = false
    return []
  }
  if (!telemetry) return []

  if (weather.now === 'clear' && weather.coming === 'clear') {
    tracker.rainAlertedThisShower = false
  }

  const turningToRain = weather.now === 'clear' && weather.coming === 'rain'
  const justStartedRain = tracker.lastWeatherSky === 'clear' && weather.now === 'rain'
  tracker.lastWeatherSky = weather.now

  if ((!turningToRain && !justStartedRain) || tracker.rainAlertedThisShower) return []

  const cabNow = cabClock(telemetry, clockShift)
  if (
    tracker.rainAlertedAtGameTime !== null &&
    cabNow >= tracker.rainAlertedAtGameTime &&
    cabNow - tracker.rainAlertedAtGameTime < 120
  ) {
    return []
  }

  tracker.rainAlertedThisShower = true
  tracker.rainAlertedAtGameTime = cabNow
  const kind = turningToRain ? 'rain_turning' : 'rain_started'
  return [
    {
      id: nextMessageId(tracker, 'wx'),
      thread: 'fleet',
      sender: 'them',
      body: turningToRain ? strings.messages.events.rainTurning : strings.messages.events.rainStarted,
      gameTime: cabNow,
      createdAt: nowMs,
      read: false,
      priority: 'high',
      kind,
      alertTone: 'warning',
      payload: { kind },
    },
  ]
}

export function evaluateGameplayEventIngestion(
  tracker: RuntimeTracker,
  event: GameplayEvent,
  currentJob: JobInfo | null,
  telemetry: Telemetry | null,
  clockShift: number,
  mph: boolean,
  strings: Strings,
  nowMs: number,
): { messages: SimMessage[]; logs: LogbookEntry[] } {
  const isZh = isChinese(strings)
  const cabShift = (telemetry?.multiplayerTimeOffset ?? 0) + clockShift
  const eventTime = event.gameTime > 0 ? event.gameTime : (telemetry?.gameTime ?? 0)
  const cabTime = eventTime + cabShift
  const gameDay = Math.max(0, Math.floor(cabTime / 1440))
  const refJob = currentJob?.active ? currentJob : (tracker.pendingClearedJob?.job ?? tracker.lastJobSnapshot)
  const newMessages: SimMessage[] = []
  const newLogs: LogbookEntry[] = []

  if (event.kind === GAMEPLAY_EVENT_JOB_DELIVERED) {
    if (refJob) tracker.resolvedJobKeys.add(jobIdentity(refJob))
    tracker.pendingClearedJob = null

    const sourceCity = refJob?.sourceCity ?? ''
    const destinationCity = refJob?.destinationCity ?? ''
    const from = resolveLocalizedCity(sourceCity, undefined, isZh)
    const to = resolveLocalizedCity(destinationCity, undefined, isZh)
    const cargo = refJob?.cargo || strings.freight.waybill.cargoLabel
    const distKm = event.distanceKm || refJob?.plannedDistanceKm || 0
    const distText = formatDistance(distKm, mph)
    const incomeText = formatMoney(event.amount, mph)
    const autoPark = Boolean(event.flags & GAMEPLAY_FLAG_AUTO_PARK)
    const parkNote = autoPark ? strings.messages.events.autoParkNote : strings.messages.events.manualParkNote

    newMessages.push({
      id: nextMessageId(tracker, 'deliv'),
      thread: 'dispatch',
      sender: 'them',
      body: strings.messages.events.jobDeliveredReceipt(
        from,
        to,
        cargo,
        distText,
        incomeText,
        event.earnedXp,
        parkNote,
      ),
      gameTime: cabTime,
      createdAt: nowMs,
      read: false,
      priority: 'high',
      kind: 'job_delivered',
      alertTone: 'success',
      payload: {
        kind: 'job_delivered',
        sourceCity,
        destinationCity,
        cargo,
        distanceKm: distKm,
        income: event.amount,
        earnedXp: event.earnedXp,
        autoPark,
        cargoDamage: event.cargoDamage,
      },
      action: { kind: 'openApp', app: 'calendar' },
    })
    newLogs.push({
      id: nextMessageId(tracker, 'log-deliv'),
      kind: 'delivered',
      gameDay,
      gameTime: cabTime,
      cargo,
      cargoMass: refJob?.cargoMass,
      sourceCity: refJob?.sourceCity,
      sourceCompany: refJob?.sourceCompany,
      destinationCity: refJob?.destinationCity,
      destinationCompany: refJob?.destinationCompany,
      distanceKm: distKm,
      income: event.amount,
      earnedXp: event.earnedXp,
      cargoDamage: event.cargoDamage,
      onTime: refJob && refJob.deliveryTime > 0 ? eventTime <= refJob.deliveryTime : true,
      autoPark,
    })
  } else if (event.kind === GAMEPLAY_EVENT_JOB_CANCELLED) {
    if (refJob) tracker.resolvedJobKeys.add(jobIdentity(refJob))
    tracker.pendingClearedJob = null
    const penalty = Math.max(0, event.amount)
    newMessages.push({
      id: nextMessageId(tracker, 'cancel'),
      thread: 'dispatch',
      sender: 'them',
      body: strings.messages.events.jobCancelled(formatMoney(penalty, mph)),
      gameTime: cabTime,
      createdAt: nowMs,
      read: false,
      priority: 'high',
      kind: 'job_cancelled',
      alertTone: 'critical',
      payload: {
        kind: 'job_cancelled',
        penalty,
        cargo: refJob?.cargo,
      },
      action: { kind: 'openApp', app: 'calendar' },
    })
    newLogs.push({
      id: nextMessageId(tracker, 'log-cancel'),
      kind: 'cancelled',
      gameDay,
      gameTime: cabTime,
      cargo: refJob?.cargo,
      sourceCity: refJob?.sourceCity,
      destinationCity: refJob?.destinationCity,
      expense: penalty,
    })
  } else if (event.kind === GAMEPLAY_EVENT_FINED) {
    const amount = Math.max(0, event.amount)
    const offenceName = strings.messages.offences[event.code] ?? strings.messages.offences.generic
    newMessages.push({
      id: nextMessageId(tracker, 'fine'),
      thread: 'traffic',
      sender: 'them',
      body: strings.messages.events.fineTicket(offenceName, formatMoney(amount, mph)),
      gameTime: cabTime,
      createdAt: nowMs,
      read: false,
      priority: 'high',
      kind: 'fine_ticket',
      alertTone: 'critical',
      payload: { kind: 'fine_ticket', offenceCode: event.code || 'generic', amount },
      action: { kind: 'openApp', app: 'calendar' },
    })
    newLogs.push({
      id: nextMessageId(tracker, 'log-fine'),
      kind: 'fine',
      gameDay,
      gameTime: cabTime,
      expense: amount,
      offenceCode: event.code,
    })
  } else if (event.kind === GAMEPLAY_EVENT_TOLLGATE_PAID) {
    const amount = Math.max(0, event.amount)
    newMessages.push({
      id: nextMessageId(tracker, 'toll'),
      thread: 'traffic',
      sender: 'them',
      body: strings.messages.events.tollPaid(formatMoney(amount, mph)),
      gameTime: cabTime,
      createdAt: nowMs,
      read: false,
      priority: 'normal',
      kind: 'toll_paid',
      alertTone: null,
      payload: { kind: 'toll_paid', amount },
    })
    newLogs.push({
      id: nextMessageId(tracker, 'log-toll'),
      kind: 'toll',
      gameDay,
      gameTime: cabTime,
      expense: amount,
    })
  } else if (event.kind === GAMEPLAY_EVENT_FERRY_USED || event.kind === GAMEPLAY_EVENT_TRAIN_USED) {
    const amount = Math.max(0, event.amount)
    const isFerry = event.kind === GAMEPLAY_EVENT_FERRY_USED
    const from = resolveLocalizedCity(event.source || '--', undefined, isZh)
    const to = resolveLocalizedCity(event.target || '--', undefined, isZh)
    const kind = isFerry ? 'ferry_ticket' : 'train_ticket'
    newMessages.push({
      id: nextMessageId(tracker, isFerry ? 'ferry' : 'train'),
      thread: 'traffic',
      sender: 'them',
      body: isFerry
        ? strings.messages.events.ferryTicket(from, to, formatMoney(amount, mph))
        : strings.messages.events.trainTicket(from, to, formatMoney(amount, mph)),
      gameTime: cabTime,
      createdAt: nowMs,
      read: false,
      priority: 'high',
      kind,
      alertTone: 'info',
      payload: { kind, sourceCity: event.source || '', destinationCity: event.target || '', amount },
      action: { kind: 'openApp', app: 'calendar' },
    })
    newLogs.push({
      id: nextMessageId(tracker, isFerry ? 'log-ferry' : 'log-train'),
      kind: isFerry ? 'ferry' : 'train',
      gameDay,
      gameTime: cabTime,
      sourceCity: event.source,
      destinationCity: event.target,
      expense: amount,
    })
  }

  return { messages: newMessages, logs: newLogs }
}

/**
 * Ingests savegame CompanySnapshot updates using baseline-seeding + incremental diffing:
 * - First snapshot records baseline (loans, hired drivers, used truck IDs) without spamming stale history,
 *   emitting an alert ONLY if the bank account is actively overdrawn or dangerously below daily repayments.
 * - Subsequent save refreshes emit concise diffs for bank risk, loan additions/payoffs, batched hired-driver
 *   settlements, and curated low-wear used truck deals.
 */
export function evaluateCompanyIngestion(
  tracker: RuntimeTracker,
  company: CompanySnapshot | null,
  telemetry: Telemetry | null,
  clockShift: number,
  mph: boolean,
  strings: Strings,
  nowMs: number,
): SimMessage[] {
  if (!company) return []

  const isZh = isChinese(strings)
  const cabNow = telemetry ? cabClock(telemetry, clockShift) : clockShift
  const balance = Number.isFinite(company.bank.moneyAccount) ? company.bank.moneyAccount : 0
  const loans = company.bank.loans ?? []
  const dailyRepayment = loans.reduce(
    (sum, loan) => sum + (Number.isFinite(loan.dailyRepayment) ? loan.dailyRepayment : 0),
    0,
  )
  const newMessages: SimMessage[] = []

  // Bank overdraft / low balance risk check (applies both on initial load and subsequent refreshes, with hysteresis)
  if (balance < 0) {
    if (!tracker.bankOverdraftAlerted) {
      tracker.bankOverdraftAlerted = true
      tracker.bankLowBalanceAlerted = true
      newMessages.push({
        id: nextMessageId(tracker, 'bank-od'),
        thread: 'company',
        sender: 'them',
        body: strings.messages.events.companyOverdraft(
          formatMoney(balance, mph),
          dailyRepayment > 0 ? formatMoney(dailyRepayment, mph) : '',
        ),
        gameTime: cabNow,
        createdAt: nowMs,
        read: false,
        priority: 'high',
        kind: 'company_low_balance',
        alertTone: 'critical',
        payload: { kind: 'company_low_balance', balance, dailyRepayment, overdraft: true },
        action: { kind: 'callContact', target: 'bank' },
      })
    }
  } else {
    if (balance >= 5000) tracker.bankOverdraftAlerted = false
    if (dailyRepayment > 0 && balance < dailyRepayment * 2) {
      if (!tracker.bankLowBalanceAlerted) {
        tracker.bankLowBalanceAlerted = true
        newMessages.push({
          id: nextMessageId(tracker, 'bank-low'),
          thread: 'company',
          sender: 'them',
          body: strings.messages.events.companyLowBalance(formatMoney(balance, mph), formatMoney(dailyRepayment, mph)),
          gameTime: cabNow,
          createdAt: nowMs,
          read: false,
          priority: 'high',
          kind: 'company_low_balance',
          alertTone: 'warning',
          payload: { kind: 'company_low_balance', balance, dailyRepayment, overdraft: false },
          action: { kind: 'callContact', target: 'bank' },
        })
      }
    } else if (dailyRepayment === 0 || balance >= dailyRepayment * 4) {
      tracker.bankLowBalanceAlerted = false
    }
  }

  // First snapshot: seed baseline maps and stop (no stale driver/loan/used-truck spam)
  if (!tracker.companyBaselineSet) {
    tracker.companyBaselineSet = true
    tracker.lastLoanCount = loans.length
    tracker.lastDriverProfits.clear()
    for (const driver of company.drivers ?? []) {
      tracker.lastDriverProfits.set(driver.id, driver.lastProfit ?? null)
    }
    tracker.seenUsedTruckIds.clear()
    for (const offer of company.usedTrucks ?? []) {
      tracker.seenUsedTruckIds.add(offer.id)
    }
    return newMessages
  }

  // 1. Loan count diff
  if (loans.length !== tracker.lastLoanCount) {
    const paidOff = loans.length < tracker.lastLoanCount
    tracker.lastLoanCount = loans.length
    newMessages.push({
      id: nextMessageId(tracker, paidOff ? 'loan-paid' : 'loan-new'),
      thread: 'company',
      sender: 'them',
      body: paidOff
        ? strings.messages.events.companyLoanPaidOff(loans.length)
        : strings.messages.events.companyLoanAdded(loans.length, formatMoney(dailyRepayment, mph)),
      gameTime: cabNow,
      createdAt: nowMs,
      read: false,
      priority: paidOff ? 'high' : 'normal',
      kind: 'company_loan_change',
      alertTone: paidOff ? 'success' : 'info',
      payload: {
        kind: 'company_loan_change',
        change: paidOff ? 'paid_off' : 'added',
        activeLoans: loans.length,
        dailyRepayment,
      },
      action: paidOff ? undefined : { kind: 'callContact', target: 'bank' },
    })
  }

  // 2. Hired driver incremental profit diff (batched into a single concise report)
  let changedDrivers = 0
  let netProfit = 0
  let topProfit = -Infinity
  let topDriverId: string | undefined
  let topCity: string | undefined

  const nextDriverMap = new Map<string, number | null>()
  for (const driver of company.drivers ?? []) {
    const profit =
      typeof driver.lastProfit === 'number' && Number.isFinite(driver.lastProfit) ? driver.lastProfit : null
    nextDriverMap.set(driver.id, profit)
    const prevProfit = tracker.lastDriverProfits.get(driver.id)
    if (profit !== null && profit !== 0 && prevProfit !== undefined && profit !== prevProfit) {
      changedDrivers += 1
      netProfit += profit
      if (profit > topProfit) {
        topProfit = profit
        topDriverId = driver.id
        topCity = driver.currentCity || driver.garageCity
      }
    }
  }
  tracker.lastDriverProfits = nextDriverMap

  if (changedDrivers > 0) {
    const topNote =
      topDriverId && topCity
        ? strings.messages.events.companyDriverTopNote(topDriverId, resolveLocalizedCity(topCity, undefined, isZh))
        : undefined
    newMessages.push({
      id: nextMessageId(tracker, 'drv-rep'),
      thread: 'company',
      sender: 'them',
      body: strings.messages.events.companyDriverReport(changedDrivers, formatSignedMoney(netProfit, mph), topNote),
      gameTime: cabNow,
      createdAt: nowMs,
      read: false,
      priority: 'normal',
      kind: 'company_driver_report',
      alertTone: netProfit >= 0 ? 'success' : 'warning',
      payload: {
        kind: 'company_driver_report',
        driverCount: changedDrivers,
        netProfit,
        topDriverId,
        topCity,
      },
    })
  }

  // 3. Curated high-star / low-wear Used Truck new listing diff
  const offers = company.usedTrucks ?? []
  const freshCurated = offers.filter((offer) => {
    if (tracker.seenUsedTruckIds.has(offer.id)) return false
    const stars = resolveOfferStars(offer)
    const permWear = resolveOfferPermanentWear(offer)
    const wearOk = Number.isFinite(offer.wear) && offer.wear <= CURATED_USED_TRUCK_MAX_WEAR && permWear <= 0.14
    return (stars >= 4 && permWear <= 0.14) || wearOk
  })
  for (const offer of offers) {
    tracker.seenUsedTruckIds.add(offer.id)
  }
  if (tracker.seenUsedTruckIds.size > SEEN_USED_TRUCKS_LIMIT) {
    tracker.seenUsedTruckIds = new Set(offers.map((o) => o.id))
  }

  if (freshCurated.length > 0) {
    freshCurated.sort(
      (a, b) =>
        resolveOfferStars(b) - resolveOfferStars(a) ||
        resolveOfferPermanentWear(a) - resolveOfferPermanentWear(b) ||
        a.price - b.price,
    )
    const best = freshCurated[0]
    const wearPercent = Math.round(clampUnit(best.wear) * 100)
    const permWearPercent = Math.round(clampUnit(resolveOfferPermanentWear(best)) * 100)
    const stars = resolveOfferStars(best)
    const modelLabel = resolveOfferTitle(best)
    newMessages.push({
      id: nextMessageId(tracker, 'used-trk'),
      thread: 'company',
      sender: 'them',
      body: strings.messages.events.companyUsedTruck(
        modelLabel,
        formatMoney(best.price, mph),
        wearPercent,
        formatDistance(best.odometerKm, mph),
        freshCurated.length - 1,
      ),
      gameTime: cabNow,
      createdAt: nowMs,
      read: false,
      priority: 'normal',
      kind: 'company_used_truck',
      alertTone: 'info',
      payload: {
        kind: 'company_used_truck',
        offerId: best.id,
        model: best.model,
        displayName: modelLabel,
        price: best.price,
        wearPercent,
        permanentWearPercent: permWearPercent,
        stars,
        odometerKm: Math.round(best.odometerKm),
        offerCount: freshCurated.length,
        alertReason: 'curated',
      },
      action: { kind: 'openApp', app: 'freight', freightTab: 'used', offerId: best.id },
    })
  }

  // 4. Watchlist expiring (<6h) and removed-listing alerts
  const watchState = useUsedTrucks.getState()
  const activeById = new Map(offers.map((o) => [o.id, o]))
  for (const entry of Object.values(watchState.watchlist)) {
    const liveOffer = activeById.get(entry.id)
    if (!liveOffer) {
      if (!entry.removedAlerted) {
        watchState.markWatchAlerted(entry.id, 'removed')
        newMessages.push({
          id: nextMessageId(tracker, 'used-rm'),
          thread: 'company',
          sender: 'them',
          body: strings.messages.events.companyUsedTruckRemoved(entry.displayName),
          gameTime: cabNow,
          createdAt: nowMs,
          read: false,
          priority: 'normal',
          kind: 'company_used_truck',
          alertTone: 'warning',
          payload: {
            kind: 'company_used_truck',
            offerId: entry.id,
            model: entry.model,
            displayName: entry.displayName,
            price: entry.price,
            wearPercent: 0,
            odometerKm: 0,
            offerCount: offers.length,
            alertReason: 'removed',
          },
          action: { kind: 'openApp', app: 'freight', freightTab: 'used' },
        })
      }
      continue
    }
    const remMin = remainingOfferMinutes(liveOffer, company.usedTruckMarket?.saveGameTime ?? cabNow)
    if (remMin !== null && remMin > 0 && remMin <= 360 && !entry.expiringAlerted) {
      watchState.markWatchAlerted(entry.id, 'expiring')
      const wearPercent = Math.round(clampUnit(liveOffer.wear) * 100)
      newMessages.push({
        id: nextMessageId(tracker, 'used-exp'),
        thread: 'company',
        sender: 'them',
        body: strings.messages.events.companyUsedTruckExpiring(entry.displayName, formatDuration(remMin, isZh)),
        gameTime: cabNow,
        createdAt: nowMs,
        read: false,
        priority: 'high',
        kind: 'company_used_truck',
        alertTone: 'warning',
        payload: {
          kind: 'company_used_truck',
          offerId: liveOffer.id,
          model: liveOffer.model,
          displayName: entry.displayName,
          price: liveOffer.price,
          wearPercent,
          permanentWearPercent: Math.round(clampUnit(resolveOfferPermanentWear(liveOffer)) * 100),
          stars: resolveOfferStars(liveOffer),
          odometerKm: Math.round(liveOffer.odometerKm),
          offerCount: offers.length,
          alertReason: 'expiring',
        },
        action: { kind: 'openApp', app: 'freight', freightTab: 'used', offerId: liveOffer.id },
      })
    }
  }

  return newMessages
}

export function evaluateTruckersMpIngestion(
  tracker: RuntimeTracker,
  on: boolean,
  nearbyCount: number,
  telemetry: Telemetry | null,
  clockShift: number,
  strings: Strings,
  nowMs: number,
): SimMessage[] {
  const cabNow = telemetry ? cabClock(telemetry, clockShift) : clockShift
  const newMessages: SimMessage[] = []
  if (on && !tracker.lastTmpActive) {
    tracker.lastTmpActive = true
    newMessages.push({
      id: nextMessageId(tracker, 'tmp-join'),
      thread: 'convoy',
      sender: 'them',
      body: strings.messages.events.convoyJoined,
      gameTime: cabNow,
      createdAt: nowMs,
      read: false,
      priority: 'normal',
      kind: 'convoy_joined',
      alertTone: null,
      payload: { kind: 'convoy_joined' },
    })
  } else if (!on) {
    tracker.lastTmpActive = false
  }

  if (on && nearbyCount >= 8 && nowMs - tracker.lastNearbySurgeAtMs >= CONVOY_BUSY_COOLDOWN_MS) {
    tracker.lastNearbySurgeAtMs = nowMs
    newMessages.push({
      id: nextMessageId(tracker, 'tmp-busy'),
      thread: 'convoy',
      sender: 'them',
      body: strings.messages.events.convoyBusy(nearbyCount),
      gameTime: cabNow,
      createdAt: nowMs,
      read: false,
      priority: 'normal',
      kind: 'convoy_busy',
      alertTone: null,
      payload: { kind: 'convoy_busy', nearbyCount },
    })
  }

  return newMessages
}
