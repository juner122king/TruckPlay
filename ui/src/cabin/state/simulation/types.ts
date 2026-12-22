import type { ClockStyle } from '../../../shared/format'
import type { CompanySnapshot, GameplayEvent, GameWeather, JobInfo, Telemetry } from '../../../shared/host'
import type { QuickStopCategory } from '../../maps/quickStop'
import type { Strings } from '../strings'

export type ThreadId = 'dispatch' | 'fleet' | 'traffic' | 'company' | 'convoy'

export const THREAD_ORDER: readonly ThreadId[] = ['dispatch', 'fleet', 'traffic', 'company', 'convoy']

export type MessageAlertTone = 'critical' | 'warning' | 'info' | 'success'

export type QuickReplyId =
  | 'ack_on_way'
  | 'plan_rest'
  | 'eta_update'
  | 'call_shipper'
  | 'find_fuel'
  | 'find_rest'
  | 'find_service'
  | 'call_roadside'
  | 'confirm_fine'
  | 'view_logbook'
  | 'call_bank'
  | 'open_used_trucks'
  | 'check_company_ok'
  | 'drive_safe'

export type RoadsideSuggestedAction = 'roadsideTowToService' | 'roadsideTowToRoad' | 'roadsideEmergencyRefuel'

export type MessageCallTarget = 'roadside' | 'bank' | 'shipper' | 'receiver'

export type FreightTargetTab = 'dispatch' | 'inspection' | 'hos' | 'used'

export type MessageAction =
  | { kind: 'addStop'; stopType: QuickStopCategory }
  | { kind: 'openApp'; app: 'freight' | 'calendar' | 'maps'; freightTab?: FreightTargetTab; offerId?: string }
  | { kind: 'callContact'; target: MessageCallTarget; suggestedAction?: RoadsideSuggestedAction }

export interface MessageActionState {
  status: 'done'
  summary?: string
  placeName?: string
  distanceMeters?: number
  updatedAt: number
}

export type TruckWearComponent = 'engine' | 'transmission' | 'cabin' | 'chassis' | 'wheels'
export type TrailerWearComponent = 'chassis' | 'wheels' | 'body'

export type MessagePayload =
  | {
      kind: 'job_assigned'
      sourceCity: string
      destinationCity: string
      cargo: string
      deadlineClock: number
      income?: number
      plannedDistanceKm?: number
    }
  | { kind: 'cargo_loaded'; cargo: string; destinationCity: string }
  | { kind: 'schedule_tight'; bufferMinutes: number }
  | { kind: 'schedule_late'; overdueMinutes?: number }
  | { kind: 'cargo_damage'; percent: number }
  | {
      kind: 'job_delivered'
      sourceCity: string
      destinationCity: string
      cargo: string
      distanceKm: number
      income: number
      earnedXp: number
      autoPark: boolean
      cargoDamage?: number
    }
  | { kind: 'job_delivered_simple'; sourceCity: string; destinationCity: string; cargo: string }
  | { kind: 'job_cancelled'; penalty: number; cargo?: string }
  | { kind: 'fine_ticket'; offenceCode: string; amount: number }
  | { kind: 'toll_paid'; amount: number }
  | { kind: 'ferry_ticket'; sourceCity: string; destinationCity: string; amount: number }
  | { kind: 'train_ticket'; sourceCity: string; destinationCity: string; amount: number }
  | { kind: 'low_fuel'; fuelRangeKm: number }
  | { kind: 'rest_soon'; remainingMinutes: number }
  | { kind: 'rest_overdue' }
  | { kind: 'air_pressure_low'; emergency?: boolean }
  | { kind: 'high_wear'; component: TruckWearComponent; percent: number }
  | { kind: 'trailer_wear'; component: TrailerWearComponent; percent: number }
  | { kind: 'oil_pressure_warn' }
  | { kind: 'water_temp_warn'; tempC?: number }
  | { kind: 'battery_warn'; voltage?: number }
  | { kind: 'adblue_low' }
  | { kind: 'rain_turning' }
  | { kind: 'rain_started' }
  | { kind: 'company_low_balance'; balance: number; dailyRepayment: number; overdraft: boolean }
  | { kind: 'company_loan_change'; change: 'added' | 'paid_off'; activeLoans: number; dailyRepayment: number }
  | {
      kind: 'company_driver_report'
      driverCount: number
      netProfit: number
      topDriverId?: string
      topCity?: string
    }
  | {
      kind: 'company_used_truck'
      offerId?: string
      model: string
      displayName?: string
      price: number
      wearPercent: number
      permanentWearPercent?: number
      stars?: number
      odometerKm: number
      offerCount: number
      alertReason?: 'curated' | 'expiring' | 'removed'
    }
  | { kind: 'convoy_joined' }
  | { kind: 'convoy_busy'; nearbyCount: number }
  | { kind: 'quick_reply'; replyId: QuickReplyId }
  | { kind: 'auto_ack'; replyId: QuickReplyId }

export type MessageKind = MessagePayload['kind']

export interface SimMessage {
  id: string
  thread: ThreadId
  sender: 'them' | 'me'
  body: string
  gameTime: number
  createdAt: number
  read: boolean
  priority: 'normal' | 'high'
  kind?: MessageKind
  alertTone?: MessageAlertTone | null
  payload?: MessagePayload
  action?: MessageAction
  secondaryAction?: MessageAction
  actionState?: MessageActionState
}

export type LogbookKind = 'delivered' | 'cancelled' | 'ferry' | 'train' | 'fine' | 'toll' | 'rest_note'

export interface LogbookEntry {
  id: string
  kind: LogbookKind
  gameDay: number
  gameTime: number
  cargo?: string
  cargoMass?: number
  sourceCity?: string
  sourceCompany?: string
  destinationCity?: string
  destinationCompany?: string
  distanceKm?: number
  income?: number
  expense?: number
  earnedXp?: number
  cargoDamage?: number
  onTime?: boolean
  autoPark?: boolean
  offenceCode?: string
  note?: string
}

export interface BannerItem {
  id: string
  thread: ThreadId
  title: string
  body: string
  gameTime: number
  shownAt: number
  kind?: MessageKind
  alertTone?: MessageAlertTone | null
  action?: MessageAction
  payload?: MessagePayload
}

export interface PlannedRestNote {
  gameDay: number
  gameTime: number
  note: string
  createdAt: number
}

export interface SuppressOptions {
  suppressBanner?: boolean
  viewingThread?: ThreadId | null
}

export interface SimulationState {
  messages: SimMessage[]
  logbook: LogbookEntry[]
  plannedRest: PlannedRestNote | null
  banner: BannerItem | null
  bannerQueue: BannerItem[]
  activeThread: ThreadId
  dnd: boolean
  setDnd(on: boolean): void
  setActiveThread(thread: ThreadId): void
  markThreadRead(thread: ThreadId): void
  markAllRead(): void
  dismissBanner(): void
  clearThread(thread: ThreadId): void
  clearMessages(): void
  clearLogbook(): void
  setMessageActionState(messageId: string, actionState: MessageActionState): void
  sendQuickReply(thread: ThreadId, replyId: QuickReplyId, gameTime: number, strings: Strings, nowMs?: number): string
  appendAutoReply(thread: ThreadId, replyId: QuickReplyId, gameTime: number, strings: Strings, nowMs?: number): void
  ingestJob(
    job: JobInfo,
    telemetry: Telemetry | null,
    clockShift: number,
    clockStyle: ClockStyle,
    strings: Strings,
    options?: SuppressOptions,
    nowMs?: number,
  ): void
  ingestTelemetry(
    telemetry: Telemetry,
    job: JobInfo | null,
    clockShift: number,
    mph: boolean,
    strings: Strings,
    options?: SuppressOptions,
    nowMs?: number,
  ): void
  ingestWeather(
    weather: GameWeather | null,
    telemetry: Telemetry | null,
    clockShift: number,
    strings: Strings,
    options?: SuppressOptions,
    nowMs?: number,
  ): void
  ingestGameplayEvent(
    event: GameplayEvent,
    currentJob: JobInfo | null,
    telemetry: Telemetry | null,
    clockShift: number,
    mph: boolean,
    strings: Strings,
    options?: SuppressOptions,
    nowMs?: number,
  ): void
  ingestCompany(
    company: CompanySnapshot | null,
    telemetry: Telemetry | null,
    clockShift: number,
    mph: boolean,
    strings: Strings,
    options?: SuppressOptions,
    nowMs?: number,
  ): void
  ingestTruckersMp(
    on: boolean,
    nearbyCount: number,
    telemetry: Telemetry | null,
    clockShift: number,
    strings: Strings,
    options?: SuppressOptions,
    nowMs?: number,
  ): void
}

export type PersistedSimulation = Pick<SimulationState, 'messages' | 'logbook' | 'plannedRest' | 'activeThread' | 'dnd'>
