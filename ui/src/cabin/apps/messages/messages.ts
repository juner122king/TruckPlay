import { type ClockStyle, formatGameTime } from '../../../shared/format'
import type { CompanySnapshot, JobInfo, Telemetry } from '../../../shared/host'
import type { MapLabel } from '../../maps/mapData'
import type { QuickStopCategory } from '../../maps/quickStop'
import {
  countUnreadByThread,
  formatMoney,
  type MessageAlertTone,
  type MessageKind,
  type QuickReplyId,
  quickReplyText,
  type SimMessage,
  THREAD_ORDER,
  type ThreadId,
} from '../../state/simulation'
import type { Strings } from '../../state/strings'
import { formatFuelRange, resolveLocalizedCity } from '../freight/freight'
import { formatMessage, type MessageFormatContext } from './formatMessage'

export type { MessageAlertTone }

export interface ThreadSummary {
  id: ThreadId
  name: string
  role: string
  unreadCount: number
  lastMessage: SimMessage | null
  lastSnippet: string
}

/**
 * Returns thread ids visible in the sidebar.
 * `company` is hidden unless savegame company data is active or messages exist.
 * `convoy` is hidden unless multiplayer/TMP is active or messages exist.
 */
export function visibleThreads(
  messages: readonly SimMessage[],
  convoyActive: boolean,
  companyActive = false,
): ThreadId[] {
  const hasConvoyMsg = messages.some((m) => m.thread === 'convoy')
  const hasCompanyMsg = messages.some((m) => m.thread === 'company')
  return THREAD_ORDER.filter((id) => {
    if (id === 'convoy') return convoyActive || hasConvoyMsg
    if (id === 'company') return companyActive || hasCompanyMsg
    return true
  })
}

/** Builds ordered thread summaries (threads with newer messages sorted first, preserving base order). */
export function buildThreadSummaries(
  messages: readonly SimMessage[],
  convoyActive: boolean,
  strings: Strings,
  companyActive = false,
  formatCtx?: MessageFormatContext,
): ThreadSummary[] {
  const unread = countUnreadByThread(messages)
  const latestByThread = new Map<ThreadId, SimMessage>()
  for (const m of messages) {
    latestByThread.set(m.thread, m)
  }
  const ids = visibleThreads(messages, convoyActive, companyActive)
  const summaries: ThreadSummary[] = ids.map((id) => {
    const lastMessage = latestByThread.get(id) ?? null
    const lastSnippet = lastMessage
      ? formatCtx
        ? formatMessage(lastMessage, formatCtx).body
        : lastMessage.body
      : strings.messages.threads[id].role
    return {
      id,
      name: strings.messages.threads[id].name,
      role: strings.messages.threads[id].role,
      unreadCount: unread[id],
      lastMessage,
      lastSnippet,
    }
  })
  return summaries.sort((a, b) => {
    const ta = a.lastMessage?.createdAt ?? -1
    const tb = b.lastMessage?.createdAt ?? -1
    if (ta !== tb) return tb - ta
    return THREAD_ORDER.indexOf(a.id) - THREAD_ORDER.indexOf(b.id)
  })
}

export function quickReplyLabel(replyId: QuickReplyId, strings: Strings): string {
  return quickReplyText(replyId, strings)
}

export function quickReplyStopCategory(replyId: QuickReplyId): QuickStopCategory | null {
  switch (replyId) {
    case 'find_fuel':
      return 'fuel'
    case 'find_rest':
      return 'rest'
    case 'find_service':
      return 'service'
    default:
      return null
  }
}

export function stopActionLabel(stopType: QuickStopCategory, strings: Strings): string {
  switch (stopType) {
    case 'fuel':
      return strings.messages.actions.addFuelStop
    case 'rest':
      return strings.messages.actions.addRestStop
    case 'service':
      return strings.messages.actions.addServiceStop
  }
}

export function formatMessageTime(
  gameTime: number,
  currentGameTime: number | null,
  days: readonly string[],
  clockStyle: ClockStyle,
): string {
  const timeStr = formatGameTime(gameTime, clockStyle)
  if (currentGameTime === null) return timeStr
  const msgDay = Math.floor(gameTime / 1440)
  const nowDay = Math.floor(currentGameTime / 1440)
  if (msgDay === nowDay) return timeStr
  const weekday = days[((msgDay % 7) + 7) % 7] ?? ''
  return weekday ? `${weekday} ${timeStr}` : timeStr
}

export type BubbleGroupPosition = 'single' | 'first' | 'middle' | 'last'

export type StreamEntry =
  | { kind: 'divider'; id: string; label: string }
  | {
      kind: 'message'
      message: SimMessage
      groupPos: BubbleGroupPosition
      showStamp: boolean
      alertTone: MessageAlertTone | null
    }

const DIVIDER_GAP_MINUTES = 30

function toneFromKind(kind: MessageKind): MessageAlertTone | null {
  switch (kind) {
    case 'fine_ticket':
    case 'rest_overdue':
    case 'air_pressure_low':
    case 'oil_pressure_warn':
    case 'water_temp_warn':
    case 'schedule_late':
    case 'cargo_damage':
    case 'job_cancelled':
      return 'critical'
    case 'low_fuel':
    case 'rest_soon':
    case 'high_wear':
    case 'trailer_wear':
    case 'battery_warn':
    case 'adblue_low':
    case 'schedule_tight':
    case 'rain_turning':
    case 'rain_started':
    case 'company_low_balance':
      return 'warning'
    case 'job_delivered':
    case 'job_delivered_simple':
    case 'company_driver_report':
      return 'success'
    case 'job_assigned':
    case 'cargo_loaded':
    case 'ferry_ticket':
    case 'train_ticket':
    case 'company_loan_change':
    case 'company_used_truck':
      return 'info'
    default:
      return null
  }
}

/**
 * Classifies an incoming simulation message into a semantic alert tone.
 * Uses explicit `msg.alertTone` first, then typed `msg.kind`, and falls back to legacy ID prefixes
 * only for pre-v3 persisted plain-text messages.
 */
export function classifyMessageAlert(msg: SimMessage): MessageAlertTone | null {
  if (msg.sender === 'me') return null
  if (msg.alertTone !== undefined) return msg.alertTone
  if (msg.kind) return toneFromKind(msg.kind)

  // Legacy pre-v3 persisted message fallback
  const { id } = msg
  if (
    id.startsWith('fine-') ||
    id.startsWith('rest-overdue') ||
    id.startsWith('air-') ||
    id.startsWith('late-') ||
    id.startsWith('dmg-') ||
    id.startsWith('cancel-') ||
    id === 'preview-traffic-2'
  ) {
    return 'critical'
  }
  if (
    id.startsWith('fuel-') ||
    id.startsWith('rest-soon') ||
    id.startsWith('wear-') ||
    id.startsWith('tight-') ||
    id.startsWith('wx-') ||
    id === 'preview-dispatch-3' ||
    id.startsWith('preview-fleet-')
  ) {
    return 'warning'
  }
  if (id.startsWith('deliv-') || id.startsWith('done-fb-')) {
    return 'success'
  }
  if (
    id.startsWith('job-') ||
    id.startsWith('load-') ||
    id.startsWith('ferry-') ||
    id.startsWith('train-') ||
    id === 'preview-dispatch-1'
  ) {
    return 'info'
  }
  if (msg.priority === 'high') {
    if (msg.thread === 'traffic') return 'critical'
    if (msg.thread === 'fleet') return 'warning'
    return 'info'
  }
  return null
}

/** Formats a centered time-divider label for message streams. */
export function formatDividerLabel(
  gameTime: number,
  currentGameTime: number | null,
  days: readonly string[],
  clockStyle: ClockStyle,
  todayLabel: string,
): string {
  const timeStr = formatGameTime(gameTime, clockStyle)
  if (currentGameTime === null) return timeStr
  const msgDay = Math.floor(gameTime / 1440)
  const nowDay = Math.floor(currentGameTime / 1440)
  if (msgDay === nowDay) return `${todayLabel} ${timeStr}`
  const weekday = days[((msgDay % 7) + 7) % 7] ?? ''
  return weekday ? `${weekday} ${timeStr}` : timeStr
}

function sameGameDay(a: number, b: number): boolean {
  return Math.floor(a / 1440) === Math.floor(b / 1440)
}

function hasBreakBetween(a: SimMessage, b: SimMessage): boolean {
  return !sameGameDay(a.gameTime, b.gameTime) || Math.abs(b.gameTime - a.gameTime) >= DIVIDER_GAP_MINUTES
}

function isStandaloneBubble(msg: SimMessage, tone: MessageAlertTone | null): boolean {
  if (msg.action || msg.secondaryAction || tone !== null) return true
  return msg.kind === 'toll_paid'
}

/** Groups chronological thread messages with time dividers and iMessage-style consecutive bubble clusters. */
export function groupThreadMessages(
  messages: readonly SimMessage[],
  currentGameTime: number | null,
  days: readonly string[],
  clockStyle: ClockStyle,
  todayLabel: string,
): StreamEntry[] {
  if (messages.length === 0) return []
  const tones = messages.map((m) => classifyMessageAlert(m))
  const isClusterable = (index: number) => !isStandaloneBubble(messages[index], tones[index])
  const entries: StreamEntry[] = []

  for (let i = 0; i < messages.length; i++) {
    const msg = messages[i]
    const prev = i > 0 ? messages[i - 1] : null
    const next = i + 1 < messages.length ? messages[i + 1] : null

    const breakBefore = !prev || hasBreakBetween(prev, msg)
    if (breakBefore) {
      entries.push({
        kind: 'divider',
        id: `div-${msg.id}`,
        label: formatDividerLabel(msg.gameTime, currentGameTime, days, clockStyle, todayLabel),
      })
    }

    const breakAfter = !next || hasBreakBetween(msg, next)
    const joinPrev =
      !breakBefore && prev !== null && prev.sender === msg.sender && isClusterable(i - 1) && isClusterable(i)
    const joinNext =
      !breakAfter && next !== null && next.sender === msg.sender && isClusterable(i) && isClusterable(i + 1)

    let groupPos: BubbleGroupPosition = 'single'
    if (joinPrev && joinNext) groupPos = 'middle'
    else if (joinPrev) groupPos = 'last'
    else if (joinNext) groupPos = 'first'

    entries.push({
      kind: 'message',
      message: msg,
      groupPos,
      showStamp: groupPos === 'single' || groupPos === 'last',
      alertTone: tones[i],
    })
  }

  return entries
}

export interface QuickReplyContext {
  job: JobInfo | null
  telemetry: Telemetry | null
  company: CompanySnapshot | null
  latestIncoming: SimMessage | null
}

/** Builds context-aware quick replies tailored to the active channel, latest alert, and live telemetry. */
export function buildContextQuickReplies(thread: ThreadId, ctx: QuickReplyContext): QuickReplyId[] {
  const latestKind = ctx.latestIncoming?.kind
  const hasTripContact = Boolean(ctx.job?.active && (ctx.job.destinationCompany || ctx.job.sourceCompany))

  switch (thread) {
    case 'dispatch': {
      if (latestKind === 'schedule_late' || latestKind === 'schedule_tight') {
        return hasTripContact ? ['call_shipper', 'eta_update', 'plan_rest'] : ['eta_update', 'plan_rest', 'ack_on_way']
      }
      if (latestKind === 'job_delivered' || latestKind === 'job_delivered_simple' || latestKind === 'job_cancelled') {
        return ['view_logbook', 'ack_on_way']
      }
      return hasTripContact ? ['ack_on_way', 'plan_rest', 'call_shipper'] : ['ack_on_way', 'plan_rest', 'eta_update']
    }
    case 'fleet': {
      const criticalTruck =
        ctx.telemetry?.brakeAirPressureEmergency ||
        ctx.telemetry?.brakeAirPressureWarning ||
        ctx.telemetry?.oilPressureWarning ||
        ctx.telemetry?.waterTemperatureWarning ||
        latestKind === 'air_pressure_low' ||
        latestKind === 'oil_pressure_warn' ||
        latestKind === 'water_temp_warn'
      if (criticalTruck) {
        return ['call_roadside', 'find_service', 'find_fuel']
      }
      if (latestKind === 'rest_overdue' || latestKind === 'rest_soon') {
        return ['find_rest', 'find_fuel', 'find_service']
      }
      if (latestKind === 'low_fuel' || latestKind === 'adblue_low') {
        return ctx.telemetry && ctx.telemetry.fuelRange > 0 && ctx.telemetry.fuelRange < 120
          ? ['find_fuel', 'call_roadside', 'find_rest']
          : ['find_fuel', 'find_rest', 'find_service']
      }
      if (latestKind === 'high_wear' || latestKind === 'trailer_wear' || latestKind === 'battery_warn') {
        return ['find_service', 'call_roadside', 'find_fuel']
      }
      return ['find_fuel', 'find_rest', 'find_service']
    }
    case 'traffic':
      return ['confirm_fine', 'view_logbook']
    case 'company': {
      if (latestKind === 'company_used_truck') {
        return ['call_used_trucks', 'call_bank', 'check_company_ok']
      }
      if (latestKind === 'company_low_balance' || latestKind === 'company_loan_change') {
        return ['call_bank', 'check_company_ok']
      }
      if ((ctx.company?.usedTrucks.length ?? 0) > 0) {
        return ['call_bank', 'call_used_trucks', 'check_company_ok']
      }
      return ['call_bank', 'check_company_ok']
    }
    case 'convoy':
      return ['drive_safe']
  }
}

export interface ThreadLiveStatus {
  tone: 'good' | 'info' | 'warn' | 'bad' | 'neutral'
  label: string
}

export interface ThreadStatusContext {
  job: JobInfo | null
  telemetry: Telemetry | null
  company?: CompanySnapshot | null
  mph: boolean
  truckersmp: boolean
  nearbyCount: number
  threadMessageCount: number
  isZh: boolean
  labels?: readonly MapLabel[]
}

/** Builds a concise live status pill for the active conversation header. */
export function buildThreadLiveStatus(
  thread: ThreadId,
  ctx: ThreadStatusContext,
  strings: Strings,
): ThreadLiveStatus | null {
  switch (thread) {
    case 'dispatch': {
      if (ctx.job?.active) {
        const from = resolveLocalizedCity(ctx.job.sourceCity, ctx.labels, ctx.isZh)
        const to = resolveLocalizedCity(ctx.job.destinationCity, ctx.labels, ctx.isZh)
        return { tone: 'info', label: `${from} → ${to}` }
      }
      return { tone: 'neutral', label: strings.messages.status.idle }
    }
    case 'fleet': {
      if (!ctx.telemetry) return null
      const t = ctx.telemetry
      if (
        t.brakeAirPressureEmergency ||
        t.brakeAirPressureWarning ||
        (t.engineEnabled && (t.oilPressureWarning || t.waterTemperatureWarning))
      ) {
        return { tone: 'bad', label: strings.messages.alerts.critical }
      }
      if (t.engineEnabled && (t.batteryVoltageWarning || t.adblueWarning)) {
        return { tone: 'warn', label: strings.messages.status.fleetEmergency }
      }
      const range = t.fuelRange
      if (range > 0 && range < 250) {
        return { tone: 'warn', label: strings.messages.status.rangeLeft(formatFuelRange(range, ctx.mph)) }
      }
      if (range > 0) {
        return { tone: 'good', label: strings.messages.status.rangeLeft(formatFuelRange(range, ctx.mph)) }
      }
      return { tone: 'good', label: strings.messages.status.fleetOk }
    }
    case 'traffic': {
      if (ctx.threadMessageCount > 0) {
        return { tone: 'neutral', label: strings.messages.status.recordCount(ctx.threadMessageCount) }
      }
      return { tone: 'good', label: strings.messages.status.trafficClear }
    }
    case 'company': {
      if (!ctx.company) return { tone: 'neutral', label: strings.messages.status.companyStandby }
      const bal = ctx.company.bank.moneyAccount
      const dailyLoan = ctx.company.bank.loans.reduce((sum, l) => sum + l.dailyRepayment, 0)
      if (bal < 0) {
        return { tone: 'bad', label: strings.messages.status.companyOverdraft }
      }
      if (dailyLoan > 0 && bal < dailyLoan * 2) {
        return { tone: 'warn', label: strings.messages.status.companyBalance(formatMoney(bal, ctx.mph)) }
      }
      return { tone: 'good', label: strings.messages.status.companyBalance(formatMoney(bal, ctx.mph)) }
    }
    case 'convoy': {
      if (ctx.nearbyCount > 0) {
        return {
          tone: ctx.nearbyCount >= 10 ? 'warn' : 'info',
          label: strings.messages.status.convoyNearby(ctx.nearbyCount),
        }
      }
      if (ctx.truckersmp) {
        return { tone: 'good', label: strings.messages.status.convoyOnline }
      }
      return null
    }
  }
}
